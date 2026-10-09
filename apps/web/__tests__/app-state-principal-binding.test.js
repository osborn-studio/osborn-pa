// Keep the real session-first resolver; only auth and database I/O are faked.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { GET, PUT, OPTIONS } from '../app/api/app-state/route.js';

const mocks = vi.hoisted(() => ({ server: vi.fn(), user: vi.fn(), db: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: mocks.server }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: mocks.db }));
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const KEY = 'project-priority-v2';
let row, writes, filters, failure;

function request(method, expected = A, { token, body = { value: [{ id: 'edit' }], principal: B, user_id: B }, key = KEY } = {}) {
  const headers = new Headers(token ? { authorization: `Bearer ${token}` } : {});
  // A raw header boundary fake is necessary for whitespace: Web Headers trims
  // HTTP outer whitespace itself. The application must never normalize input.
  const get = headers.get.bind(headers);
  headers.get = (name) => name.toLowerCase() === 'x-pa-expected-principal' ? expected : get(name);
  return { url: `http://localhost/api/app-state?key=${key}`, headers, json: vi.fn(async () => body), method };
}
async function expectError(res, status, error) {
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error });
  expect(res.headers.get('x-pa-principal')).toBeNull();
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  expect(JSON.stringify([...res.headers])).not.toContain(A);
  expect(JSON.stringify([...res.headers])).not.toContain(B);
}

beforeEach(() => {
  vi.stubEnv('OWNER_USER_ID', A);
  vi.stubEnv('INTEGRATION_TOKEN', 'test-private');
  vi.stubEnv('INBOX_TOKEN', 'test-public');
  vi.stubEnv('NEXT_PUBLIC_INBOX_TOKEN', 'test-public-browser');
  vi.stubEnv('CRON_SECRET', 'test-cron');
  vi.stubEnv('MULTI_TENANT_READS', 'off');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.user.mockReset().mockResolvedValue({ data: { user: { id: A } } });
  mocks.server.mockReset().mockResolvedValue({ auth: { getUser: mocks.user } });
  row = { key: KEY, value: [{ id: 'private', principal: B }], updated_at: 'saved' };
  writes = []; filters = {}; failure = null;
  mocks.db.mockReset().mockImplementation(() => {
    const query = {
      from: () => query,
      select: () => query,
      eq: (k, v) => { filters[k] = v; return query; },
      upsert: (value) => { writes.push(value); return query; },
      maybeSingle: async () => ({ data: row, error: failure }),
      single: async () => ({ data: row, error: failure }),
    };
    return query;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

for (const [method, handler] of [['GET', GET], ['PUT', PUT]]) {
  describe(`${method} principal precondition`, () => {
    it('rejects expected A / authenticated B before body or DB', async () => {
      mocks.user.mockResolvedValue({ data: { user: { id: B } } });
      const req = request(method);
      await expectError(await handler(req), 409, 'principal_changed');
      expect(req.json).not.toHaveBeenCalled();
      expect(mocks.db).not.toHaveBeenCalled();
      expect(console.error).not.toHaveBeenCalled();
    });
    it.each([A, '', 'malformed'])('authenticates anonymous expected %j first', async (expected) => {
      mocks.user.mockResolvedValue({ data: { user: null } });
      const req = request(method, expected);
      await expectError(await handler(req), 401, 'unauthorized');
      expect(req.json).not.toHaveBeenCalled();
      expect(mocks.db).not.toHaveBeenCalled();
    });
    it.each(['', A.toUpperCase(), ` ${A}`, `${A} `, `${A}\n`, 'not-a-uuid', A.replaceAll('-', ''), `${A},${A}`])('rejects malformed principal %j without normalization', async (expected) => {
      const req = request(method, expected);
      await expectError(await handler(req), 400, 'invalid_principal');
      expect(mocks.user).toHaveBeenCalledOnce();
      expect(req.json).not.toHaveBeenCalled();
      expect(mocks.db).not.toHaveBeenCalled();
    });
    it.each([A, null])('keeps DTO and trustworthy success header with expected %j', async (expected) => {
      const res = await handler(request(method, expected));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(row);
      expect(res.headers.get('x-pa-principal')).toBe(A);
      expect(res.headers.get('access-control-expose-headers')).toContain('X-PA-Principal');
      if (method === 'GET') expect(filters.user_id).toBe(A);
      else expect(writes[0].user_id).toBe(A);
    });
    it('retains private bearer auth; another user\'s session next to the owner\'s bearer is a conflict (P0-b1, I9)', async () => {
      mocks.user.mockResolvedValue({ data: { user: null } });
      expect((await handler(request(method, A, { token: 'test-private' }))).headers.get('x-pa-principal')).toBe(A);
      mocks.user.mockResolvedValue({ data: { user: { id: B } } });
      mocks.db.mockClear();
      const req = request(method, A, { token: 'test-private' });
      await expectError(await handler(req), 401, 'unauthorized');
      expect(mocks.db).not.toHaveBeenCalled();
      expect(req.json).not.toHaveBeenCalled();
      await expectError(await handler(request(method, A)), 409, 'principal_changed');
      expect((await handler(request(method, B))).headers.get('x-pa-principal')).toBe(B);
    });
    it('does not let the expected principal authenticate a public bearer', async () => {
      mocks.user.mockResolvedValue({ data: { user: null } });
      await expectError(await handler(request(method, A, { token: 'test-public' })), 401, 'unauthorized');
      expect(mocks.db).not.toHaveBeenCalled();
    });
    it('does not expose principal or native diagnostics on database failure', async () => {
      failure = new Error(`native secret ${A} ${B}`);
      await expectError(await handler(request(method)), 500, 'internal_error');
      expect(console.error.mock.calls).toEqual([['app-state', { stage: method.toLowerCase(), code: 'database_error' }]]);
    });
    it('omits principal from key errors after a matching precondition', async () => {
      await expectError(await handler(request(method, A, { key: 'unknown' })), 400, 'invalid_key');
    });
  });
}
it('marks a successful null-row GET with the authenticated principal', async () => {
  row = null;
  const res = await GET(request('GET'));
  expect(await res.json()).toEqual({ key: KEY, value: null, updated_at: null });
  expect(res.headers.get('x-pa-principal')).toBe(A);
});
it('omits principal on JSON and body-validation errors', async () => {
  const req = request('PUT');
  req.json.mockRejectedValue(new Error(`secret ${A}`));
  await expectError(await PUT(req), 400, 'invalid_json');
  const res = await PUT(request('PUT', A, { body: null }));
  expect(res.status).toBe(400);
  expect(res.headers.get('x-pa-principal')).toBeNull();
  expect(await res.json()).toEqual({ error: 'validation_error', message: 'value is required' });
});
it.each(['x-pa-expected-principal', 'Authorization, X-PA-Expected-Principal, Content-Type'])('OPTIONS allows binding preflight %s without authentication', async (requested) => {
  const res = await OPTIONS(new Request('http://localhost/api/app-state', {
    method: 'OPTIONS', headers: { 'Access-Control-Request-Headers': requested },
  }));
  expect(res.status).toBe(204);
  expect(res.headers.get('access-control-allow-headers')).toContain('X-PA-Expected-Principal');
  expect(res.headers.get('access-control-allow-origin')).toBe('*');
  expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  expect(res.headers.get('x-pa-principal')).toBeNull();
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(mocks.server).not.toHaveBeenCalled();
  expect(mocks.db).not.toHaveBeenCalled();
});
