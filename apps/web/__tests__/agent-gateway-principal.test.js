// resolveAgentPrincipal (spec §3.3, G1): Authorization Bearer + an `agent` api_token, nothing else.
import { describe, expect, it, vi } from 'vitest';
import { resolveAgentPrincipal } from '../app/api/lib/agent-gateway/principal.js';
import { hashToken } from '../app/api/lib/auth/api-token.js';
import { A, TOKEN_A, makeDb, newToken } from './helpers/agent-gateway-fixtures.js';

const NOW = new Date('2026-10-23T03:00:00Z');
const live = { ok: true, id: TOKEN_A, user_id: A, kind: 'agent', scopes: ['life:read', 'knowledge:read'], expires_at: '2030-01-01T00:00:00+00:00' };
const run = async (headers, reply = live, { url = 'https://pa.example/api/mcp' } = {}) => {
  const db = makeDb({ resolve_api_token: reply });
  const principal = await resolveAgentPrincipal(new Request(url, { headers }), { getDb: () => db, now: () => NOW });
  return { principal, db };
};

describe('resolveAgentPrincipal', () => {
  it('accepts a live agent token and returns user, token id, scopes and expiry', async () => {
    const token = newToken();
    const { principal, db } = await run({ authorization: `Bearer ${token}` });
    expect(principal).toEqual({ ok: true, userId: A, tokenId: TOKEN_A, scopes: ['life:read', 'knowledge:read'], expiresAt: '2030-01-01T00:00:00+00:00' });
    expect(db.calls.rpc).toEqual([['resolve_api_token', { p_hash: hashToken(token) }]]);
  });
  it('accepts the scheme in any case', async () => expect((await run({ authorization: `bearer ${newToken()}` })).principal.ok).toBe(true));
  it.each([
    ['no Authorization header', {}],
    ['a Basic header', { authorization: `Basic ${newToken()}` }],
    ['a malformed token', { authorization: 'Bearer short' }],
    ['two tokens in one header', { authorization: `Bearer ${newToken()}, Bearer ${newToken()}` }],
    ['a token with trailing junk', { authorization: `Bearer ${newToken()} extra` }],
    ['only a cookie', { cookie: 'sb-access-token=1; session=2' }],
  ])('%s -> 401 without asking the database', async (_label, headers) => {
    const { principal, db } = await run(headers);
    expect(principal).toMatchObject({ ok: false, status: 401, code: 'UNAUTHORIZED' });
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it('rejects ?token= before looking at anything else, even with a valid header', async () => {
    const t = newToken();
    const { principal, db } = await run({ authorization: `Bearer ${t}` }, live, { url: `https://pa.example/api/mcp?token=${t}` });
    expect(principal).toMatchObject({ ok: false, status: 401 });
    expect(db.rpc).not.toHaveBeenCalled();
    const alone = await run({}, live, { url: `https://pa.example/api/mcp?token=${t}` });
    expect(alone.principal.status).toBe(401);
    expect(alone.db.rpc).not.toHaveBeenCalled();
  });
  it.each(['clipper', 'ima_connector', 'bot', null])('a token of kind %s is 401', async kind => {
    const { principal } = await run({ authorization: `Bearer ${newToken()}` }, { ...live, kind, scopes: [], expires_at: null });
    expect(principal).toMatchObject({ ok: false, status: 401 });
  });
  it('an unknown, revoked or expired token (NOT_FOUND) is 401', async () => {
    expect((await run({ authorization: `Bearer ${newToken()}` }, { ok: false, code: 'NOT_FOUND' })).principal).toMatchObject({ ok: false, status: 401 });
  });
  it.each([
    ['a malformed token id', { ...live, id: 'x' }],
    ['an agent token with no scopes', { ...live, scopes: [] }],
    ['an agent token with a foreign scope', { ...live, scopes: ['life:read', 'admin'] }],
    ['an agent token without an expiry', { ...live, expires_at: null }],
  ])('a database answer that cannot be a live agent token (%s) never authenticates', async (_label, reply) => {
    const { principal } = await run({ authorization: `Bearer ${newToken()}` }, reply);
    expect(principal.ok).toBe(false);
    expect([401, 503]).toContain(principal.status);
  });
  it('an agent token that is expired by the local clock is 401 (defence in depth)', async () => {
    expect((await run({ authorization: `Bearer ${newToken()}` }, { ...live, expires_at: '2026-10-23T03:00:00+00:00' })).principal.status).toBe(401);
    expect((await run({ authorization: `Bearer ${newToken()}` }, { ...live, expires_at: '2026-10-23T03:00:01+00:00' })).principal.ok).toBe(true);
  });
  it('an infrastructure failure is 503 (closed, but not a verdict on the credential)', async () => {
    const t = newToken();
    const failing = { __error: { message: 'boom' } };
    expect((await run({ authorization: `Bearer ${t}` }, failing)).principal).toMatchObject({ ok: false, status: 503, code: 'TEMPORARILY_UNAVAILABLE' });
    const throwing = await resolveAgentPrincipal(new Request('https://pa.example/x', { headers: { authorization: `Bearer ${t}` } }), { getDb: () => { throw new Error('no env'); } });
    expect(throwing).toMatchObject({ ok: false, status: 503 });
  });
  it('never reads the cookie header, with or without a bearer', async () => {
    const headers = new Headers({ authorization: `Bearer ${newToken()}`, cookie: 'sb=1' });
    const get = vi.fn(name => headers.get(name));
    const db = makeDb({ resolve_api_token: live });
    await resolveAgentPrincipal({ url: 'https://pa.example/x', headers: { get } }, { getDb: () => db, now: () => NOW });
    expect(get.mock.calls.map(([name]) => String(name).toLowerCase())).toEqual(['authorization']);
  });
});
