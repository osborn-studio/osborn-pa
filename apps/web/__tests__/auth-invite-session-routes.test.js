// W2 (2026-10-23): the server-side fallback for /auth/set-password: session probe, server-side password set and
// bounded page telemetry. Logic: app/api/lib/auth/invite-session.js.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPageEventHandler, createSessionHandler, createSetPasswordHandler } from '../app/api/lib/auth/invite-session.js';

const UID = '33333333-3333-4333-8333-333333333333';
const auth = { getUser: vi.fn(), updateUser: vi.fn() };
const applyCookies = vi.fn(r => { r.headers.set('x-applied', '1'); return r; });
const route = () => ({ supabase: { auth }, applyCookies });
const audit = vi.fn(async () => {});
const req = (path, { method = 'GET', body, headers = {} } = {}) => new Request(`https://pa.example${path}`, {
  method, headers: { origin: 'https://pa.example', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const session = createSessionHandler({ route });
const setPassword = createSetPasswordHandler({ route, audit });
const pageEvent = createPageEventHandler({ route, audit });
const retryable = Object.assign(new Error('fetch failed'), { name: 'AuthRetryableFetchError', status: 0 });

beforeEach(() => {
  auth.getUser.mockReset().mockResolvedValue({ data: { user: { id: UID, email: 'x@example.com' } }, error: null });
  auth.updateUser.mockReset().mockResolvedValue({ data: {}, error: null });
  applyCookies.mockClear(); audit.mockClear();
});

describe('GET /api/auth/session', () => {
  it('answers {ok, user_id} only, uncacheable, and carries refreshed cookies', async () => {
    const res = await session(req('/api/auth/session'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, user_id: UID });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-applied')).toBe('1');
  });
  it('a definitive absence of a session is 401', async () => {
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError', status: 400 }) });
    expect((await session(req('/api/auth/session'))).status).toBe(401);
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    const res = await session(req('/api/auth/session'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false });
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { status: 403, message: 'bad jwt' } });
    expect((await session(req('/api/auth/session'))).status).toBe(401);
  });
  it('a returned or thrown transient failure is 503, never "no session"', async () => {
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: retryable });
    expect((await session(req('/api/auth/session'))).status).toBe(503);
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { status: 502, message: 'bad gateway' } });
    expect((await session(req('/api/auth/session'))).status).toBe(503);
    for (const status of [429, 408]) {
      auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { status, message: 'rate limited' } });
      expect((await session(req('/api/auth/session'))).status).toBe(503);
    }
    auth.getUser.mockRejectedValueOnce(new Error('boom'));
    const res = await session(req('/api/auth/session'));
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('boom');
  });
  it('refuses cross-site requests', async () => {
    expect((await session(req('/api/auth/session', { headers: { origin: 'https://evil.example' } }))).status).toBe(403);
    expect((await session(req('/api/auth/session', { headers: { 'sec-fetch-site': 'cross-site' } }))).status).toBe(403);
    expect(auth.getUser).not.toHaveBeenCalled();
  });
  it('a route that cannot be built (missing env) is a 503', async () => {
    const res = await createSessionHandler({ route: () => { throw new Error('env'); } })(req('/api/auth/session'));
    expect(res.status).toBe(503);
  });
});

describe('POST /api/auth/set-password', () => {
  it('sets the password with the server session, audits without the password', async () => {
    const res = await setPassword(req('/api/auth/set-password', { method: 'POST', body: { password: 'correct horse' } }));
    expect(await res.json()).toEqual({ ok: true });
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'correct horse' });
    expect(audit).toHaveBeenCalledWith({ userId: UID, event: 'invite.password_set', payload: { via: 'server' } });
    expect(JSON.stringify(audit.mock.calls)).not.toContain('correct horse');
    expect(res.headers.get('x-applied')).toBe('1');
  });
  it('validates length (8..72), JSON and type before touching the session', async () => {
    for (const password of ['short', 'x'.repeat(73), 12345678, undefined]) {
      const res = await setPassword(req('/api/auth/set-password', { method: 'POST', body: { password } }));
      expect(res.status).toBe(422);
    }
    const plain = new Request('https://pa.example/api/auth/set-password', { method: 'POST', headers: { origin: 'https://pa.example', 'content-type': 'text/plain' }, body: 'x' });
    expect((await setPassword(plain)).status).toBe(415);
    expect(auth.getUser).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
  it('requires a server session; same origin only', async () => {
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect((await setPassword(req('/api/auth/set-password', { method: 'POST', body: { password: 'correct horse' } }))).status).toBe(401);
    expect((await setPassword(req('/api/auth/set-password', { method: 'POST', body: { password: 'correct horse' }, headers: { origin: 'https://evil.example' } }))).status).toBe(403);
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
  it('a provider failure returns a stable code (no provider text) and is audited with the code only', async () => {
    auth.updateUser.mockResolvedValueOnce({ data: {}, error: new Error('New password should be different from the old password. SECRETDETAIL') });
    const res = await setPassword(req('/api/auth/set-password', { method: 'POST', body: { password: 'correct horse' } }));
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body).toEqual({ ok: false, code: 'auth_error' });
    expect(audit).toHaveBeenCalledWith({ userId: UID, event: 'invite.password_set_failed', payload: { code: 'auth_error' } });
    expect(JSON.stringify([body, audit.mock.calls])).not.toContain('SECRETDETAIL');
  });
});

describe('POST /api/auth/set-password/event', () => {
  const post = body => pageEvent(req('/api/auth/set-password/event', { method: 'POST', body }));
  it('records the allowed events for the session user with at most a stable code', async () => {
    for (const event of ['session_browser', 'session_server_only', 'update_ok']) expect((await post({ event })).status).toBe(200);
    expect((await post({ event: 'update_failed', code: 'rate_limited' })).status).toBe(200);
    expect(audit.mock.calls.map(c => c[0])).toEqual([
      { userId: UID, event: 'invite.page_session_browser', payload: {} },
      { userId: UID, event: 'invite.page_session_server_only', payload: {} },
      { userId: UID, event: 'invite.page_update_ok', payload: {} },
      { userId: UID, event: 'invite.page_update_failed', payload: { code: 'rate_limited' } },
    ]);
  });
  it('rejects unknown events, free-text codes and codes on other events', async () => {
    for (const body of [{ event: 'nope' }, {}, { event: 5 }, { event: 'update_failed', code: 'free text: user@example.com' }, { event: 'update_ok', code: 'auth_error' }, { event: 'session_browser', code: 1 }]) {
      expect((await post(body)).status).toBe(422);
    }
    expect(audit).not.toHaveBeenCalled();
  });
  it('is never recorded without a server session; same origin only; transient failure is 503', async () => {
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
    expect((await post({ event: 'update_ok' })).status).toBe(401);
    auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: retryable });
    expect((await post({ event: 'update_ok' })).status).toBe(503);
    expect((await pageEvent(req('/api/auth/set-password/event', { method: 'POST', body: { event: 'update_ok' }, headers: { origin: 'https://evil.example' } }))).status).toBe(403);
    expect(audit).not.toHaveBeenCalled();
  });
});
