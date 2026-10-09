// Real authorization resolver; fake only session and database I/O boundaries.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { GET, PUT, OPTIONS } from '../app/api/app-state/route.js';

const mocks = vi.hoisted(() => ({ server: vi.fn(), user: vi.fn(), db: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: mocks.server }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: mocks.db }));
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NEXT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const KEY = 'project-priority-v2';
const COLUMNS = 'key, value, updated_at, state_revision';
const MATCH = { 'if-match': `"${REV}"` };
let row, failure, calls;
function request(method, { protocol = 'cas-v1', principal = A, headers = {}, key = KEY, body = { value: [] } } = {}) {
  const values = new Map(Object.entries({ 'x-pa-state-protocol': protocol, 'x-pa-expected-principal': principal, ...headers }));
  // Preserve raw values for strict validation, including whitespace Web Headers trims.
  return { method, url: `http://localhost/api/app-state?key=${key}`, headers: { get: name => values.get(name.toLowerCase()) ?? null }, json: vi.fn(async () => body) };
}
async function expectError(res, status, error) {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error });
  for (const name of ['etag', 'x-pa-principal', 'x-pa-state-protocol', 'access-control-allow-credentials']) expect(res.headers.get(name)).toBeNull();
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  const headers = JSON.stringify([...res.headers]);
  for (const secret of [A, B, REV, NEXT, 'native-private']) expect(headers).not.toContain(secret);
}
async function expectEarly(handler, req, status, error) {
  await expectError(await handler(req), status, error);
  expect(req.json).not.toHaveBeenCalled();
  expect(mocks.db).not.toHaveBeenCalled();
}
function expectSuccessHeaders(res, revision) {
  expect(res.status).toBe(200);
  expect(res.headers.get('x-pa-principal')).toBe(A);
  expect(res.headers.get('x-pa-state-protocol')).toBe('cas-v1');
  expect(res.headers.get('etag')).toBe(revision ? `"${revision}"` : null);
  expect(res.headers.get('access-control-expose-headers').split(',').map(s => s.trim())).toEqual(['X-PA-Principal', 'ETag', 'X-PA-State-Protocol']);
  expect(res.headers.get('access-control-allow-credentials')).toBeNull();
}
beforeEach(() => {
  vi.stubEnv('APP_STATE_CAS_PROTOCOL', 'on');
  vi.stubEnv('OWNER_USER_ID', A);
  vi.stubEnv('INTEGRATION_TOKEN', 'test-private');
  vi.stubEnv('INBOX_TOKEN', 'test-public');
  vi.stubEnv('NEXT_PUBLIC_INBOX_TOKEN', 'test-public-browser');
  vi.stubEnv('CRON_SECRET', 'test-cron');
  vi.stubEnv('MULTI_TENANT_READS', 'off');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.user.mockReset().mockResolvedValue({ data: { user: { id: A } } });
  mocks.server.mockReset().mockResolvedValue({ auth: { getUser: mocks.user } });
  row = { key: KEY, value: [], updated_at: '2026-09-17T00:00:00Z', state_revision: NEXT };
  failure = null; calls = [];
  mocks.db.mockReset().mockImplementation(() => {
    const query = {};
    for (const method of ['from', 'select', 'eq', 'insert', 'update', 'upsert']) query[method] = (...args) => { calls.push([method, ...args]); return query; };
    for (const method of ['single', 'maybeSingle']) query[method] = async () => { calls.push([method]); return { data: row, error: failure }; };
    return query;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

for (const [method, handler] of [['GET', GET], ['PUT', PUT]]) describe(`${method} CAS admission`, () => {
  it.each([undefined, '', 'off', 'ON', 'true', ' on', 'on '])('requires flag exactly on (%j)', async flag => {
    vi.stubEnv('APP_STATE_CAS_PROTOCOL', flag);
    await expectEarly(handler, request(method), 503, 'protocol_unavailable');
  });
  it('disabled CAS rejects before missing principal, invalid key or body', async () => {
    vi.stubEnv('APP_STATE_CAS_PROTOCOL', 'off');
    await expectEarly(handler, request(method, { principal: null, key: 'unknown', body: null }), 503, 'protocol_unavailable');
  });
  it.each(['', ' ', 'CAS-V1', 'cas-v999', 'cas-v1, cas-v1', 'cas-v1,legacy', ' cas-v1', 'cas-v1\n'])('rejects explicit malformed protocol %j, even flag-off', async protocol => {
    vi.stubEnv('APP_STATE_CAS_PROTOCOL', 'off');
    await expectEarly(handler, request(method, { protocol }), 400, 'invalid_protocol');
  });
  it.each(['', 'unknown', 'cas-v1'])('authenticates before any protocol/principal/body validation (%j)', async protocol => {
    mocks.user.mockResolvedValue({ data: { user: null } });
    await expectEarly(handler, request(method, { protocol, principal: 'invalid', body: null }), 401, 'unauthorized');
  });
  it.each([['', 400, 'invalid_principal'], [B, 409, 'principal_changed']])('checks principal %j before protocol/flag', async (principal, status, error) => {
    vi.stubEnv('APP_STATE_CAS_PROTOCOL', 'off');
    await expectEarly(handler, request(method, { principal, protocol: 'unknown' }), status, error);
  });
  it('requires expected principal', async () => {
    await expectEarly(handler, request(method, { principal: null }), 400, 'principal_required');
  });
  it('expected principal never authenticates a public bearer', async () => {
    mocks.user.mockResolvedValue({ data: { user: null } });
    await expectEarly(handler, request(method, { headers: { authorization: 'Bearer test-public' } }), 401, 'unauthorized');
  });
  it('keeps private bearer auth; another user\'s session next to the owner\'s bearer is a conflict', async () => {
    mocks.user.mockResolvedValue({ data: { user: null } });
    expect((await handler(request(method, { headers: { ...MATCH, authorization: 'Bearer test-private' } }))).status).toBe(200);
    // P0-b1 (I9): a session and a bearer naming different users is a PRINCIPAL_CONFLICT refusal; the owner's
    // private bearer always maps to the owner, so session B can no longer "win" over it (resolve-user.test.js).
    mocks.user.mockResolvedValue({ data: { user: { id: B } } });
    mocks.db.mockClear();
    await expectEarly(handler, request(method, { headers: { ...MATCH, authorization: 'Bearer test-private' } }), 401, 'unauthorized');
    mocks.db.mockClear();
    await expectEarly(handler, request(method, { headers: MATCH }), 409, 'principal_changed');
  });
  it.each([{'if-match': ''}, MATCH, {'if-none-match': '*'}, {'if-none-match': 'invalid'}])('never downgrades condition-only requests %j', async headers => {
    await expectEarly(handler, request(method, { protocol: null, principal: null, headers }), 400, 'protocol_required');
  });
  it('retains key allowlist', async () => {
    await expectEarly(handler, request(method, { key: 'unknown', headers: MATCH }), 400, 'invalid_key');
  });
  it.each(['returned', 'thrown'])('fixes DB %s errors and keeps diagnostics private', async kind => {
    const native = new Error(`native-private ${A} ${REV}`);
    if (kind === 'returned') failure = native;
    else mocks.db.mockImplementation(() => { throw native; });
    await expectError(await handler(request(method, { headers: MATCH })), 500, 'internal_error');
    expect(console.error.mock.calls).toEqual([['app-state', { stage: method.toLowerCase(), code: 'database_error' }]]);
  });
  it.each([undefined, null, '', REV.toUpperCase(), `"${REV}"`, `${REV}\n`, 'bad'])('fails closed on existing row revision %j', async state_revision => {
    row.state_revision = state_revision;
    await expectError(await handler(request(method, { headers: MATCH })), 500, 'internal_error');
  });
});

describe('CAS reads and writes', () => {
  it.each(['GET', 'update', 'insert'])('uses the authenticated non-owner for %s', async operation => {
    mocks.user.mockResolvedValue({ data: { user: { id: B } } });
    const method = operation === 'GET' ? 'GET' : 'PUT';
    const headers = operation === 'insert' ? { 'if-none-match': '*' } : MATCH;
    const res = await (method === 'GET' ? GET : PUT)(request(method, { principal: B, headers }));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-pa-principal')).toBe(B);
    if (operation === 'insert') expect(calls[1][1].user_id).toBe(B);
    else expect(calls).toContainEqual(['eq', 'user_id', B]);
    expect(JSON.stringify(calls)).not.toContain(A);
  });
  it('rejects combined duplicate protocol headers at the real Request boundary', async () => {
    const req = new Request(`http://localhost/api/app-state?key=${KEY}`, {
      method: 'PUT', headers: [['X-PA-State-Protocol', 'cas-v1'], ['X-PA-State-Protocol', 'cas-v1'], ['X-PA-Expected-Principal', A]], body: 'invalid',
    });
    vi.spyOn(req, 'json');
    await expectEarly(PUT, req, 400, 'invalid_protocol');
  });
  it.each(['If-Match', 'If-None-Match'])('rejects duplicate %s at the real Request boundary', async name => {
    const value = name === 'If-Match' ? `"${REV}"` : '*';
    const req = new Request(`http://localhost/api/app-state?key=${KEY}`, {
      method: 'PUT', headers: [['X-PA-State-Protocol', 'cas-v1'], ['X-PA-Expected-Principal', A], [name, value], [name, value]], body: 'invalid',
    });
    vi.spyOn(req, 'json');
    await expectEarly(PUT, req, 400, 'invalid_precondition');
  });
  it.each([KEY, 'milestones'])('GET scopes %s and returns revision', async key => {
    row.key = key;
    const res = await GET(request('GET', { key }));
    expectSuccessHeaders(res, NEXT);
    expect(await res.json()).toEqual(row);
    expect(calls).toEqual([['from', 'app_state'], ['select', COLUMNS], ['eq', 'user_id', A], ['eq', 'key', key], ['maybeSingle']]);
  });
  it('GET absence has null revision and no ETag', async () => {
    row = null;
    const res = await GET(request('GET'));
    expectSuccessHeaders(res, null);
    expect(await res.json()).toEqual({ key: KEY, value: null, updated_at: null, state_revision: null });
  });
  it('an existing row with JSON null is not absence', async () => {
    row.value = null;
    const res = await GET(request('GET'));
    expectSuccessHeaders(res, NEXT);
    expect((await res.json()).state_revision).toBe(NEXT);
  });
  it('missing condition is 428 before parsing body', async () => {
    await expectEarly(PUT, request('PUT'), 428, 'precondition_required');
  });
  const malformed = [
    { 'if-match': '' }, { 'if-none-match': '' }, { ...MATCH, 'if-none-match': '*' },
    { ...MATCH, 'if-none-match': '' }, { 'if-match': '', 'if-none-match': '*' },
    ...['*', REV, `W/"${REV}"`, `"${REV.toUpperCase()}"`, `"${REV}", "${NEXT}"`, ` "${REV}"`, `"${REV}"\n`, '"bad"'].map(value => ({ 'if-match': value })),
    ...['"*"', '**', `"${REV}"`, '*, *', ' *', '*\n'].map(value => ({ 'if-none-match': value })),
  ];
  it.each(malformed)('rejects malformed conditions %j before body', async headers => {
    await expectEarly(PUT, request('PUT', { headers, body: null }), 400, 'invalid_precondition');
  });
  it.each([KEY, 'milestones'])('UPDATE %s uses all predicates and no read/upsert; ignores forged envelope', async key => {
    row.key = key;
    const res = await PUT(request('PUT', { key, headers: MATCH, body: { value: { edit: true }, user_id: B, key: 'forged', state_revision: REV } }));
    expectSuccessHeaders(res, NEXT);
    expect(await res.json()).toEqual(row);
    expect(calls).toEqual([
      ['from', 'app_state'], ['update', { value: { edit: true }, updated_at: expect.any(String) }],
      ['eq', 'user_id', A], ['eq', 'key', key], ['eq', 'state_revision', REV], ['select', COLUMNS], ['maybeSingle'],
    ]);
  });
  it.each([KEY, 'milestones'])('INSERT %s is create-only, ignores forged envelope', async key => {
    row.key = key;
    const res = await PUT(request('PUT', { key, headers: { 'if-none-match': '*' }, body: { value: 0, user_id: B, key: 'forged', state_revision: REV } }));
    expectSuccessHeaders(res, NEXT);
    expect(await res.json()).toEqual(row);
    expect(calls).toEqual([['from', 'app_state'], ['insert', { user_id: A, key, value: 0, updated_at: expect.any(String) }], ['select', COLUMNS], ['maybeSingle']]);
  });
  it('zero UPDATE rows is a private conflict', async () => {
    row = null;
    await expectError(await PUT(request('PUT', { headers: MATCH })), 412, 'state_conflict');
    expect(console.error).not.toHaveBeenCalled();
  });
  it('unique INSERT violation is a private conflict', async () => {
    failure = { code: '23505', message: `native-private ${A} ${NEXT}` };
    await expectError(await PUT(request('PUT', { headers: { 'if-none-match': '*' } })), 412, 'state_conflict');
    expect(console.error).not.toHaveBeenCalled();
  });
  it('UPDATE unique violation remains a database error', async () => {
    failure = { code: '23505' };
    await expectError(await PUT(request('PUT', { headers: MATCH })), 500, 'internal_error');
  });
  it('empty INSERT result cannot claim success', async () => {
    row = null;
    await expectError(await PUT(request('PUT', { headers: { 'if-none-match': '*' } })), 500, 'internal_error');
  });
  it('malformed INSERT revision cannot claim success', async () => {
    delete row.state_revision;
    await expectError(await PUT(request('PUT', { headers: { 'if-none-match': '*' } })), 500, 'internal_error');
  });
  it('other INSERT errors stay private even if diagnostic logging throws', async () => {
    failure = { code: '23502', message: `native-private ${A} ${REV}` };
    console.error.mockImplementation(() => { throw new Error('logger failed'); });
    await expectError(await PUT(request('PUT', { headers: { 'if-none-match': '*' } })), 500, 'internal_error');
    expect(console.error.mock.calls).toEqual([['app-state', { stage: 'put', code: 'database_error' }]]);
  });
  it('null value obeys database NOT NULL and does not become absence', async () => {
    failure = { code: '23502', message: 'native-private' };
    await expectError(await PUT(request('PUT', { headers: MATCH, body: { value: null } })), 500, 'internal_error');
    expect(calls[1][1].value).toBeNull();
  });
  it.each([null, [], true, 'string', 0, {}])('preserves value validation for %j', async body => {
    const res = await PUT(request('PUT', { headers: MATCH, body }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'validation_error', message: 'value is required' });
    expect(res.headers.get('x-pa-state-protocol')).toBeNull();
    expect(res.headers.get('x-pa-principal')).toBeNull();
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it('preserves invalid JSON response', async () => {
    const req = request('PUT', { headers: MATCH });
    req.json.mockRejectedValue(new Error('native-private'));
    await expectError(await PUT(req), 400, 'invalid_json');
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it.each(['GET', 'PUT'])('legacy %s with flag off works without revision schema', async method => {
    vi.stubEnv('APP_STATE_CAS_PROTOCOL', 'off');
    delete row.state_revision;
    const res = await (method === 'GET' ? GET : PUT)(request(method, { protocol: null, principal: null }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(row);
    expect(calls).toContainEqual(['select', 'key, value, updated_at']);
    expect(JSON.stringify(calls)).not.toContain('state_revision');
    expect(res.headers.get('x-pa-state-protocol')).toBeNull();
    expect(res.headers.get('etag')).toBeNull();
    if (method === 'PUT') expect(calls[1][0]).toBe('upsert');
  });
});

describe('CAS CORS', () => {
  it.each(['x-pa-state-protocol', 'If-Match', 'If-None-Match', 'authorization, X-PA-State-Protocol, x-pa-expected-principal, if-match'])('advertises CAS for %s', async requested => {
    const res = await OPTIONS(new Request('http://localhost/api/app-state', { method: 'OPTIONS', headers: { 'Access-Control-Request-Headers': requested } }));
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-headers')).toBe('Content-Type, Authorization, X-PA-Expected-Principal, X-PA-State-Protocol, If-Match, If-None-Match');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('vary')).toBe('Access-Control-Request-Headers');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    expect(res.headers.get('x-pa-principal')).toBeNull();
    expect(res.headers.get('x-pa-state-protocol')).toBeNull();
    expect(mocks.server).not.toHaveBeenCalled();
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it.each([['', 'Content-Type, Authorization'], ['content-type,authorization', 'Content-Type, Authorization'], ['x-pa-expected-principal', 'Content-Type, Authorization, X-PA-Expected-Principal']])('keeps legacy preflight %j exactly', async (requested, allowed) => {
    const res = await OPTIONS(new Request('http://localhost/api/app-state', { method: 'OPTIONS', headers: { 'Access-Control-Request-Headers': requested } }));
    expect(Object.fromEntries(res.headers)).toEqual({
      'access-control-allow-headers': allowed, 'access-control-allow-methods': 'GET, PUT, OPTIONS', 'access-control-allow-origin': '*',
      'access-control-expose-headers': 'X-PA-Principal', 'access-control-max-age': '86400',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', vary: 'Access-Control-Request-Headers',
    });
  });
});
