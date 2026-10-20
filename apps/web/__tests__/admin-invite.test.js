// Second-user Phase 1 §4.1: POST/GET /api/admin/invite (admin session only, same origin, service RPCs,
// Supabase Auth Admin inviteUserByEmail with the set-password callback). Supabase is mocked.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createAdminInviteHandlers } from '../app/api/lib/invite/admin-invite.js';
import { FEATURE_CATALOGUE, PHASE1_INVITE_GRANTS, normalizeInviteGrants } from '../app/api/lib/invite/grants.js';

const ADMIN = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const ID = '33333333-3333-4333-8333-333333333333';
const ORIGIN = 'https://pa.example';
const invite = (o = {}) => ({ id: ID, email: 'b@example.com', status: 'pending', invited_at: 't0', expires_at: 't1', user_created_at: null, accepted_at: null, grants: PHASE1_INVITE_GRANTS, ...o });
const post = (body, headers = {}) => new Request(`${ORIGIN}/api/admin/invite`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
const get = () => new Request(`${ORIGIN}/api/admin/invite`, { method: 'GET' });
let rpc, inviteUserByEmail, requireAdmin, h;
beforeEach(() => {
  rpc = vi.fn(async (name) => ({ data: {
    admin_invite_create: { ok: true, invite: invite() },
    admin_invite_resend: { ok: true, invite: invite({ status: 'created' }) },
    admin_invite_revoke: { ok: true, invite: invite({ status: 'revoked' }) },
    admin_invite_list: { ok: true, invites: [invite()] },
  }[name], error: null }));
  inviteUserByEmail = vi.fn(async () => ({ data: { user: { id: 'u', email: 'b@example.com', confirmation_token: 'secret-link-token' } }, error: null }));
  requireAdmin = vi.fn(async () => ({ ok: true, userId: ADMIN }));
  h = createAdminInviteHandlers({ requireAdmin, supabase: () => ({ rpc, auth: { admin: { inviteUserByEmail } } }) });
});

describe('invite grant catalogue', () => {
  it('Phase 1 defaults are the §9 set and a subset of the §3.1 catalogue', () => {
    expect([...PHASE1_INVITE_GRANTS].sort()).toEqual(['article_quality', 'knowledge_capture', 'knowledge_reader', 'semantic_search']);
    expect(FEATURE_CATALOGUE).toHaveLength(18);
    for (const g of PHASE1_INVITE_GRANTS) expect(FEATURE_CATALOGUE).toContain(g);
    for (const g of ['translate', 'digest', 'brain_machine', 'knowledge_digest']) expect(PHASE1_INVITE_GRANTS).not.toContain(g);
  });
  it('normalizes: default when omitted, dedupe + sort, refuses anything outside the catalogue', () => {
    expect(normalizeInviteGrants(undefined)).toEqual([...PHASE1_INVITE_GRANTS].sort());
    expect(normalizeInviteGrants(['semantic_search', 'knowledge_reader', 'semantic_search'])).toEqual(['knowledge_reader', 'semantic_search']);
    expect(normalizeInviteGrants([])).toEqual([]);
    for (const bad of [['root'], 'knowledge_reader', [1], null, { a: 1 }]) expect(normalizeInviteGrants(bad)).toBeNull();
  });
});

describe('/api/admin/invite', () => {
  it('refuses non-admins before touching Supabase', async () => {
    for (const denial of [{ ok: false, status: 401, code: 'SESSION_REQUIRED' }, { ok: false, status: 403, code: 'ADMIN_REQUIRED' }]) {
      requireAdmin.mockResolvedValueOnce(denial).mockResolvedValueOnce(denial);
      expect((await h.POST(post({ email: 'b@example.com' }))).status).toBe(denial.status);
      expect((await h.GET(get())).status).toBe(denial.status);
    }
    expect(rpc).not.toHaveBeenCalled(); expect(inviteUserByEmail).not.toHaveBeenCalled();
  });
  it('refuses cross-site and foreign-origin posts, non-JSON and oversized bodies', async () => {
    expect((await h.POST(post({ email: 'b@example.com' }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await h.POST(post({ email: 'b@example.com' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await h.POST(new Request(`${ORIGIN}/api/admin/invite`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: ORIGIN }, body: '{}' }))).status).toBe(415);
    expect((await h.POST(post({ email: 'b@example.com', pad: 'x'.repeat(20000) }))).status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('create: records the invite, then sends the Supabase invite with the set-password callback', async () => {
    const res = await h.POST(post({ email: '  B@Example.com ' }));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('admin_invite_create', { p_actor: ADMIN, p_email: 'b@example.com', p_grants: [...PHASE1_INVITE_GRANTS].sort() });
    expect(inviteUserByEmail).toHaveBeenCalledWith('b@example.com', { redirectTo: `${ORIGIN}/auth/callback?next=%2Fauth%2Fset-password` });
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(inviteUserByEmail.mock.invocationCallOrder[0]);
    const body = await res.json();
    expect(body).toEqual({ ok: true, invite: invite() });
    expect(JSON.stringify(body)).not.toContain('secret-link-token');
    expect(res.headers.get('cache-control')).toContain('no-store');
  });
  it('create: explicit grants must stay inside the catalogue; bad email refused', async () => {
    await h.POST(post({ email: 'b@example.com', grants: ['knowledge_reader'] }));
    expect(rpc).toHaveBeenCalledWith('admin_invite_create', expect.objectContaining({ p_grants: ['knowledge_reader'] }));
    expect((await h.POST(post({ email: 'b@example.com', grants: ['knowledge_reader', 'root'] }))).status).toBe(422);
    expect((await h.POST(post({ email: 'nope' }))).status).toBe(422);
    expect((await h.POST(post({ email: 'a'.repeat(250) + '@x.io' }))).status).toBe(422);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('create: database refusals map to stable codes and never send an email', async () => {
    for (const [code, status] of [['INVITE_EXISTS', 409], ['INVITE_EMAIL_EXISTS', 409]]) {
      rpc.mockResolvedValueOnce({ data: { ok: false, code }, error: null });
      const res = await h.POST(post({ email: 'b@example.com' }));
      expect(res.status).toBe(status); expect(await res.json()).toEqual({ ok: false, code });
    }
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'ACCESS_ADMIN_REQUIRED' } });
    expect((await h.POST(post({ email: 'b@example.com' }))).status).toBe(403);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'connection refused to 10.0.0.1' } });
    const down = await h.POST(post({ email: 'b@example.com' }));
    expect(down.status).toBe(503); expect(JSON.stringify(await down.json())).not.toContain('10.0.0.1');
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });
  it('create: a failed email send keeps the pending invite and says so without provider text', async () => {
    inviteUserByEmail.mockResolvedValueOnce({ data: null, error: { message: 'SMTP 535 auth failed for smtp.secret.example', status: 500 } });
    const res = await h.POST(post({ email: 'b@example.com' }));
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toEqual({ ok: false, code: 'INVITE_EMAIL_FAILED', invite: invite() });
    expect(JSON.stringify(body)).not.toContain('smtp');
  });
  it('resend re-sends to the invite email; revoke sends nothing', async () => {
    const r = await h.POST(post({ action: 'resend', id: ID }));
    expect(r.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('admin_invite_resend', { p_actor: ADMIN, p_invite: ID });
    expect(inviteUserByEmail).toHaveBeenCalledWith('b@example.com', { redirectTo: `${ORIGIN}/auth/callback?next=%2Fauth%2Fset-password` });
    inviteUserByEmail.mockClear();
    const v = await h.POST(post({ action: 'revoke', id: ID }));
    expect(await v.json()).toEqual({ ok: true, invite: invite({ status: 'revoked' }) });
    expect(rpc).toHaveBeenCalledWith('admin_invite_revoke', { p_actor: ADMIN, p_invite: ID });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'INVITE_ACCEPTED' }, error: null });
    expect((await h.POST(post({ action: 'resend', id: ID }))).status).toBe(409);
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'NOT_FOUND' }, error: null });
    expect((await h.POST(post({ action: 'revoke', id: ID }))).status).toBe(404);
    expect((await h.POST(post({ action: 'resend', id: 'not-a-uuid' }))).status).toBe(422);
    expect((await h.POST(post({ action: 'delete', id: ID }))).status).toBe(422);
  });
  it('GET lists invite rows plus the catalogue and defaults', async () => {
    const res = await h.GET(get());
    expect(rpc).toHaveBeenCalledWith('admin_invite_list', { p_actor: ADMIN });
    expect(await res.json()).toEqual({ ok: true, invites: [invite()], catalogue: FEATURE_CATALOGUE, defaults: PHASE1_INVITE_GRANTS });
  });
});
