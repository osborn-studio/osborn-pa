import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { createScopedAppStateSession } from '../lib/scoped-app-state-session.js';
import { GET, PUT } from '../app/api/app-state/route.js';

const boundary = vi.hoisted(() => ({ server: vi.fn(), db: vi.fn() }));
vi.mock('../lib/supabase/server.js', () => ({ getServerSupabase: boundary.server }));
vi.mock('../app/api/lib/knowledge/supabase.js', () => ({ getSupabase: boundary.db }));

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const KEY = 'project-priority-v2';
const cache = (principal, key = KEY) => `pa:app-state:v1:${principal}:${key}`;
const flag = (principal, key = KEY) => `${cache(principal, key)}:cloudmerged`;
const stale = { list: [], source: 'local', cloudRead: false, stale: true };
const privateList = [{ id: 'private-A' }];
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
function storageFake(entries = []) {
  const map = new Map(entries);
  const storage = {
    getItem: vi.fn(k => map.get(k) ?? null),
    setItem: vi.fn((k, v) => { map.set(k, v); }),
    removeItem: vi.fn(() => { throw new Error('no removal'); }),
    key: vi.fn(() => { throw new Error('no scans'); }),
    clear: vi.fn(() => { throw new Error('no clear'); }),
    get length() { throw new Error('no scans'); },
  };
  return { map, storage };
}
function response(principal = A, value = privateList, status = 200) {
  return { ok: status === 200, status, headers: new Headers(principal ? { 'X-PA-Principal': principal } : {}), json: vi.fn(async () => ({ value })) };
}
function session(storage, fetchImpl, principal = A) {
  return createScopedAppStateSession({ principal, storage, fetchImpl });
}
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('principal namespace and read permission', () => {
  it.each(['GET', 'PUT'])('real route rejects a delayed A %s when cookies become B', async method => {
    // Fixed test configuration only; no credentials or external services.
    for (const name of ['INTEGRATION_TOKEN', 'INBOX_TOKEN', 'NEXT_PUBLIC_INBOX_TOKEN', 'CRON_SECRET', 'OWNER_USER_ID']) {
      vi.stubEnv(name, '');
    }
    let cookiePrincipal = A;
    boundary.server.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: { id: cookiePrincipal } } }) } });
    boundary.db.mockReset().mockImplementation(() => {
      const query = {
        from: () => query, select: () => query, eq: () => query,
        maybeSingle: async () => ({ data: { key: KEY, value: privateList, updated_at: 'saved' }, error: null }),
      };
      return query;
    });
    const { storage, map } = storageFake([[cache(B), '[{"id":"private-B"}]']]);
    const gate = deferred();
    const entered = deferred();
    const replies = [];
    let delay = method === 'GET';
    const fetchImpl = vi.fn(async (url, opts) => {
      if (delay) { entered.resolve(); await gate.promise; }
      const req = new Request(`http://localhost${url}`, opts);
      const parse = vi.spyOn(req, 'json');
      const res = await (opts.method === 'PUT' ? PUT : GET)(req);
      replies.push({ res, parse });
      return res;
    });
    const s = session(storage, fetchImpl);
    if (method === 'PUT') {
      expect((await s.load(KEY)).cloudRead).toBe(true);
      delay = true;
    }
    boundary.db.mockClear();
    const pending = method === 'GET' ? s.load(KEY) : s.save(KEY, [{ id: 'edit-A' }]);
    await entered.promise;
    cookiePrincipal = B;
    gate.resolve();
    const result = await pending;
    expect(result).toEqual(method === 'GET' ? { list: [], source: 'local', cloudRead: false, stale: false } : false);
    expect(replies.at(-1).res.status).toBe(409);
    expect(replies.at(-1).parse).not.toHaveBeenCalled();
    expect(boundary.db).not.toHaveBeenCalled();
    expect(map.get(cache(B))).toBe('[{"id":"private-B"}]');
  });
  it.each([undefined, '', A.toUpperCase(), ` ${A}`, `${A}\n`, 'owner', {}, 1])('rejects invalid principal %j before touching storage', principal => {
    const { storage } = storageFake();
    expect(() => session(storage, vi.fn(), principal === undefined ? null : principal)).toThrow('invalid_principal');
    expect(storage.getItem).not.toHaveBeenCalled();
  });
  it('constructs without reading business cache and restricts keys exactly', async () => {
    const { storage } = storageFake();
    const fetchImpl = vi.fn(async () => response());
    const s = session(storage, fetchImpl);
    expect(storage.getItem).not.toHaveBeenCalled();
    for (const key of ['unknown', '../milestones', `${KEY}:cloudmerged`, '', null]) {
      await expect(s.load(key)).rejects.toThrow('invalid_key');
      await expect(s.save(key, [])).rejects.toThrow('invalid_key');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });
  it('keeps A/B lists on one map, never scans or imports legacy data, and sends only cookie binding', async () => {
    const legacy = [['tidecal:project-priority-v2', '[{"id":"legacy"}]'], ['milestones', '[{"id":"legacy-m"}]'], ['tidecal:project-priority-v2:cloudmerged', 'true']];
    const { map, storage } = storageFake(legacy);
    const globalRead = vi.fn(() => { throw new Error('must use injected storage'); });
    vi.stubGlobal('localStorage', { getItem: globalRead });
    let cookiePrincipal = A;
    const fetchImpl = vi.fn(async (_, opts) => response(cookiePrincipal, [{ id: cookiePrincipal }]));
    const a = createScopedAppStateSession({ principal: A, storage, fetchImpl, token: 'must-not-be-used' });
    const b = session(storage, fetchImpl, B);
    for (const key of [KEY, 'milestones']) {
      cookiePrincipal = A;
      expect((await a.load(key)).list).toEqual([{ id: A }]);
      cookiePrincipal = B;
      expect((await b.load(key)).list).toEqual([{ id: B }]);
      expect(JSON.parse(map.get(cache(A, key)))).toEqual([{ id: A }]);
      expect(JSON.parse(map.get(cache(B, key)))).toEqual([{ id: B }]);
    }
    for (const [key, value] of legacy) expect(map.get(key)).toBe(value);
    for (const [, opts] of fetchImpl.mock.calls) {
      const h = new Headers(opts.headers);
      expect(h.get('authorization')).toBeNull();
      expect([A, B]).toContain(h.get('x-pa-expected-principal'));
      expect(opts.credentials).toBe('same-origin');
    }
    expect(globalRead).not.toHaveBeenCalled();
    expect(storage.key).not.toHaveBeenCalled();
    expect(storage.clear).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    for (const [key] of [...storage.getItem.mock.calls, ...storage.setItem.mock.calls]) {
      expect(key).toMatch(/^pa:app-state:v1:(aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa|bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb):(project-priority-v2|milestones)(:cloudmerged)?$/);
    }
  });
  it('does not grant PUT from a preexisting merged flag, another key, or a failed GET', async () => {
    const { storage, map } = storageFake([[flag(A), 'true']]);
    const fetchImpl = vi.fn(async () => response(A, []));
    const s = session(storage, fetchImpl);
    expect(await s.save(KEY, privateList)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    await s.load('milestones');
    expect(await s.save(KEY, privateList)).toBe(false);
    await s.load(KEY);
    expect(await s.save(KEY, privateList)).toBe(true);
    fetchImpl.mockResolvedValue(response(null, null, 409));
    expect((await s.load(KEY)).cloudRead).toBe(false);
    const count = fetchImpl.mock.calls.length;
    expect(await s.save(KEY, [{ id: 'offline-A' }])).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(count);
    expect(JSON.parse(map.get(cache(A)))).toEqual([{ id: 'offline-A' }]);
  });
  it('clears permission during every load and an older load cannot regrant it', async () => {
    const { storage } = storageFake();
    const fetchImpl = vi.fn(async () => response(A, []));
    const s = session(storage, fetchImpl);
    await s.load(KEY);
    const old = deferred();
    fetchImpl.mockReturnValueOnce(old.promise);
    const pending = s.load(KEY);
    expect(await s.save(KEY, [])).toBe(false);
    fetchImpl.mockResolvedValueOnce(response(null, null, 409));
    expect((await s.load(KEY)).cloudRead).toBe(false);
    old.resolve(response());
    expect(await pending).toEqual(stale);
    expect(await s.save(KEY, [])).toBe(false);
    expect(fetchImpl.mock.calls.filter(([, o]) => o.method === 'PUT')).toHaveLength(0);
  });
  it.each([B, null])('rejects success principal %j before consuming JSON or cache effects', async principal => {
    const { storage, map } = storageFake([[cache(A), JSON.stringify(privateList)]]);
    const res = response(principal, [{ id: 'wrong' }]);
    const fetchImpl = vi.fn(async () => res);
    const s = session(storage, fetchImpl);
    expect(await s.load(KEY)).toEqual({ list: privateList, source: 'local', cloudRead: false, stale: false });
    expect(res.json).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(map.has(flag(A))).toBe(false);
    expect(await s.save(KEY, [])).toBe(false);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each([B, null])('does not acknowledge PUT success principal %j or mark consolidation complete', async principal => {
    const { storage, map } = storageFake([[cache(A), JSON.stringify(privateList)]]);
    const put = response(principal);
    const fetchImpl = vi.fn(async (_, opts) => opts.method === 'PUT' ? put : response(A, []));
    const s = session(storage, fetchImpl);
    expect(await s.load(KEY)).toEqual({ list: privateList, source: 'local', cloudRead: true, stale: false });
    expect(map.has(flag(A))).toBe(false);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(await s.save(KEY, privateList)).toBe(false);
    expect(put.json).not.toHaveBeenCalled();
  });
  it('retries cloud-primary union in this namespace until PUT is acknowledged', async () => {
    const { storage, map } = storageFake([[cache(A), JSON.stringify([{ id: 'shared', v: 'local' }, ...privateList])]]);
    let putOk = false;
    const unions = [];
    const fetchImpl = vi.fn(async (_, opts) => {
      if (opts.method !== 'PUT') return response(A, [{ id: 'shared', v: 'cloud' }]);
      expect(new Headers(opts.headers).get('x-pa-expected-principal')).toBe(A);
      unions.push(JSON.parse(opts.body).value);
      return response(putOk ? A : null, [], putOk ? 200 : 503);
    });
    const s = session(storage, fetchImpl);
    expect((await s.load(KEY)).source).toBe('local');
    expect(storage.setItem).not.toHaveBeenCalled();
    putOk = true;
    expect((await s.load(KEY)).source).toBe('cloud');
    expect(unions).toEqual(Array(2).fill([{ id: 'shared', v: 'cloud' }, ...privateList]));
    expect(map.get(flag(A))).toBe('true');
  });
  it.each([null, [], {}])('grants read only for usable same-principal GET value %j', async value => {
    const { storage } = storageFake();
    const fetchImpl = vi.fn(async () => response(A, value));
    const s = session(storage, fetchImpl);
    expect((await s.load(KEY)).cloudRead).toBe(value === null || Array.isArray(value));
    expect(await s.save(KEY, [])).toBe(value === null || Array.isArray(value));
  });
});

describe('revocation', () => {
  it('is idempotent and prevents reads, writes, and dispatch before first fetch', async () => {
    const { storage } = storageFake([[cache(A), JSON.stringify(privateList)]]);
    const fetchImpl = vi.fn();
    const s = session(storage, fetchImpl);
    s.invalidate(); s.invalidate();
    expect(await s.load(KEY)).toEqual(stale);
    expect(await s.save(KEY, privateList)).toBe(false);
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each(['GET', 'JSON', 'consolidation PUT', 'save PUT'])('rejects late %s without post-revoke cache/flag writes or accepted lists', async phase => {
    const { storage, map } = storageFake(phase === 'consolidation PUT' ? [[cache(A), JSON.stringify(privateList)]] : []);
    const gate = deferred();
    const entered = deferred();
    const late = response();
    let hold = phase !== 'save PUT';
    const fetchImpl = vi.fn(async (_, opts) => {
      if (!hold) return response(A, []);
      if (phase === 'JSON') {
        late.json.mockImplementation(() => { entered.resolve(); return gate.promise; });
        return late;
      }
      if (phase === 'GET' || opts.method === 'PUT') { entered.resolve(); return gate.promise; }
      return response(A, []);
    });
    const s = session(storage, fetchImpl);
    if (phase === 'save PUT') { await s.load(KEY); hold = true; }
    const pending = phase === 'save PUT' ? s.save(KEY, privateList) : s.load(KEY);
    await entered.promise;
    s.invalidate(); s.invalidate();
    const snapshot = [...map];
    storage.getItem.mockClear(); storage.setItem.mockClear();
    const dispatched = fetchImpl.mock.calls.length;
    gate.resolve(phase === 'JSON' ? { value: privateList } : late);
    expect(await pending).toEqual(phase === 'save PUT' ? false : stale);
    expect([...map]).toEqual(snapshot);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.getItem).not.toHaveBeenCalled();
    if (phase === 'GET') expect(late.json).not.toHaveBeenCalled();
    expect(await s.load(KEY)).toEqual(stale);
    expect(await s.save(KEY, [])).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(dispatched);
  });
  it('checks revocation on each storage operation, even between flag and list writes', async () => {
    const { storage, map } = storageFake();
    const s = session(storage, async () => response());
    storage.setItem.mockImplementation((key, value) => { map.set(key, value); s.invalidate(); });
    expect(await s.load(KEY)).toEqual(stale);
    expect(storage.setItem).toHaveBeenCalledOnce();
    expect(map.has(cache(A))).toBe(false);
  });
});

describe('inherited deadlines and storage failure', () => {
  it.each(['JSON', 'PUT'])('settles %s timeout and ignores late completion', async phase => {
    vi.useFakeTimers();
    const { storage, map } = storageFake(phase === 'PUT' ? [[cache(A), JSON.stringify(privateList)]] : []);
    const gate = deferred();
    const entered = deferred();
    const res = response();
    const fetchImpl = vi.fn(async (_, opts) => {
      if (phase === 'PUT' && opts.method === 'PUT') { entered.resolve(); return gate.promise; }
      if (phase === 'JSON') res.json.mockImplementation(() => { entered.resolve(); return gate.promise; });
      return res;
    });
    const s = session(storage, fetchImpl);
    const pending = s.load(KEY);
    await entered.promise;
    await vi.advanceTimersByTimeAsync(15_000);
    const result = await pending;
    expect(result.cloudRead).toBe(phase === 'PUT');
    expect(result.source).toBe('local');
    const snapshot = [...map];
    gate.resolve(phase === 'JSON' ? { value: privateList } : response());
    await vi.advanceTimersByTimeAsync(0);
    expect([...map]).toEqual(snapshot);
    expect(map.has(flag(A))).toBe(false);
    if (phase === 'JSON') {
      expect(await s.save(KEY, [])).toBe(false);
      expect(fetchImpl).toHaveBeenCalledOnce();
    }
  });
  it('tolerates a throwing default storage getter without accessing it during construction', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const getter = vi.fn(() => { throw new Error('private storage error'); });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: getter });
    try {
      const s = createScopedAppStateSession({ principal: A, fetchImpl: async () => response(A, []) });
      expect(getter).not.toHaveBeenCalled();
      expect((await s.load(KEY)).cloudRead).toBe(true);
      expect(await s.save(KEY, privateList)).toBe(true); // Cloud outcome only.
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      else delete globalThis.localStorage;
    }
  });
  it('does not log native transport/storage errors or fabricate cloud success', async () => {
    const secret = 'private-body-and-native-error';
    const storage = { getItem() { throw new Error(secret); }, setItem() { throw new Error(secret); } };
    const fetchImpl = vi.fn(async () => response(A, []));
    const s = session(storage, fetchImpl);
    await s.load(KEY);
    fetchImpl.mockRejectedValue(new Error(secret));
    expect(await s.save(KEY, privateList)).toBe(false);
    expect(JSON.stringify(console.warn.mock.calls)).not.toContain(secret);
    expect(console.warn.mock.calls).toEqual([['[app-state-sync] PUT failed', { category: 'network_error' }]]);
  });
});
