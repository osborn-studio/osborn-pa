// __tests__/clipper-tokens-api.test.js — P0-c: personal clipper credentials API. Session-only,
// same-origin; plaintext only in the issuing response; listing is metadata only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClipperTokensHandler, clipperAppUrl, MANAGED_KINDS } from '../app/api/lib/settings/clipper-tokens.js';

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
  it('never issues a kind this page does not manage (bot)', async () => {
    await handler().POST(req('POST', { body: { label: 'x', kind: 'bot' } }));
    expect(rpc.mock.calls.every(([, params]) => ['clipper', 'ima_connector', 'agent'].includes(params.p_kind))).toBe(true);
    expect(rpc).not.toHaveBeenCalled();
  });
});

it('manages clipper, ima_connector and agent tokens (bot stays out)', () => { expect([...MANAGED_KINDS]).toEqual(['clipper', 'ima_connector', 'agent']); });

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

describe('kind = agent (agent gateway G-a, spec §5)', () => {
  const NOW = Date.parse('2026-10-23T12:00:00Z');
  const agentRow = { id: tokenId, kind: 'agent', name: 'agent', label: 'Claude Code', created_at: '2026-10-23T00:00:00Z', last_used_at: null, scopes: ['knowledge:read'], expires_at: '2026-11-22T00:00:00Z' };
  let logQuery, logCalls;
  // Two tables: api_tokens (the list) and agent_call_log (head counts per token, own rows through RLS).
  function agentDb({ tokens = [agentRow], counts = { [tokenId]: 7 }, countError = false } = {}) {
    const list = { eq: vi.fn(() => list), is: vi.fn(() => list), order: vi.fn(async () => ({ data: tokens, error: null })), select: vi.fn(() => list) };
    logCalls = [];
    return {
      rpc,
      _list: list,
      from: vi.fn((table) => {
        if (table === 'api_tokens') return list;
        if (table !== 'agent_call_log') throw new Error(`unexpected table ${table}`);
        const call = { table, filters: {} };
        logCalls.push(call);
        logQuery = {
          select: vi.fn((columns, options) => { call.select = [columns, options]; return logQuery; }),
          eq: vi.fn((column, value) => { call.filters[column] = value; return logQuery; }),
          gte: vi.fn(async (column, value) => { call.since = [column, value]; return countError ? { count: null, error: { message: 'boom' } } : { count: counts[call.filters.token_id] ?? 0, error: null }; }),
        };
        return logQuery;
      }),
    };
  }
  const agentHandler = () => createClipperTokensHandler({ resolveUser: async () => identity, getSessionDb: async () => sessionDb, env: () => ({ APP_URL: 'https://osbornpa.com/' }), now: () => NOW });
  const agentGet = () => new Request(`${ORIGIN}/api/settings/clipper-tokens?kind=agent`, { method: 'GET' });
  const agentRpc = () => vi.fn(async (name, params) => (name === 'issue_api_token'
    ? { data: { ok: true, id: tokenId, token: plaintext, kind: 'agent', label: params.p_label, created_at: '2026-10-23T12:00:00Z', scopes: [...params.p_scopes].sort(), expires_at: '2026-11-22T12:00:00Z' }, error: null }
    : { data: { ok: true, id: tokenId, revoked_at: 'now' }, error: null }));
  beforeEach(() => { rpc = agentRpc(); sessionDb = agentDb(); });

  it('GET ?kind=agent lists scopes, expiry and the 7-day call count (own rows, no hash)', async () => {
    const res = await agentHandler().GET(agentGet());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, principal: user, app_url: 'https://osbornpa.com', tokens: [
      { id: tokenId, kind: 'agent', label: 'Claude Code', created_at: '2026-10-23T00:00:00Z', last_used_at: null, scopes: ['knowledge:read'], expires_at: '2026-11-22T00:00:00Z', calls_7d: 7 }] });
    expect(sessionDb._list.select.mock.calls[0][0]).toBe('id, kind, name, label, created_at, last_used_at, scopes, expires_at');
    expect(sessionDb._list.eq).toHaveBeenCalledWith('kind', 'agent'); expect(sessionDb._list.eq).toHaveBeenCalledWith('user_id', user);
    expect(sessionDb._list.is).toHaveBeenCalledWith('revoked_at', null);
    expect(logCalls).toHaveLength(1);
    expect(logCalls[0]).toMatchObject({ table: 'agent_call_log', select: ['id', { count: 'exact', head: true }], filters: { user_id: user, token_id: tokenId }, since: ['created_at', '2026-10-16T12:00:00.000Z'] });
    expect(JSON.stringify(body)).not.toMatch(/hash|token":/);
  });
  it('a failing call count degrades to null instead of failing the list; clipper lists keep their exact shape', async () => {
    sessionDb = agentDb({ countError: true });
    expect((await (await agentHandler().GET(agentGet())).json()).tokens[0]).toMatchObject({ id: tokenId, scopes: ['knowledge:read'], calls_7d: null });
    sessionDb = db();
    const clipper = await (await agentHandler().GET(req('GET'))).json();
    expect(Object.keys(clipper.tokens[0]).sort()).toEqual(['created_at', 'id', 'kind', 'label', 'last_used_at']);
    expect(sessionDb._query.select.mock.calls[0][0]).toBe('id, kind, name, label, created_at, last_used_at');
  });
  it('POST issues an agent token with scopes and an expiry in days (database clock decides the instant)', async () => {
    const res = await agentHandler().POST(req('POST', { body: { kind: 'agent', label: '  Claude Code ', scopes: ['life:write', 'knowledge:read', 'life:write'], expires_in_days: 30 } }));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('issue_api_token', { p_kind: 'agent', p_label: 'Claude Code', p_scopes: ['life:write', 'knowledge:read'], p_expires_in_seconds: 30 * 86400 });
    expect(await res.json()).toEqual({ ok: true, principal: user, app_url: 'https://osbornpa.com', issued: {
      id: tokenId, kind: 'agent', label: 'Claude Code', created_at: '2026-10-23T12:00:00Z', token: plaintext, scopes: ['knowledge:read', 'life:write'], expires_at: '2026-11-22T12:00:00Z' } });
    // the boundaries are accepted
    for (const days of [1, 90]) expect((await agentHandler().POST(req('POST', { body: { kind: 'agent', scopes: ['life:read'], expires_in_days: days } }))).status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith('issue_api_token', { p_kind: 'agent', p_label: null, p_scopes: ['life:read'], p_expires_in_seconds: 90 * 86400 });
  });
  it.each([
    ['no scopes', { scopes: undefined, expires_in_days: 30 }], ['empty scopes', { scopes: [], expires_in_days: 30 }], ['an unknown scope', { scopes: ['admin'], expires_in_days: 30 }],
    ['a string instead of a list', { scopes: 'life:read', expires_in_days: 30 }], ['a non-string scope', { scopes: [5], expires_in_days: 30 }],
    ['no expiry', { scopes: ['life:read'] }], ['0 days', { scopes: ['life:read'], expires_in_days: 0 }], ['91 days', { scopes: ['life:read'], expires_in_days: 91 }],
    ['fractional days', { scopes: ['life:read'], expires_in_days: 1.5 }], ['days as a string', { scopes: ['life:read'], expires_in_days: '30' }], ['negative days', { scopes: ['life:read'], expires_in_days: -1 }],
  ])('POST refuses %s without touching the database', async (_, fields) => {
    const res = await agentHandler().POST(req('POST', { body: { kind: 'agent', ...fields } }));
    expect(res.status).toBe(400); expect(await res.json()).toEqual({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('scopes and expiry are refused for the other kinds (never silently ignored)', async () => {
    for (const body of [{ scopes: ['life:read'] }, { expires_in_days: 30 }, { kind: 'ima_connector', scopes: ['life:read'] }]) {
      const res = await agentHandler().POST(req('POST', { body }));
      expect(res.status).toBe(400);
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it('TOKEN_LIMIT is a 409 for agent tokens too, and the gate is unchanged (same-origin, expected principal, session only)', async () => {
    rpc = vi.fn(async () => ({ data: { ok: false, code: 'TOKEN_LIMIT' }, error: null })); sessionDb = agentDb();
    const body = { kind: 'agent', scopes: ['life:read'], expires_in_days: 7 };
    expect((await agentHandler().POST(req('POST', { body }))).status).toBe(409);
    expect((await agentHandler().POST(req('POST', { body, origin: 'https://evil.invalid' }))).status).toBe(403);
    expect((await agentHandler().POST(req('POST', { body, principal: other }))).status).toBe(409);
    identity = { userId: user, source: 'api_token' };
    expect((await agentHandler().POST(req('POST', { body }))).status).toBe(401);
    expect((await agentHandler().GET(agentGet())).status).toBe(401);
  });
  it('DELETE revokes an agent token through the same RPC', async () => {
    const res = await agentHandler().DELETE(req('DELETE', { body: { id: tokenId } }));
    expect(res.status).toBe(200); expect(rpc).toHaveBeenCalledWith('revoke_api_token', { p_id: tokenId });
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
