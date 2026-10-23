// W1: POST /api/account/password (design §3.5): the session user whose account carries
// app_metadata.password_change_required sets a new password; the server changes the password and clears the
// flag in ONE Auth Admin write. Session only, same origin. Supabase is mocked.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createForcedPasswordHandler } from '../app/api/lib/account/forced-password.js';
import { passwordCheck } from '../app/api/lib/invite/temp-password.js';

const U = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ORIGIN = 'https://pa.example';
const TEMP = 'Tmp-Password-1234';
const NEW = 'a brand new password';
const post = (body, headers = {}) => new Request(`${ORIGIN}/api/account/password`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

let meta, sessionUser, getUserById, updateUserById, authenticate, handler, spies;
beforeEach(() => {
  meta = { password_change_required: true, temp_password_check: passwordCheck(TEMP) };
  sessionUser = vi.fn(async () => ({ data: { user: { id: U, app_metadata: { ...meta } } }, error: null }));
  getUserById = vi.fn(async () => ({ data: { user: { id: U, app_metadata: { ...meta } } }, error: null })); // read-back
  updateUserById = vi.fn(async () => ({ data: { user: { id: U } }, error: null }));
  authenticate = vi.fn(async () => ({ userId: U, source: 'session' }));
  handler = createForcedPasswordHandler({ authenticate, sessionUser, supabase: () => ({ auth: { admin: { getUserById, updateUserById } } }) });
  spies = ['log', 'info', 'warn', 'error', 'debug'].map(m => vi.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => vi.restoreAllMocks());

describe('/api/account/password', () => {
  it('changes the password and clears the flag in one write', async () => {
    getUserById.mockResolvedValueOnce({ data: { user: { id: U, app_metadata: { password_change_required: false, temp_password_check: meta.temp_password_check } } }, error: null });
    const res = await handler(post({ password: NEW }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(await res.json()).toEqual({ ok: true });
    expect(updateUserById).toHaveBeenCalledTimes(1);
    expect(updateUserById).toHaveBeenCalledWith(U, { password: NEW, app_metadata: { password_change_required: false } });
  });
  it('never echoes or logs the password', async () => {
    const res = await handler(post({ password: NEW }));
    expect(JSON.stringify(await res.json())).not.toContain(NEW);
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(NEW);
  });
  it('requires a verified session and the same origin, before any Auth call', async () => {
    for (const identity of [{ userId: null, source: null }, { userId: U, source: 'integration_token' }, { userId: U, source: 'api_token' }, { error: 'x' }]) {
      authenticate.mockResolvedValueOnce(identity);
      expect((await handler(post({ password: NEW }))).status).toBe(401);
    }
    authenticate.mockRejectedValueOnce(new Error('x'));
    expect((await handler(post({ password: NEW }))).status).toBe(401);
    expect((await handler(post({ password: NEW }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await handler(post({ password: NEW }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect(sessionUser).not.toHaveBeenCalled(); expect(updateUserById).not.toHaveBeenCalled();
  });
  it('validates the body first: JSON, string, 8..72 characters', async () => {
    expect((await handler(post('{not json'))).status).toBe(422);
    expect((await handler(new Request(`${ORIGIN}/api/account/password`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, body: '{}' }))).status).toBe(415);
    for (const password of [undefined, null, 12345678, ['a'.repeat(10)], 'x'.repeat(7), 'x'.repeat(73)]) {
      expect((await handler(post({ password }))).status).toBe(422);
    }
    expect(sessionUser).not.toHaveBeenCalled();
    expect((await handler(post({ password: 'x'.repeat(8) }))).status).toBe(200);
    expect((await handler(post({ password: 'x'.repeat(72) }))).status).toBe(200);
  });
  it('is only for flagged accounts: otherwise 409 PASSWORD_CHANGE_NOT_REQUIRED and no write', async () => {
    for (const app_metadata of [{}, { password_change_required: false }, { password_change_required: 'true' }, undefined]) {
      sessionUser.mockResolvedValueOnce({ data: { user: { id: U, app_metadata } }, error: null });
      const res = await handler(post({ password: NEW }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, code: 'PASSWORD_CHANGE_NOT_REQUIRED' });
    }
    expect(updateUserById).not.toHaveBeenCalled();
  });
  it('refuses to set the temporary password back', async () => {
    const res = await handler(post({ password: TEMP }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, code: 'PASSWORD_UNCHANGED' });
    expect(updateUserById).not.toHaveBeenCalled();
  });
  it('GoTrue refusing the password is 422 PASSWORD_REJECTED without provider text; lookup failures are 503', async () => {
    updateUserById.mockResolvedValueOnce({ data: null, error: { message: 'Password is known to be weak at 10.0.0.9', code: 'weak_password' } });
    let res = await handler(post({ password: NEW }));
    expect(res.status).toBe(422);
    const text = JSON.stringify(await res.json());
    expect(text).toContain('PASSWORD_REJECTED'); expect(text).not.toContain('10.0.0.9'); expect(text).not.toContain(NEW);
    sessionUser.mockResolvedValueOnce({ data: null, error: { message: 'down 10.0.0.9' } });
    res = await handler(post({ password: NEW }));
    expect(res.status).toBe(503); expect(JSON.stringify(await res.json())).not.toContain('10.0.0.9');
    sessionUser.mockRejectedValueOnce(new Error('timeout'));
    expect((await handler(post({ password: NEW }))).status).toBe(503);
  });
  it('a re-issue between check and write that makes the submitted password the new temporary one: flag written back, 422', async () => {
    const reissued = passwordCheck(NEW);
    getUserById.mockResolvedValueOnce({ data: { user: { id: U, app_metadata: { password_change_required: false, temp_password_check: reissued } } }, error: null });
    const res = await handler(post({ password: NEW }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, code: 'PASSWORD_UNCHANGED' });
    expect(updateUserById).toHaveBeenCalledTimes(2);
    expect(updateUserById).toHaveBeenLastCalledWith(U, { app_metadata: { password_change_required: true } });
  });
  it('read-back failure: best-effort write back of the flag, 502 PASSWORD_CHANGE_FAILED; a failed write back is still 502', async () => {
    getUserById.mockResolvedValueOnce({ data: null, error: { message: 'x' } });
    let res = await handler(post({ password: NEW }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ ok: false, code: 'PASSWORD_CHANGE_FAILED' });
    expect(updateUserById).toHaveBeenLastCalledWith(U, { app_metadata: { password_change_required: true } });
    getUserById.mockRejectedValueOnce(new Error('timeout'));
    updateUserById.mockResolvedValueOnce({ data: {}, error: null }).mockRejectedValueOnce(new Error('writeback down'));
    res = await handler(post({ password: NEW }));
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain(NEW);
  });
});
