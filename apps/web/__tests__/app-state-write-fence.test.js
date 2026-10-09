// Exercise the real route and principal resolver; mock only session/database I/O.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { GET, PUT, OPTIONS } from '../app/api/app-state/route.js';
const mocks = vi.hoisted(() => ({ server: vi.fn(), user: vi.fn(), db: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: mocks.server }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: mocks.db }));
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
let response, calls, rejection;
function request(protocol = null, patch = {}) {
  const headers = new Headers(patch.headers);
  if (protocol) {
    headers.set('X-PA-State-Protocol', protocol);
    headers.set('X-PA-Expected-Principal', patch.principal || A);
    headers.set('If-Match', `"${REV}"`);
    if (protocol === 'cas-v2') headers.set('X-PA-Operation-ID', OP);
  }
  if (patch.create) { headers.delete('If-Match'); headers.set('If-None-Match', '*'); }
  return { url: `http://localhost/api/app-state?key=${patch.key || 'milestones'}`, headers, json: vi.fn(async () => ({ value: ['private-body'] })) };
}
beforeEach(() => {
  for (const [name, value] of Object.entries({ APP_STATE_CAS_PROTOCOL: 'on', APP_STATE_OPERATION_RECEIPTS: 'on', OWNER_USER_ID: A, INTEGRATION_TOKEN: 'private', INBOX_TOKEN: 'public', NEXT_PUBLIC_INBOX_TOKEN: 'browser', CRON_SECRET: 'cron', MULTI_TENANT_READS: 'off' })) vi.stubEnv(name, value);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.user.mockReset().mockResolvedValue({ data: { user: { id: A } } });
  mocks.server.mockReset().mockResolvedValue({ auth: { getUser: mocks.user } });
  response = { data: null, error: { code: 'PAF01', message: `private ${A}`, details: 'private-body' } };
  rejection = null;
  calls = [];
  mocks.db.mockReset().mockImplementation(() => {
    const query = {};
    for (const name of ['from', 'select', 'eq', 'insert', 'update', 'upsert']) query[name] = (...args) => { calls.push([name, ...args]); return query; };
    for (const name of ['single', 'maybeSingle', 'rpc']) query[name] = async (...args) => {
      calls.push([name, ...args]); if (rejection) throw rejection; return response;
    };
    return query;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
async function expectError(res, status, body) {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual(body);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('access-control-allow-origin')).toBe('*');
  expect(res.headers.get('x-pa-principal')).toBe(body.error === 'upgrade_required' ? A : null);
  for (const name of ['etag', 'x-pa-state-protocol', 'x-pa-operation-id', 'access-control-allow-credentials']) expect(res.headers.get(name)).toBeNull();
}
for (const protocol of [null, 'cas-v1', 'cas-v2']) describe(`fence mapping ${protocol || 'legacy'}`, () => {
  for (const create of protocol ? [false, true] : [false]) it(`maps only PAF01 at actual write, create=${create}`, async () => {
    await expectError(await PUT(request(protocol, { create })), 409, { error: 'upgrade_required', required_protocol: 'cas-v2' });
    expect(console.error).not.toHaveBeenCalled();
    // No policy preflight or extra storage operation.
    expect(calls.filter(([name]) => ['single', 'maybeSingle', 'rpc'].includes(name))).toHaveLength(1);
    expect(calls.filter(([name]) => name === 'from')).toEqual(protocol === 'cas-v2' ? [] : [['from', 'app_state']]);
  });
  it('also handles a rejected DB promise carrying the SQLSTATE', async () => {
    rejection = response.error;
    await expectError(await PUT(request(protocol)), 409, { error: 'upgrade_required', required_protocol: 'cas-v2' });
  });
  it.each(['XX000', '42501', 'PAF02', '0A000', undefined, 'paf01'])('keeps generic database error %s private', async code => {
    response.error.code = code;
    await expectError(await PUT(request(protocol)), 500, { error: 'internal_error' });
    expect(console.error.mock.calls).toEqual([['app-state', { stage: 'put', code: 'database_error' }]]);
  });
  it('does not infer SQLSTATE from error text', async () => {
    response.error = new Error('PAF01 private-body');
    await expectError(await PUT(request(protocol)), 500, { error: 'internal_error' });
  });
  it('validates key before storage', async () => {
    await expectError(await PUT(request(protocol, { key: 'other' })), 400, { error: 'invalid_key' });
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it('refuses another user\'s session next to the owner\'s private bearer (P0-b1, I9) and keeps the principal precondition', async () => {
    mocks.user.mockResolvedValue({ data: { user: { id: B } } });
    const req = request(protocol, { headers: { authorization: 'Bearer private', 'X-PA-Expected-Principal': A } });
    await expectError(await PUT(req), 401, { error: 'unauthorized' });
    await expectError(await PUT(request(protocol, { headers: { 'X-PA-Expected-Principal': A } })), 409, { error: 'principal_changed' });
    expect(mocks.db).not.toHaveBeenCalled();
  });
  it('maps a private bearer write after session absence', async () => {
    mocks.user.mockResolvedValue({ data: { user: null } });
    await expectError(await PUT(request(protocol, { headers: { authorization: 'Bearer private' } })), 409, { error: 'upgrade_required', required_protocol: 'cas-v2' });
  });
  it.each(['public', 'browser', 'cron', 'wrong'])('rejects unauthenticated %s before storage', async token => {
    mocks.user.mockResolvedValue({ data: { user: null } });
    await expectError(await PUT(request(protocol, { headers: { authorization: `Bearer ${token}` } })), 401, { error: 'unauthorized' });
    expect(mocks.db).not.toHaveBeenCalled();
  });
});
it('unchanged legacy upsert succeeds when DB policy is inactive, even with flags off', async () => {
  vi.stubEnv('APP_STATE_CAS_PROTOCOL', 'off'); vi.stubEnv('APP_STATE_OPERATION_RECEIPTS', 'off');
  response = { data: { key: 'milestones', value: ['private-body'], updated_at: '2026-09-18T00:00:00Z' }, error: null };
  const res = await PUT(request());
  expect(res.status).toBe(200); expect(await res.json()).toEqual(response.data);
  expect(res.headers.get('x-pa-principal')).toBe(A); expect(res.headers.get('etag')).toBeNull();
  expect(calls.map(([name]) => name)).toEqual(['from', 'upsert', 'select', 'single']);
  expect(calls[1][1]).toEqual({ user_id: A, key: 'milestones', value: ['private-body'], updated_at: expect.any(String) });
  expect(calls[1][2]).toEqual({ onConflict: 'user_id,key' });
});
it('stale no-match cas-v1 returns non-mutating 412 when no row trigger executes', async () => {
  response = { data: null, error: null };
  await expectError(await PUT(request('cas-v1')), 412, { error: 'state_conflict' });
});
it('GET does not reinterpret database errors as upgrade responses', async () => {
  await expectError(await GET(request()), 500, { error: 'internal_error' });
  expect(console.error.mock.calls).toEqual([['app-state', { stage: 'get', code: 'database_error' }]]);
});
it('OPTIONS remains independent of auth, policy, and flags', async () => {
  const res = await OPTIONS(new Request('http://localhost/api/app-state', { headers: { 'Access-Control-Request-Headers': 'X-PA-Operation-ID' } }));
  expect(res.status).toBe(204);
  expect(res.headers.get('access-control-allow-headers')).toContain('X-PA-Operation-ID');
  expect(mocks.db).not.toHaveBeenCalled(); expect(mocks.server).not.toHaveBeenCalled();
});
