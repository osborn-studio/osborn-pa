// W1: POST /api/admin/invite {action:'temporary_password', id} (docs/superpowers/specs/2026-10-23-admin-temp-password-design.md §3.3).
// Admin session only, same origin; begin RPC -> Auth Admin updateUserById -> read-back -> issued RPC; the
// plaintext password is returned once and appears nowhere else. Supabase is mocked.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAdminInviteHandlers } from '../app/api/lib/invite/admin-invite.js';
import { matchesPasswordCheck } from '../app/api/lib/invite/temp-password.js';

const ADMIN = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const TARGET = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ID = '33333333-3333-4333-8333-333333333333';
const ORIGIN = 'https://pa.example';
const row = (o = {}) => ({ id: ID, email: 'b@example.com', status: 'accepted', invited_at: 't0', expires_at: 't1', user_created_at: 't2', accepted_at: 't3', grants: ['knowledge_reader'], ...o });
const post = (body, headers = {}) => new Request(`${ORIGIN}/api/admin/invite`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
const ASK = { action: 'temporary_password', id: ID };

let rpc, updateUserById, getUserById, adminGate, h, written, spies;
beforeEach(() => {
  written = null;
  rpc = vi.fn(async (name) => ({ data: {
    admin_invite_password_begin: { ok: true, user_id: TARGET },
    admin_invite_password_issued: { ok: true, invite: row() },
  }[name], error: null }));
  updateUserById = vi.fn(async (id, attrs) => { written = attrs; return { data: { user: { id } }, error: null }; });
  getUserById = vi.fn(async () => ({ data: { user: { id: TARGET, app_metadata: { ...written?.app_metadata } } }, error: null }));
  adminGate = vi.fn(async () => ({ ok: true, userId: ADMIN }));
  h = createAdminInviteHandlers({ adminGate, supabase: () => ({ rpc, auth: { admin: { updateUserById, getUserById } } }) });
  spies = ['log', 'info', 'warn', 'error', 'debug'].map(m => vi.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => vi.restoreAllMocks());

describe('temporary_password', () => {
  it('sets a one-time password, flags the account, confirms the email and returns the password once', async () => {
    const res = await h.POST(post(ASK));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, invite: row(), must_change: true });
    expect(body.temporary_password).toHaveLength(14);
    expect(body.temporary_password).toMatch(/[A-Z]/); expect(body.temporary_password).toMatch(/[a-z]/); expect(body.temporary_password).toMatch(/[0-9]/);
    expect(updateUserById).toHaveBeenCalledTimes(1);
    const [uid, attrs] = updateUserById.mock.calls[0];
    expect(uid).toBe(TARGET);
    expect(attrs.password).toBe(body.temporary_password);
    expect(attrs.email_confirm).toBe(true);
    expect(attrs.app_metadata.password_change_required).toBe(true);
    expect(matchesPasswordCheck(attrs.app_metadata.temp_password_check, body.temporary_password)).toBe(true);
    expect(attrs.app_metadata.temp_password_check).not.toContain(body.temporary_password);
    expect(Object.keys(attrs).sort()).toEqual(['app_metadata', 'email_confirm', 'password']);
    // order: begin -> GoTrue write -> read-back -> issued
    expect(rpc.mock.calls.map(c => c[0])).toEqual(['admin_invite_password_begin', 'admin_invite_password_issued']);
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(updateUserById.mock.invocationCallOrder[0]);
    expect(updateUserById.mock.invocationCallOrder[0]).toBeLessThan(getUserById.mock.invocationCallOrder[0]);
    expect(getUserById.mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[1]);
    expect(rpc).toHaveBeenNthCalledWith(1, 'admin_invite_password_begin', { p_actor: ADMIN, p_invite: ID });
    expect(rpc).toHaveBeenNthCalledWith(2, 'admin_invite_password_issued', { p_actor: ADMIN, p_invite: ID });
  });
  it('the password reaches only GoTrue and the response: not an RPC argument, not a log line, not the audit inputs', async () => {
    const body = await (await h.POST(post(ASK))).json();
    const pw = body.temporary_password;
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(pw);
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(pw);
    const { temporary_password, ...rest } = body;
    expect(JSON.stringify(rest)).not.toContain(pw);
    expect(JSON.stringify(rest)).not.toContain('temp_password_check');
  });
  it('every call issues a different password', async () => {
    const a = await (await h.POST(post(ASK))).json();
    const b = await (await h.POST(post(ASK))).json();
    expect(a.temporary_password).not.toBe(b.temporary_password);
  });
  it('non-admin 403 and no session 401 before anything else; cross-origin 403', async () => {
    for (const denial of [{ ok: false, status: 401, code: 'SESSION_REQUIRED' }, { ok: false, status: 403, code: 'ADMIN_REQUIRED' }]) {
      adminGate.mockResolvedValueOnce(denial);
      expect((await h.POST(post(ASK))).status).toBe(denial.status);
    }
    expect((await h.POST(post(ASK, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await h.POST(post(ASK, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled(); expect(updateUserById).not.toHaveBeenCalled();
  });
  it('invalid id is 422 without touching anything', async () => {
    for (const id of ['nope', undefined, 7, '']) expect((await h.POST(post({ action: 'temporary_password', id }))).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled(); expect(updateUserById).not.toHaveBeenCalled();
  });
  it('maps begin refusals: unknown 404, revoked / no account / deletion pending 409; never writes to GoTrue', async () => {
    for (const [code, status] of [['NOT_FOUND', 404], ['INVITE_REVOKED', 409], ['INVITE_NO_ACCOUNT', 409]]) {
      rpc.mockResolvedValueOnce({ data: { ok: false, code }, error: null });
      const res = await h.POST(post(ASK));
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ ok: false, code });
    }
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'ACCOUNT_DELETION_PENDING' } });
    expect((await h.POST(post(ASK))).status).toBe(409);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'ACCESS_ADMIN_REQUIRED' } });
    expect((await h.POST(post(ASK))).status).toBe(403);
    expect(updateUserById).not.toHaveBeenCalled();
  });
  it('refuses to target the acting admin', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, user_id: ADMIN }, error: null });
    const res = await h.POST(post(ASK));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, code: 'SELF_TARGET' });
    expect(updateUserById).not.toHaveBeenCalled();
  });
  it('a GoTrue failure is 502 with a stable code and no provider text; the issued step is not called', async () => {
    updateUserById.mockResolvedValueOnce({ data: null, error: { message: 'smtp.secret.example weak password at 10.0.0.9', status: 422 } });
    let res = await h.POST(post(ASK));
    expect(res.status).toBe(502);
    let text = JSON.stringify(await res.json());
    expect(text).toContain('TEMP_PASSWORD_FAILED'); expect(text).not.toContain('secret'); expect(text).not.toContain('10.0.0.9');
    updateUserById.mockRejectedValueOnce(new Error('network down 10.0.0.9'));
    res = await h.POST(post(ASK));
    expect(res.status).toBe(502); expect(JSON.stringify(await res.json())).not.toContain('10.0.0.9');
    expect(rpc.mock.calls.map(c => c[0])).toEqual(['admin_invite_password_begin', 'admin_invite_password_begin']);
  });
  it('a read-back that shows another fingerprint is 409 TEMP_PASSWORD_SUPERSEDED; a read-back failure is 502; neither returns the password nor calls issued', async () => {
    getUserById.mockResolvedValueOnce({ data: { user: { id: TARGET, app_metadata: { password_change_required: true, temp_password_check: 'other:fingerprint' } } }, error: null });
    let res = await h.POST(post(ASK));
    expect(res.status).toBe(409);
    let body = await res.json();
    expect(body).toEqual({ ok: false, code: 'TEMP_PASSWORD_SUPERSEDED' });
    getUserById.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    res = await h.POST(post(ASK));
    expect(res.status).toBe(502);
    getUserById.mockRejectedValueOnce(new Error('timeout'));
    res = await h.POST(post(ASK));
    expect(res.status).toBe(502);
    expect(rpc.mock.calls.map(c => c[0]).filter(n => n === 'admin_invite_password_issued')).toHaveLength(0);
  });
  it('an issued-step failure never returns the password (the admin retries; the next password overwrites this one)', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, user_id: TARGET }, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'connection refused 10.0.0.1' } });
    const res = await h.POST(post(ASK));
    expect(res.status).toBe(503);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain('10.0.0.1'); expect(text).not.toContain('temporary_password');
    const pw = updateUserById.mock.calls[0][1].password;
    expect(text).not.toContain(pw);
    rpc.mockResolvedValueOnce({ data: { ok: true, user_id: TARGET }, error: null })
      .mockResolvedValueOnce({ data: { ok: false, code: 'INVITE_REVOKED' }, error: null });
    const revoked = await h.POST(post(ASK));
    expect(revoked.status).toBe(409);
    expect(JSON.stringify(await revoked.json())).not.toContain('temporary_password');
  });
  it('existing actions are untouched (resend/revoke still validate)', async () => {
    expect((await h.POST(post({ action: 'delete', id: ID }))).status).toBe(422);
  });
});
