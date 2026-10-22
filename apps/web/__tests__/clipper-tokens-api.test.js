// __tests__/clipper-tokens-api.test.js — P0-c: personal clipper credentials API. Session-only,
// same-origin; plaintext only in the issuing response; listing is metadata only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClipperTokensHandler, clipperAppUrl } from '../app/api/lib/settings/clipper-tokens.js';

const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const tokenId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ORIGIN = 'https://pa.example';
// Test-only plaintext shape (43 base64url chars); generated here, never a real credential.
const plaintext = 'T'.repeat(43);

let identity, rows, rpc;
function db() {
  const query = { eq: vi.fn(() => query), is: vi.fn(() => query), order: vi.fn(async () => ({ data: rows, error: null })), select: vi.fn(() => query) };
  return { from: vi.fn(() => query), rpc, _query: query };
}
let sessionDb;
const handler = () => createClipperTokensHandler({ resolveUser: async () => identity, getSessionDb: async () => sessionDb, env: () => ({ APP_URL: 'https://osbornpa.com/' }) });
const req = (method, { body, headers = {}, origin = ORIGIN, principal = user } = {}) => new Request(`${ORIGIN}/api/settings/clipper-tokens`, {
  method, headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}), ...(principal ? { 'X-PA-Expected-Principal': principal } : {}), ...headers },
  ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
});

beforeEach(() => {
  identity = { userId: user, source: 'session' };
  rows = [{ id: tokenId, kind: 'clipper', name: 'clipper', label: 'MacBook', created_at: '2026-10-11T00:00:00Z', last_used_at: null }];
  rpc = vi.fn(async (name, params) => {
    if (name === 'issue_api_token') return { data: { ok: true, id: tokenId, token: plaintext, kind: 'clipper', label: params.p_label, created_at: '2026-10-11T00:00:00Z' }, error: null };
    if (name === 'revoke_api_token') return { data: params.p_id === tokenId ? { ok: true, id: tokenId, revoked_at: '2026-10-11T01:00:00Z' } : { ok: false, code: 'NOT_FOUND' }, error: null };
    return { data: null, error: { message: 'unknown' } };
  });
  sessionDb = db();
});

