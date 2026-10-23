// POST /api/invite/accept (second-user §4.1 step 4): after the invitee sets a password the browser asks the
// server to mark the invite accepted for the session user. Idempotent; session only; same origin.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createInviteAcceptHandler } from '../app/api/lib/invite/accept.js';

const U = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const post = (headers = {}) => new Request('https://pa.example/api/invite/accept', { method: 'POST', headers: { origin: 'https://pa.example', ...headers } });
let rpc, authenticate, handler;
beforeEach(() => {
  rpc = vi.fn(async () => ({ data: { ok: true, status: 'accepted', accepted_at: 't', already: false }, error: null }));
  authenticate = vi.fn(async () => ({ userId: U, source: 'session' }));
  handler = createInviteAcceptHandler({ authenticate, supabase: () => ({ rpc }) });
});

describe('/api/invite/accept', () => {
  it('marks the session user accepted', async () => {
    const res = await handler(post());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 'accepted', already: false });
    expect(rpc).toHaveBeenCalledWith('invite_mark_accepted', { p_user: U });
  });
  it('is idempotent and harmless for accounts without an invite', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, status: 'accepted', accepted_at: 't', already: true }, error: null });
    expect(await (await handler(post())).json()).toEqual({ ok: true, status: 'accepted', already: true });
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'NOT_FOUND' }, error: null });
    expect(await (await handler(post())).json()).toEqual({ ok: true, status: 'none', already: false });
  });
  it('an unknown refusal (the retired PASSWORD_NOT_SET included) is 503, never a 409 the page would act on', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'PASSWORD_NOT_SET' }, error: null });
    const res = await handler(post());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, code: 'INVITE_UNAVAILABLE' });
  });
  it('a revoked invite is refused; database failures are 503 without detail', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'INVITE_REVOKED' }, error: null });
    expect((await handler(post())).status).toBe(403);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'db at 10.1.1.1 down' } });
    const res = await handler(post());
    expect(res.status).toBe(503); expect(JSON.stringify(await res.json())).not.toContain('10.1.1.1');
  });
  it('requires a verified session and the same origin', async () => {
    for (const identity of [{ userId: null, source: null }, { userId: U, source: 'integration_token' }, { userId: U, source: 'api_token' }]) {
      authenticate.mockResolvedValueOnce(identity);
      expect((await handler(post())).status).toBe(401);
    }
    expect((await handler(post({ origin: 'https://evil.example' }))).status).toBe(403);
    expect((await handler(post({ 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});
