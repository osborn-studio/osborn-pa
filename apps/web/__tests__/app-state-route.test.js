// Exercise the real authorization resolver with a mocked getUser boundary.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { GET, PUT, OPTIONS } from '../app/api/app-state/route.js';
import * as resolver from '../app/api/lib/auth/resolve-user.js';

const mocks = vi.hoisted(() => ({ server: vi.fn(), getUser: vi.fn(), db: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: mocks.server }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: mocks.db }));

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');
const OWNER = 'owner-1';
const MEMBER = 'member-2';
const KEYS = ['project-priority-v2', 'milestones'];
const SECRET_ERROR = 'native error: private database/auth detail';
const handlers = [['GET', GET], ['PUT', PUT]];
const PUBLIC_TOKEN_ENVS = ['INBOX_TOKEN', 'NEXT_PUBLIC_INBOX_TOKEN'];
const INVALID_BODIES = ['"nonempty"', '""', '1', '0', '-1', 'true', 'false', 'null', '[]', '[{"value":1}]', '{}'];
let rows, dbError, dbThrow, upserts;

function request(method, { token, cron, key = KEYS[0], rawBody = '{"value":[{"id":"new"}]}' } = {}) {
  return new Request(`http://localhost/api/app-state?key=${key}${cron === 'query' ? '&secret=cron-tok' : ''}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cron === 'header' ? { 'x-cron-secret': 'cron-tok' } : {}),
    },
    ...(method === 'PUT' ? { body: rawBody } : {}),
  });
}

function expectSensitiveHeaders(res) {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('access-control-allow-credentials')).toBeNull();
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubEnv('OWNER_USER_ID', OWNER);
  vi.stubEnv('INBOX_TOKEN', 'public-tok');
  vi.stubEnv('NEXT_PUBLIC_INBOX_TOKEN', 'browser-public-tok');
  vi.stubEnv('INTEGRATION_TOKEN', 'private-tok');
  vi.stubEnv('CRON_SECRET', 'cron-tok');
  vi.stubEnv('MULTI_TENANT_READS', 'off');
  mocks.getUser.mockReset().mockResolvedValue({ data: { user: null } });
  mocks.server.mockReset().mockResolvedValue({ auth: { getUser: mocks.getUser } });
  rows = new Map();
  upserts = [];
  dbError = null;
  dbThrow = false;
  for (const user of [OWNER, MEMBER]) {
    for (const key of KEYS) rows.set(`${user}:${key}`, { user_id: user, key, value: [{ id: user }], updated_at: '2026-09-15T00:00:00Z' });
  }
  mocks.db.mockReset().mockImplementation(() => ({
    from(table) {
      expect(table).toBe('app_state');
      const filters = {};
      let write;
      const finish = async () => {
        if (dbThrow) throw new Error(SECRET_ERROR);
        if (dbError) return { data: null, error: dbError };
        if (write) rows.set(`${write.user_id}:${write.key}`, write);
        const row = write || [...rows.values()].find((r) => Object.entries(filters).every(([k, v]) => r[k] === v));
        return { data: row ? { key: row.key, value: row.value, updated_at: row.updated_at } : null, error: null };
      };
      const query = {
        select(columns) { expect(columns).toBe('key, value, updated_at'); return query; },
        eq(k, v) { filters[k] = v; return query; },
        upsert(row, options) { upserts.push({ row, options }); write = row; return query; },
        maybeSingle: finish,
        single: finish,
      };
      return query;
    },
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('/api/app-state private authentication', () => {
  for (const [method, handler] of handlers) {
    it.each([undefined, '', '   ', '\t\n'])(`${method} explicitly disables unset/blank private token %j without owner fallback`, async (token) => {
      vi.stubEnv('INTEGRATION_TOKEN', token);
      const realResolver = vi.spyOn(resolver, 'resolveAuthorizedUser');
      for (const authorization of ['', 'Bearer ', 'Bearer private-tok', 'Bearer public-tok']) {
        const req = request(method);
        req.headers.set('authorization', authorization);
        const res = await handler(req);
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: 'unauthorized' });
        expect(realResolver).toHaveBeenLastCalledWith(req, { integrationToken: null });
      }
      expect(mocks.getUser).toHaveBeenCalledTimes(4);
      expect(mocks.db).not.toHaveBeenCalled();
      mocks.getUser.mockResolvedValue({ data: { user: { id: MEMBER } } });
      expect((await handler(request(method))).status).toBe(200);
    });

    it(`${method} does not trim a nonblank private secret into a matching bearer`, async () => {
      vi.stubEnv('INTEGRATION_TOKEN', ' private-tok ');
      const realResolver = vi.spyOn(resolver, 'resolveAuthorizedUser');
      const req = request(method, { token: 'private-tok' });
      expect((await handler(req)).status).toBe(401);
      expect(realResolver).toHaveBeenCalledWith(req, { integrationToken: ' private-tok ' });
      expect(mocks.db).not.toHaveBeenCalled();
    });

    it(`${method} rejects an empty bearer with a configured private token`, async () => {
      const req = request(method);
      req.headers.set('authorization', 'Bearer ');
      expect((await handler(req)).status).toBe(401);
      expect(mocks.getUser).toHaveBeenCalledOnce();
      expect(mocks.db).not.toHaveBeenCalled();
    });

    it(`${method} does not claim to diagnose session errors swallowed by the resolver`, async () => {
      mocks.getUser.mockRejectedValue(new Error(SECRET_ERROR));
      expect((await handler(request(method))).status).toBe(401);
      expect(console.error).not.toHaveBeenCalled();
    });

    it.each(['auth', 'database-returned', 'database-thrown'])(`${method} logs only static stage/code for %s and survives logger failure`, async (failure) => {
      const native = new Error(SECRET_ERROR, { cause: { token: 'private-tok', value: 'secret content' } });
      native.code = 'native-sensitive-code';
      if (failure === 'auth') vi.spyOn(resolver, 'resolveAuthorizedUser').mockRejectedValue(native);
      else if (failure === 'database-returned') dbError = native;
      else mocks.db.mockImplementation(() => { throw native; });
      for (const loggerThrows of [false, true]) {
        console.error.mockClear().mockImplementation(() => { if (loggerThrows) throw native; });
        const res = await handler(request(method, { token: 'private-tok' }));
        expect(res.status).toBe(failure === 'auth' ? 401 : 500);
        expect(await res.json()).toEqual({ error: failure === 'auth' ? 'unauthorized' : 'internal_error' });
        expectSensitiveHeaders(res);
        expect(console.error.mock.calls).toEqual([['app-state', {
          stage: failure === 'auth' ? 'auth' : method.toLowerCase(),
          code: failure === 'auth' ? 'auth_resolver_rejected' : 'database_error',
        }]]);
      }
    });

    for (const publicEnv of PUBLIC_TOKEN_ENVS) {
      it(`${method} rejects integration bearer colliding with ${publicEnv} before DB or body access`, async () => {
        vi.stubEnv('INTEGRATION_TOKEN', process.env[publicEnv]);
        for (const rawBody of ['{"value":[]}', 'true']) {
          const req = request(method, { token: process.env[publicEnv], rawBody });
          const parse = vi.spyOn(req, 'json');
          const res = await handler(req);
          expect(res.status).toBe(401);
          expect(await res.json()).toEqual({ error: 'unauthorized' });
          expectSensitiveHeaders(res);
          expect(parse).not.toHaveBeenCalled();
          expect(mocks.db).not.toHaveBeenCalled();
        }
        expect(mocks.getUser).toHaveBeenCalledTimes(2);
      });

      it.each([OWNER, MEMBER])(`${method} preserves %s session scope when integration bearer collides with ${publicEnv}`, async (userId) => {
        vi.stubEnv('INTEGRATION_TOKEN', process.env[publicEnv]);
        mocks.getUser.mockResolvedValue({ data: { user: { id: userId } } });
        for (const token of [undefined, process.env[publicEnv]]) {
          const otherUser = userId === OWNER ? MEMBER : OWNER;
          const untouched = rows.get(`${otherUser}:${KEYS[0]}`);
          const res = await handler(request(method, { token }));
          expect(res.status).toBe(200);
          const dto = await res.json();
          expect(dto).toEqual({ key: KEYS[0], value: [{ id: method === 'PUT' ? 'new' : userId }], updated_at: expect.any(String) });
          expectSensitiveHeaders(res);
          expect(rows.get(`${otherUser}:${KEYS[0]}`)).toEqual(untouched);
          if (method === 'PUT') expect(upserts.at(-1).row).toEqual({ user_id: userId, ...dto });
        }
        expect(mocks.getUser).toHaveBeenCalledTimes(2);
      });
    }

    it.each([
      ['anonymous', {}],
      ['public inbox token only', { token: 'public-tok' }],
      ['cron header only', { cron: 'header' }],
      ['cron query only', { cron: 'query' }],
      ['wrong bearer', { token: 'wrong' }],
      ['stale session', {}, 'stale'],
      ['auth service throws', {}, 'throw'],
      ['server auth initialization throws', {}, 'server-throw'],
      ['private token without owner', { token: 'private-tok' }, 'missing-owner'],
      ['private token with blank owner', { token: 'private-tok' }, 'blank-owner'],
    ])(`${method} rejects %s before key validation, body parsing or DB access`, async (_, opts, failure) => {
      if (failure === 'stale') mocks.getUser.mockResolvedValue({ data: { user: null }, error: new Error(SECRET_ERROR) });
      if (failure === 'throw') mocks.getUser.mockRejectedValue(new Error(SECRET_ERROR));
      if (failure === 'server-throw') mocks.server.mockRejectedValue(new Error(SECRET_ERROR));
      if (failure === 'missing-owner') vi.stubEnv('OWNER_USER_ID', undefined);
      if (failure === 'blank-owner') vi.stubEnv('OWNER_USER_ID', '   ');
      for (const key of [KEYS[0], 'unknown']) {
        const req = request(method, { ...opts, key, rawBody: '{broken' });
        const parse = vi.spyOn(req, 'json');
        const res = await handler(req);
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: 'unauthorized' });
        expectSensitiveHeaders(res);
        expect(parse).not.toHaveBeenCalled();
        expect(mocks.db).not.toHaveBeenCalled();
      }
      expect(mocks.server).toHaveBeenCalled();
    });

    it(`${method} catches an unexpected resolver failure without leaking its message`, async () => {
      vi.spyOn(resolver, 'resolveAuthorizedUser').mockRejectedValueOnce(new Error(SECRET_ERROR));
      const res = await handler(request(method, { token: 'private-tok' }));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized' });
      expectSensitiveHeaders(res);
      expect(mocks.db).not.toHaveBeenCalled();
    });

    it.each([
      ['owner session', OWNER, undefined, OWNER],
      ['member session', MEMBER, undefined, MEMBER],
      ['member session with public token', MEMBER, 'public-tok', MEMBER],
      ['member session wins over private bearer', MEMBER, 'private-tok', MEMBER],
      ['private integration caller', null, 'private-tok', OWNER],
    ])(`${method} scopes %s with MULTI_TENANT_READS off`, async (_, sessionUser, token, expectedUser) => {
      mocks.getUser.mockResolvedValue({ data: { user: sessionUser ? { id: sessionUser } : null } });
      for (const key of KEYS) {
        const untouchedUser = expectedUser === OWNER ? MEMBER : OWNER;
        const untouched = rows.get(`${untouchedUser}:${key}`);
        const res = await handler(request(method, { key, token }));
        expect(res.status).toBe(200);
        const dto = await res.json();
        expect(dto).toEqual({ key, value: [{ id: method === 'PUT' ? 'new' : expectedUser }], updated_at: expect.any(String) });
        expectSensitiveHeaders(res);
        expect(rows.get(`${untouchedUser}:${key}`)).toEqual(untouched);
        if (method === 'PUT') {
          expect(rows.get(`${expectedUser}:${key}`).value).toEqual([{ id: 'new' }]);
          expect(upserts.at(-1)).toEqual({ row: { user_id: expectedUser, ...dto }, options: { onConflict: 'user_id,key' } });
        }
      }
      expect(mocks.getUser).toHaveBeenCalledTimes(2);
    });

    it.each(['off', 'on', undefined])(`${method} verifies sessions when flag is %s and owner is unset`, async (flag) => {
      vi.stubEnv('MULTI_TENANT_READS', flag);
      vi.stubEnv('OWNER_USER_ID', undefined);
      mocks.getUser.mockResolvedValue({ data: { user: { id: MEMBER } } });
      const res = await handler(request(method));
      expect(res.status).toBe(200);
      expectSensitiveHeaders(res);
      expect(mocks.getUser).toHaveBeenCalledTimes(1);
    });

    it(`${method} retains private integration fallback when session lookup is unavailable`, async () => {
      mocks.getUser.mockRejectedValue(new Error(SECRET_ERROR));
      const res = await handler(request(method, { token: 'private-tok' }));
      expect(res.status).toBe(200);
      expectSensitiveHeaders(res);
    });

    it.each(['returned', 'thrown'])(`${method} sanitizes %s database errors`, async (kind) => {
      if (kind === 'returned') dbError = { message: SECRET_ERROR };
      else dbThrow = true;
      const res = await handler(request(method, { token: 'private-tok' }));
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal_error' });
      expectSensitiveHeaders(res);
    });

    it.each(['', 'unknown'])(`${method} rejects invalid key %s after authenticating`, async (key) => {
      const res = await handler(request(method, { token: 'private-tok', key }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_key' });
      expectSensitiveHeaders(res);
      expect(mocks.getUser).toHaveBeenCalled();
      expect(mocks.db).not.toHaveBeenCalled();
    });
  }

  it('GET preserves the absent-row DTO and does not read another user’s row', async () => {
    rows.delete(`${MEMBER}:${KEYS[0]}`);
    mocks.getUser.mockResolvedValue({ data: { user: { id: MEMBER } } });
    const res = await GET(request('GET'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ key: KEYS[0], value: null, updated_at: null });
    expectSensitiveHeaders(res);
  });

  it.each([
    ['{broken', { error: 'invalid_json' }],
    ...INVALID_BODIES.map((body) => [body, { error: 'validation_error', message: 'value is required' }]),
  ])('PUT retains body validation for authenticated callers: %s', async (rawBody, expected) => {
    const res = await PUT(request('PUT', { token: 'private-tok', rawBody }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(expected);
    expectSensitiveHeaders(res);
    expect(mocks.db).not.toHaveBeenCalled();
  });

  it.each(INVALID_BODIES)('PUT rejects unauthorized body %s before parsing', async (rawBody) => {
    const req = request('PUT', { rawBody });
    const parse = vi.spyOn(req, 'json');
    const res = await PUT(req);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    expectSensitiveHeaders(res);
    expect(parse).not.toHaveBeenCalled();
    expect(mocks.db).not.toHaveBeenCalled();
  });

  it.each([null, [], { nested: [1, null] }])('PUT still accepts value %j', async (value) => {
    const res = await PUT(request('PUT', { token: 'private-tok', rawBody: JSON.stringify({ value }) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ key: KEYS[0], value, updated_at: expect.any(String) });
    expect(upserts.at(-1).row.value).toEqual(value);
    expectSensitiveHeaders(res);
  });

  it('OPTIONS preserves non-credentialed CORS and sensitive-response headers', async () => {
    const res = await OPTIONS();
    expect(res.status).toBe(204);
    expectSensitiveHeaders(res);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-methods')).toBe('GET, PUT, OPTIONS');
    expect(res.headers.get('access-control-allow-headers')).toBe('Content-Type, Authorization');
    expect(mocks.db).not.toHaveBeenCalled();
  });
});

describe('migration 0012 creates app_state', () => {
  const SQL = read('scripts/migrations/0012-app-state.sql');
  it('creates the table with (user_id, key) PK + jsonb value', () => {
    expect(SQL).toMatch(/create table if not exists app_state/);
    expect(SQL).toMatch(/primary key \(user_id, key\)/);
    expect(SQL).toMatch(/value\s+jsonb/);
  });
});

describe('components migrated to cloud-backed sync', () => {
  it('ProjectPriorityMatrix uses loadSyncedList/saveSyncedList for items', () => {
    const SRC = read('components/ProjectPriorityMatrix.jsx');
    expect(SRC).toMatch(/import \{ loadSyncedList, saveSyncedList \} from "\.\.\/lib\/app-state-sync"/);
    expect(SRC).toMatch(/loadSyncedList\(PROJECT_PRIORITY_CLOUD_KEY, PROJECT_PRIORITY_STORAGE_KEY\)/);
    expect(SRC).toMatch(/saveSyncedList\(PROJECT_PRIORITY_CLOUD_KEY, PROJECT_PRIORITY_STORAGE_KEY, items\)/);
    // Retains the existing flag check; this does not prove no post-load PUT.
    expect(SRC).toMatch(/if \(!hydratedRef\.current\) return/);
  });

  it('MilestoneView uses cloud-backed load/save', () => {
    const SRC = read('components/MilestoneView.jsx');
    expect(SRC).toMatch(/import \{ loadSyncedList, saveSyncedList \} from "\.\.\/lib\/app-state-sync"/);
    expect(SRC).toMatch(/loadSyncedList\(MILESTONES_CLOUD_KEY, STORAGE_KEY\)/);
    expect(SRC).toMatch(/saveSyncedList\(MILESTONES_CLOUD_KEY, STORAGE_KEY, list\)/);
  });
});

describe('private resolver and app-state allowlist contracts', () => {
  it('explicit null disables the environment private token while undefined uses its default', async () => {
    const req = request('GET', { token: 'private-tok' });
    expect(await resolver.resolveAuthorizedUser(req, { integrationToken: null })).toEqual({ userId: null, source: null });
    expect(await resolver.resolveAuthorizedUser(req, { integrationToken: undefined })).toEqual({ userId: OWNER, source: 'integration_token' });
  });

  it('has exactly the two approved app-state keys', () => {
    const declaration = read('app/api/app-state/route.js').match(/const ALLOWED_KEYS = new Set\((\[[^;]+\])\);/);
    expect(declaration).not.toBeNull();
    expect(JSON.parse(declaration[1])).toEqual(KEYS);
  });
});
