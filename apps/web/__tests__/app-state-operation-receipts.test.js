// Real auth resolver; only session and database I/O are mocked.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { GET, PUT, OPTIONS } from '../app/api/app-state/route.js';
const mocks = vi.hoisted(() => ({ server: vi.fn(), user: vi.fn(), db: vi.fn(), rpc: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: mocks.server }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: mocks.db }));
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', NEXT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const OP = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
let row, result, calls;
function request({ protocol = 'cas-v2', principal = A, operation = OP, headers = { 'if-match': `"${REV}"` }, key = 'milestones', body = { value: [] } } = {}) {
  const values = new Map(Object.entries({ 'x-pa-state-protocol': protocol, 'x-pa-expected-principal': principal, 'x-pa-operation-id': operation, ...headers }));
  return { url: `http://localhost/api/app-state?key=${key}`, headers: { get: name => values.get(name.toLowerCase()) ?? null }, json: vi.fn(async () => body) };
}
async function error(res, status, dto) {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual(typeof dto === 'string' ? { error: dto } : dto);
  for (const name of ['etag', 'x-pa-principal', 'x-pa-state-protocol', 'x-pa-operation-id', 'access-control-allow-credentials']) expect(res.headers.get(name)).toBeNull();
  expect(res.headers.get('cache-control')).toBe('no-store');
}
async function early(handler, req, status, dto) {
  await error(await handler(req), status, dto);
  expect(req.json).not.toHaveBeenCalled();
  expect(mocks.db).not.toHaveBeenCalled();
}
function success(res, revision = NEXT, principal = A) {
  expect(res.status).toBe(200);
  expect(res.headers.get('etag')).toBe(revision ? `"${revision}"` : null);
  expect(res.headers.get('x-pa-principal')).toBe(principal);
  expect(res.headers.get('x-pa-state-protocol')).toBe('cas-v2');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('access-control-allow-credentials')).toBeNull();
}
beforeEach(() => {
  for (const [name, value] of Object.entries({ APP_STATE_CAS_PROTOCOL: 'on', APP_STATE_OPERATION_RECEIPTS: 'on', OWNER_USER_ID: A, INTEGRATION_TOKEN: 'private', INBOX_TOKEN: 'public', NEXT_PUBLIC_INBOX_TOKEN: 'browser', CRON_SECRET: 'cron', MULTI_TENANT_READS: 'off' })) vi.stubEnv(name, value);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.user.mockReset().mockResolvedValue({ data: { user: { id: A } } });
  mocks.server.mockReset().mockResolvedValue({ auth: { getUser: mocks.user } });
  row = { key: 'milestones', value: [], updated_at: '2026-09-17T00:00:00Z', state_revision: NEXT };
  result = { outcome: 'applied', replayed: false, state: row };
  mocks.rpc.mockReset().mockImplementation(async () => ({ data: result, error: null }));
  calls = [];
  mocks.db.mockReset().mockImplementation(() => {
    const query = { rpc: mocks.rpc, maybeSingle: async () => { calls.push(['maybeSingle']); return { data: row, error: null }; } };
    for (const name of ['from', 'select', 'eq']) query[name] = (...args) => { calls.push([name, ...args]); return query; };
    return query;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
for (const [method, handler] of [['GET', GET], ['PUT', PUT]]) describe(`${method} admission`, () => {
  for (const flag of ['APP_STATE_CAS_PROTOCOL', 'APP_STATE_OPERATION_RECEIPTS']) it.each([undefined, '', 'off', 'true', 'ON', ' on', 'on '])(`${flag} exact on required: %j`, async value => {
    vi.stubEnv(flag, value);
    await early(handler, request({ principal: null }), 503, 'protocol_unavailable');
  });
  it.each(['', 'CAS-V2', 'cas-v3', 'cas-v2, cas-v2', ' cas-v2', 'cas-v2\n'])('unknown protocol %j', async protocol => {
    await early(handler, request({ protocol }), 400, 'invalid_protocol');
  });
  it.each([null, 'cas-v1'])('never drops operation identity with protocol %j', async protocol => {
    await early(handler, request({ protocol }), 400, 'operation_protocol_required');
  });
  it('blank operation identity is not ignored outside cas-v2', async () => {
    await early(handler, request({ protocol: null, operation: '', headers: {} }), 400, 'operation_protocol_required');
  });
  it('condition without protocol remains rejected', async () => {
    await early(handler, request({ protocol: null, operation: null }), 400, 'protocol_required');
  });
  it('public integration configuration cannot authenticate', async () => {
    mocks.user.mockResolvedValue({ data: { user: null } });
    vi.stubEnv('INTEGRATION_TOKEN', 'public');
    await early(handler, request({ headers: { authorization: 'Bearer public' } }), 401, 'unauthorized');
  });
  it('requires principal', async () => { await early(handler, request({ principal: null }), 400, 'principal_required'); });
  it.each([['invalid', 400, 'invalid_principal'], [B, 409, 'principal_changed']])('principal checks first: %j', async (principal, status, dto) => {
    vi.stubEnv('APP_STATE_OPERATION_RECEIPTS', 'off');
    await early(handler, request({ protocol: 'unknown', principal }), status, dto);
  });
  it.each(['public', 'browser', 'cron', 'wrong', ''])('rejects unauthenticated %j before other validation', async token => {
    mocks.user.mockResolvedValue({ data: { user: null } });
    await early(handler, request({ protocol: 'unknown', principal: 'bad', headers: { authorization: `Bearer ${token}`, 'x-cron-secret': 'cron' } }), 401, 'unauthorized');
  });
  it('private bearer works; another user\'s session next to the owner\'s bearer is a conflict (P0-b1, I9)', async () => {
    mocks.user.mockResolvedValue({ data: { user: null } });
    expect((await handler(request({ headers: { authorization: 'Bearer private', 'if-match': `"${REV}"` } }))).status).toBe(200);
    mocks.user.mockResolvedValue({ data: { user: { id: B } } }); mocks.db.mockClear();
    await early(handler, request({ headers: { authorization: 'Bearer private' } }), 401, 'unauthorized');
    mocks.db.mockClear();
    await early(handler, request({}), 409, 'principal_changed');
  });
  it('rejects invalid key before DB', async () => { await early(handler, request({ key: 'other' }), 400, 'invalid_key'); });
});
describe('operation writes', () => {
  it('requires operation ID', async () => { await early(PUT, request({ operation: null }), 400, 'operation_id_required'); });
  it.each(['', 'bad', OP.toUpperCase(), `${OP}, ${OP}`, ` ${OP}`, `${OP}\n`, `"${OP}"`])('rejects malformed ID %j', async operation => {
    await early(PUT, request({ operation }), 400, 'invalid_operation_id');
  });
  it('rejects combined real request operation headers', async () => {
    const req = new Request('http://localhost/api/app-state?key=milestones', { method: 'PUT', headers: [['X-PA-State-Protocol', 'cas-v2'], ['X-PA-Expected-Principal', A], ['X-PA-Operation-ID', OP], ['X-PA-Operation-ID', OP]], body: '{}' });
    vi.spyOn(req, 'json'); await early(PUT, req, 400, 'invalid_operation_id');
  });
  it('requires condition', async () => { await early(PUT, request({ headers: {} }), 428, 'precondition_required'); });
  it.each([
    { 'if-match': '' }, { 'if-none-match': '' }, { 'if-match': `"${REV}"`, 'if-none-match': '*' },
    ...['*', REV, `W/"${REV}"`, `"${REV.toUpperCase()}"`, `"${REV}", "${NEXT}"`, ` "${REV}"`, `"${REV}"\n`].map(v => ({ 'if-match': v })),
    ...['"*"', '*, *', ' *', '*\n'].map(v => ({ 'if-none-match': v })),
  ])('strict precondition %j', async headers => { await early(PUT, request({ headers }), 400, 'invalid_precondition'); });
  it.each([null, [], true, 'value', 0, {}, Object.create({ value: [] })])('body validation %j', async body => {
    await error(await PUT(request({ body })), 400, { error: 'validation_error', message: 'value is required' });
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it('invalid JSON', async () => {
    const req = request(); req.json.mockRejectedValue(new Error('native-private'));
    await error(await PUT(req), 400, 'invalid_json'); expect(mocks.db).not.toHaveBeenCalled();
  });
  for (const key of ['milestones', 'project-priority-v2']) it.each([false, true])(`single scoped RPC for ${key}, create=%j`, async create => {
    mocks.user.mockResolvedValue({ data: { user: { id: B } } }); row.key = key;
    const res = await PUT(request({ key, principal: B, headers: create ? { 'if-none-match': '*' } : { 'if-match': `"${REV}"` }, body: { value: [], user_id: A, key: 'forged', state_revision: REV, operation_id: A, id: A, version: REV } }));
    success(res, NEXT, B);
    expect(await res.json()).toEqual({ ...row, operation_id: OP, replayed: false });
    expect(mocks.rpc.mock.calls).toEqual([['app_state_apply_operation', { p_user_id: B, p_key: key, p_operation_id: OP, p_expected_revision: create ? null : REV, p_create_only: create, p_value: [] }]]);
    expect(calls).toEqual([]);
    expect(res.headers.get('x-pa-operation-id')).toBe(OP);
    expect(res.headers.get('access-control-expose-headers')).toBe('X-PA-Principal, ETag, X-PA-State-Protocol, X-PA-Operation-ID');
  });
  it.each([0, false, 'text', {}, [], null])('passes existing value semantics %j to SQL', async value => {
    if (value === null) mocks.rpc.mockResolvedValue({ data: null, error: { message: 'native-private' } });
    const res = await PUT(request({ body: { value } }));
    expect(res.status).toBe(value === null ? 500 : 200);
    expect(mocks.rpc.mock.calls[0][1].p_value).toEqual(value);
  });
  it('returns historical result, not a new read, on replay', async () => {
    result.replayed = true;
    const res = await PUT(request()); success(res);
    expect(await res.json()).toEqual({ ...row, operation_id: OP, replayed: true }); expect(calls).toEqual([]);
  });
  it('reconciles a lost RPC response and a later GET still reads newer state', async () => {
    const historical = { ...row };
    mocks.rpc.mockRejectedValueOnce(new Error('response lost after commit'));
    await error(await PUT(request()), 500, 'internal_error');
    row = { ...row, value: { newer: true }, state_revision: B };
    result = { outcome: 'applied', replayed: true, state: historical };
    const replay = await PUT(request()); success(replay);
    expect(await replay.json()).toEqual({ ...historical, operation_id: OP, replayed: true });
    expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
    const current = await GET(request({ operation: null })); success(current, B);
    expect(await current.json()).toEqual(row);
  });
  it('projects only state fields, ignoring private RPC envelope/row extras', async () => {
    result.extra = 'native-private'; row.user_id = A; row.id = OP;
    const res = await PUT(request()); success(res);
    const dto = await res.json();
    expect(Object.keys(dto).sort()).toEqual(['key', 'operation_id', 'replayed', 'state_revision', 'updated_at', 'value']);
    expect(JSON.stringify(dto)).not.toContain('native-private');
  });
  it.each([false, true])('permanent state conflict replay=%j', async replayed => {
    result = { outcome: 'state_conflict', replayed, state: null };
    await error(await PUT(request()), 412, { error: 'state_conflict', operation_id: OP, replayed });
  });
  it('operation changed is private', async () => {
    result = { outcome: 'operation_conflict', replayed: false, state: null };
    await error(await PUT(request()), 409, 'operation_changed');
  });
  it.each([null, [], {}, { outcome: 'oops', replayed: false, state: null }, { outcome: 'applied', replayed: 'true', state: null }, { outcome: 'applied', replayed: false, state: null }, { outcome: 'state_conflict', replayed: false, state: {} }, { outcome: 'operation_conflict', replayed: true, state: null }])('rejects malformed result %j', async data => {
    result = data; await error(await PUT(request()), 500, 'internal_error');
  });
  it.each([{ key: 'wrong' }, { state_revision: REV }, { state_revision: 'bad' }, { state_revision: NEXT.toUpperCase() }, { state_revision: null }, { updated_at: null }, { updated_at: 'bad' }, { value: undefined }, { value: null }])('rejects invalid stored row %j', async patch => {
    Object.assign(row, patch); await error(await PUT(request()), 500, 'internal_error');
  });
  it.each(['returned', 'thrown', 'logger throws'])('fixed failure for %s', async kind => {
    const native = new Error(`native-private ${A} ${REV}`);
    if (kind === 'thrown') mocks.rpc.mockRejectedValue(native);
    else mocks.rpc.mockResolvedValue({ data: result, error: native });
    if (kind === 'logger throws') console.error.mockImplementation(() => { throw native; });
    await error(await PUT(request()), 500, 'internal_error');
    expect(console.error.mock.calls).toEqual([['app-state', { stage: 'put', code: 'database_error' }]]);
  });
});
describe('reads and CORS', () => {
  it.each(['milestones', 'project-priority-v2'])('reads current %s without operation ID', async key => {
    row.key = key; const res = await GET(request({ key, operation: null, headers: {} })); success(res);
    expect(await res.json()).toEqual(row); expect(mocks.rpc).not.toHaveBeenCalled();
    expect(calls).toEqual([['from', 'app_state'], ['select', 'key, value, updated_at, state_revision'], ['eq', 'user_id', A], ['eq', 'key', key], ['maybeSingle']]);
    expect(res.headers.get('x-pa-operation-id')).toBeNull();
  });
  it('GET with an operation ID still reads current state without receipt lookup', async () => {
    const res = await GET(request()); success(res);
    expect(await res.json()).toEqual(row); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('GET database rejection is fixed and private', async () => {
    mocks.db.mockImplementation(() => { throw new Error('native-private'); });
    await error(await GET(request({ operation: null })), 500, 'internal_error');
    expect(console.error.mock.calls).toEqual([['app-state', { stage: 'get', code: 'database_error' }]]);
  });
  it('read absence', async () => {
    row = null; const res = await GET(request({ operation: null })); success(res, null);
    expect(await res.json()).toEqual({ key: 'milestones', value: null, updated_at: null, state_revision: null });
  });
  it('advertises operation header only on requested preflight', async () => {
    const res = await OPTIONS(new Request('http://localhost/api/app-state', { headers: { 'Access-Control-Request-Headers': 'X-PA-Operation-ID' } }));
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-headers')).toBe('Content-Type, Authorization, X-PA-Expected-Principal, X-PA-State-Protocol, If-Match, If-None-Match, X-PA-Operation-ID');
    expect(res.headers.get('vary')).toBe('Access-Control-Request-Headers');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(mocks.server).not.toHaveBeenCalled(); expect(mocks.db).not.toHaveBeenCalled();
  });
});