describe('gate', () => {
  it.each([['no session', { userId: null, source: null }], ['a legacy bearer', { userId: user, source: 'integration_token' }], ['a personal token', { userId: user, source: 'api_token' }]])
  ('refuses %s with 401 and never touches the database', async (_, who) => {
    identity = who;
    for (const method of ['GET', 'POST', 'DELETE']) {
      const res = await handler()[method](req(method, method === 'GET' ? {} : { body: {} }));
      expect(res.status).toBe(401); expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    }
    expect(sessionDb.from).not.toHaveBeenCalled(); expect(rpc).not.toHaveBeenCalled();
  });
  it('mutations need a same-origin Origin and the expected principal; GET does not', async () => {
    expect((await handler().GET(req('GET', { origin: null, principal: null }))).status).toBe(200);
    expect((await handler().POST(req('POST', { body: {}, origin: 'https://evil.invalid' }))).status).toBe(403);
    expect((await handler().POST(req('POST', { body: {}, origin: null }))).status).toBe(403);
    expect((await handler().DELETE(req('DELETE', { body: { id: tokenId }, principal: other }))).status).toBe(409);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('GET', () => {
  it('lists the user\'s active clipper tokens as metadata only, scoped by user and kind', async () => {
    const res = await handler().GET(req('GET'));
    const body = await res.json();
    expect(body).toEqual({ ok: true, principal: user, app_url: 'https://osbornpa.com',
      tokens: [{ id: tokenId, kind: 'clipper', label: 'MacBook', created_at: '2026-10-11T00:00:00Z', last_used_at: null }] });
    expect(JSON.stringify(body)).not.toContain('hash');
    expect(sessionDb._query.select.mock.calls[0][0]).not.toMatch(/token_hash|\*/);
    expect(sessionDb._query.eq).toHaveBeenCalledWith('user_id', user);
    expect(sessionDb._query.eq).toHaveBeenCalledWith('kind', 'clipper');
    expect(sessionDb._query.is).toHaveBeenCalledWith('revoked_at', null);
  });
  it('falls back to the label-less name and reports database failure as 503', async () => {
    rows = [{ id: tokenId, kind: 'clipper', name: 'clipper', label: null, created_at: 'x', last_used_at: 'y' }];
    expect((await (await handler().GET(req('GET'))).json()).tokens[0]).toMatchObject({ label: 'clipper', last_used_at: 'y' });
    sessionDb._query.order = vi.fn(async () => ({ data: null, error: { message: 'boom' } }));
    expect((await handler().GET(req('GET'))).status).toBe(503);
  });
});

describe('POST', () => {
  it('issues through issue_api_token as the session and returns the plaintext once, with bookmarklet inputs', async () => {
    const res = await handler().POST(req('POST', { body: { label: '  MacBook Chrome  ' } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(rpc).toHaveBeenCalledWith('issue_api_token', { p_kind: 'clipper', p_label: 'MacBook Chrome' });
    expect(body).toEqual({ ok: true, principal: user, app_url: 'https://osbornpa.com',
      issued: { id: tokenId, kind: 'clipper', label: 'MacBook Chrome', created_at: '2026-10-11T00:00:00Z', token: plaintext } });
    // A later GET never carries the plaintext.
    expect(JSON.stringify(await (await handler().GET(req('GET'))).json())).not.toContain(plaintext);
  });
  it('accepts an empty label, rejects malformed bodies, maps TOKEN_LIMIT to 409', async () => {
    expect((await handler().POST(req('POST', { body: {} }))).status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith('issue_api_token', { p_kind: 'clipper', p_label: null });
    expect((await handler().POST(req('POST', { body: '{bad' }))).status).toBe(400);
    expect((await handler().POST(req('POST', { body: { label: 5 } }))).status).toBe(400);
    expect((await handler().POST(req('POST', { body: {}, headers: { 'Content-Type': 'text/plain' } }))).status).toBe(400);
    rpc = vi.fn(async () => ({ data: { ok: false, code: 'TOKEN_LIMIT' }, error: null })); sessionDb = db();
    const limited = await handler().POST(req('POST', { body: {} }));
    expect(limited.status).toBe(409); expect(await limited.json()).toEqual({ ok: false, error: { code: 'TOKEN_LIMIT' } });
  });
  it('never issues any other kind', async () => {
    await handler().POST(req('POST', { body: { label: 'x', kind: 'bot' } }));
    expect(rpc.mock.calls.every(([, params]) => params.p_kind === 'clipper' || params.p_kind === 'ima_connector')).toBe(true);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('kind = ima_connector (phase 2 P2-a)', () => {
  const imaReq = (method, opts = {}) => req(method, opts);
  it('GET ?kind=ima_connector lists only that kind; default and unknown kinds', async () => {
    const get = (qs) => handler().GET(new Request(`${ORIGIN}/api/settings/clipper-tokens${qs}`, { method: 'GET' }));
    expect((await get('?kind=ima_connector')).status).toBe(200);
    expect(sessionDb._query.eq).toHaveBeenCalledWith('kind', 'ima_connector');
    sessionDb = db(); expect((await get('')).status).toBe(200);
    expect(sessionDb._query.eq).toHaveBeenCalledWith('kind', 'clipper');
    expect((await get('?kind=bot')).status).toBe(400);
  });
  it('POST issues an ima_connector token with that kind and returns the plaintext once', async () => {
    rpc = vi.fn(async (_n, params) => ({ data: { ok: true, id: tokenId, token: plaintext, kind: params.p_kind, label: params.p_label, created_at: 'now' }, error: null }));
    sessionDb = db();
    const res = await handler().POST(imaReq('POST', { body: { kind: 'ima_connector', label: 'Mac mini' } }));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('issue_api_token', { p_kind: 'ima_connector', p_label: 'Mac mini' });
    expect((await res.json()).issued).toMatchObject({ kind: 'ima_connector', token: plaintext });
  });
  it.each(['bot', 'admin', 5, null])('POST refuses kind %s', async (kind) => {
    const res = await handler().POST(imaReq('POST', { body: { kind } }));
    if (kind === null) expect(res.status).toBe(200); else expect(res.status).toBe(400);
  });
});

describe('DELETE', () => {
  it('revokes through revoke_api_token as the session', async () => {
    const res = await handler().DELETE(req('DELETE', { body: { id: tokenId } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, principal: user, revoked: { id: tokenId, revoked_at: '2026-10-11T01:00:00Z' } });
    expect(rpc).toHaveBeenCalledWith('revoke_api_token', { p_id: tokenId });
  });
  it('rejects a malformed id and reports an unknown one as 404', async () => {
    expect((await handler().DELETE(req('DELETE', { body: { id: 'nope' } }))).status).toBe(400);
    const missing = await handler().DELETE(req('DELETE', { body: { id: other } }));
    expect(missing.status).toBe(404); expect(await missing.json()).toEqual({ ok: false, error: { code: 'NOT_FOUND' } });
  });
});

describe('clipperAppUrl', () => {
  it('prefers APP_URL without a trailing slash, else the request origin', () => {
    const request = new Request('https://pa.example/api/settings/clipper-tokens');
    expect(clipperAppUrl(request, { APP_URL: 'https://osbornpa.com/' })).toBe('https://osbornpa.com');
    expect(clipperAppUrl(request, {})).toBe('https://pa.example');
  });
});
