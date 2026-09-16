// __tests__/app-state-sync.test.js
// The cloud-backed list sync (要事矩阵 / milestones) — the migration logic
// is safety-critical (must never lose the user's items), so it's tested
// thoroughly with injected fetch + storage.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { unionById, loadSyncedList, saveSyncedList } from '../lib/app-state-sync.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ── unionById (pure) ────────────────────────────────────────────────────────
describe('unionById', () => {
  it('unions by id; primary wins on shared ids, secondary-only appended', () => {
    const cloud = [{ id: 'a', v: 'cloud' }, { id: 'b', v: 'cloud' }];
    const local = [{ id: 'b', v: 'local' }, { id: 'c', v: 'local' }];
    const out = unionById(cloud, local);
    const byId = Object.fromEntries(out.map((x) => [x.id, x.v]));
    expect(byId).toEqual({ a: 'cloud', b: 'cloud', c: 'local' }); // b: cloud wins; c: local-only kept
    expect(out).toHaveLength(3);
  });

  it('empty cloud + local → all local (seed case)', () => {
    expect(unionById([], [{ id: '1' }, { id: '2' }])).toHaveLength(2);
  });

  it('keeps id-less primary items, drops id-less secondary items', () => {
    const out = unionById([{ foo: 1 }], [{ bar: 2 }]);
    expect(out).toEqual([{ foo: 1 }]);
  });

  it('tolerates non-arrays', () => {
    expect(unionById(null, undefined)).toEqual([]);
  });
});

// ── fakes ───────────────────────────────────────────────────────────────────
function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, v),
    _dump: () => Object.fromEntries(m),
  };
}

// Simulates /api/app-state: GET returns { value }, PUT stores + returns it.
function fakeCloud(initialValue) {
  const state = { value: initialValue === undefined ? null : initialValue, puts: 0 };
  const fetchImpl = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    if (method === 'GET') {
      return { ok: true, json: async () => ({ value: state.value }) };
    }
    if (method === 'PUT') {
      state.value = JSON.parse(opts.body).value;
      state.puts += 1;
      return { ok: true, json: async () => ({ value: state.value }) };
    }
    return { ok: false };
  };
  return { state, fetchImpl };
}

const CK = 'project-priority-v2';
const LK = 'tidecal:project-priority-v2';
const OPTS = (storage, fetchImpl) => ({ storage, fetchImpl, token: 'tok' });

describe('loadSyncedList — consolidation', () => {
  it('first browser with local items + empty cloud → seeds cloud with local (no loss)', async () => {
    const storage = fakeStorage({ [LK]: JSON.stringify([{ id: 'a' }, { id: 'b' }]) });
    const { state, fetchImpl } = fakeCloud(null); // cloud empty
    const { list, source } = await loadSyncedList(CK, LK, OPTS(storage, fetchImpl));
    expect(source).toBe('cloud');
    expect(list.map((x) => x.id).sort()).toEqual(['a', 'b']);
    expect(state.value.map((x) => x.id).sort()).toEqual(['a', 'b']); // seeded
    expect(storage.getItem(`${LK}:cloudmerged`)).toBe('true');
  });

  it('second browser: cloud has 20, local has 4 distinct → union (24), no loss', async () => {
    const cloud20 = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}` }));
    const local4 = Array.from({ length: 4 }, (_, i) => ({ id: `L${i}` }));
    const storage = fakeStorage({ [LK]: JSON.stringify(local4) });
    const { state, fetchImpl } = fakeCloud(cloud20);
    const { list } = await loadSyncedList(CK, LK, OPTS(storage, fetchImpl));
    expect(list).toHaveLength(24);
    expect(state.value).toHaveLength(24); // both sets preserved in cloud
  });

  it('already-merged browser → trusts cloud, does NOT resurrect deleted local items', async () => {
    const storage = fakeStorage({
      [LK]: JSON.stringify([{ id: 'deleted-locally-still-cached' }]),
      [`${LK}:cloudmerged`]: 'true',
    });
    const { state, fetchImpl } = fakeCloud([{ id: 'kept' }]); // cloud is source of truth
    const { list } = await loadSyncedList(CK, LK, OPTS(storage, fetchImpl));
    expect(list.map((x) => x.id)).toEqual(['kept']); // stale local NOT merged back
    expect(state.puts).toBe(0); // no write on a trust-cloud load
  });

  it('cloud unreachable (no fetch) → falls back to local, never clobbers', async () => {
    const storage = fakeStorage({ [LK]: JSON.stringify([{ id: 'x' }]) });
    const { list, source } = await loadSyncedList(CK, LK, { storage, fetchImpl: null, token: 'tok' });
    expect(source).toBe('local');
    expect(list.map((x) => x.id)).toEqual(['x']);
  });

  it('never deletes the localStorage cache (safety contract)', async () => {
    const storage = fakeStorage({ [LK]: JSON.stringify([{ id: 'a' }]) });
    const { fetchImpl } = fakeCloud(null);
    await loadSyncedList(CK, LK, OPTS(storage, fetchImpl));
    expect(storage.getItem(LK)).not.toBeNull(); // cache still present
  });
});

describe('saveSyncedList — write-through', () => {
  it('writes to both localStorage and cloud', async () => {
    const storage = fakeStorage();
    const { state, fetchImpl } = fakeCloud(null);
    const ok = await saveSyncedList(CK, LK, [{ id: 'new' }], OPTS(storage, fetchImpl));
    expect(ok).toBe(true);
    expect(JSON.parse(storage.getItem(LK))).toEqual([{ id: 'new' }]);
    expect(state.value).toEqual([{ id: 'new' }]);
  });
});

describe('loadSyncedList — failed consolidation retries', () => {
  const flagKey = `${LK}:cloudmerged`;
  // Deliberately non-canonical JSON: failure must preserve the raw cache.
  const rawLocal = '[ { "id": "unsent", "v": "local" } ]';
  const local = JSON.parse(rawLocal);
  const failures = [
    ['503', async () => ({ ok: false, status: 503 })],
    ['401', async () => ({ ok: false, status: 401 })],
    ['network throw', async () => { throw new Error('offline'); }],
    ['no response', async () => undefined],
  ];

  it.each(failures)('%s preserves cache and flag across repeated refreshes', async (_, failPut) => {
    for (const flag of [undefined, 'false', '"pending"']) {
      const storage = fakeStorage({ [LK]: rawLocal, ...(flag === undefined ? {} : { [flagKey]: flag }) });
      const original = storage._dump();
      const write = vi.spyOn(storage, 'setItem');
      const fetchImpl = vi.fn(async (url, opts = {}) => opts.method === 'PUT'
        ? failPut()
        : { ok: true, json: async () => ({ value: [] }) });

      for (let refresh = 1; refresh <= 2; refresh += 1) {
        const result = await loadSyncedList(CK, LK, OPTS(storage, fetchImpl));
        // Soft assertions let the baseline reach the second refresh and
        // reproduce the actual loss, not just the premature flag write.
        expect.soft(storage._dump()).toEqual(original);
        expect.soft(result).toEqual({ list: local, source: 'local', cloudRead: true });
        expect.soft(write).not.toHaveBeenCalled();
        expect.soft(fetchImpl.mock.calls.filter(([, opts]) => opts.method === 'PUT')).toHaveLength(refresh);
        expect.soft(fetchImpl).toHaveBeenCalledTimes(refresh * 2);
      }
    }
  });

  it('returns the full cloud-primary union on failure without writing the raw local cache', async () => {
    const raw = '[ { "id": "shared", "v": "local" }, { "id": "unsent" } ]';
    const storage = fakeStorage({ [LK]: raw, [flagKey]: 'false' });
    const original = storage._dump();
    const cloud = fakeCloud([{ id: 'shared', v: 'cloud' }, { id: 'remote' }]);
    const attempted = [];
    const fetchImpl = async (url, opts = {}) => {
      if (opts.method !== 'PUT') return cloud.fetchImpl(url, opts);
      attempted.push(JSON.parse(opts.body).value);
      return { ok: false, status: 503 };
    };
    const expected = [{ id: 'shared', v: 'cloud' }, { id: 'unsent' }, { id: 'remote' }];
    const result = await loadSyncedList(CK, LK, OPTS(storage, fetchImpl));
    expect(result).toEqual({ list: expected, source: 'local', cloudRead: true });
    expect(attempted).toEqual([expected]);
    expect(storage._dump()).toEqual(original);

    // Models the matrix's post-hydration write effect: the retry must include
    // cloud-visible items, even though the load reported source: 'local'.
    expect(await saveSyncedList(CK, LK, result.list, { ...OPTS(storage, cloud.fetchImpl), cloudRead: result.cloudRead })).toBe(true);
    expect(cloud.state.value).toEqual(expected);
    expect(storage.getItem(flagKey)).toBe('false'); // save does not finish consolidation
  });

  it('retries with then-current cloud and local data and only completes after success', async () => {
    const storage = fakeStorage({ [LK]: rawLocal });
    const cloud = fakeCloud([{ id: 'old-remote' }]);
    const puts = [];
    let fail = true;
    const fetchImpl = async (url, opts = {}) => {
      if (opts.method === 'PUT') {
        puts.push(JSON.parse(opts.body).value);
        if (fail) return { ok: false, status: 503 };
      }
      return cloud.fetchImpl(url, opts);
    };
    const first = await loadSyncedList(CK, LK, OPTS(storage, fetchImpl));
    expect(first.source).toBe('local');
    expect(storage.getItem(LK)).toBe(rawLocal);
    expect(storage.getItem(flagKey)).toBeNull();

    cloud.state.value = [{ id: 'new-remote' }, { id: 'shared', v: 'cloud-now' }];
    storage.setItem(LK, JSON.stringify([...local, { id: 'new-local' }, { id: 'shared', v: 'local-now' }]));
    fail = false;
    const expected = [...local, { id: 'new-local' }, { id: 'shared', v: 'cloud-now' }, { id: 'new-remote' }];
    expect(await loadSyncedList(CK, LK, OPTS(storage, fetchImpl))).toEqual({ list: expected, source: 'cloud', cloudRead: true });
    expect(puts).toEqual([[...local, { id: 'old-remote' }], expected]);
    expect(cloud.state.value).toEqual(expected);
    expect(storage.getItem(flagKey)).toBe('true');
    expect(JSON.parse(storage.getItem(LK))).toEqual(expected);

    cloud.state.value = []; // A valid flag must still prevent resurrection.
    expect(await loadSyncedList(CK, LK, OPTS(storage, fetchImpl))).toEqual({ list: [], source: 'cloud', cloudRead: true });
    expect(puts).toHaveLength(2);
    expect(storage.getItem(LK)).toBe('[]');
  });

  it.each(['failure', 'success'])('a late failed concurrent load does not overwrite another load’s %s', async (otherOutcome) => {
    const storage = fakeStorage({ [LK]: rawLocal });
    const original = storage._dump();
    const cloud = fakeCloud([]);
    let finishPut;
    let signalPut;
    const putStarted = new Promise((resolve) => { signalPut = resolve; });
    const pendingPut = new Promise((resolve) => { finishPut = resolve; });
    const slowFetch = vi.fn(async (url, opts = {}) => {
      if (opts.method !== 'PUT') return cloud.fetchImpl(url, opts);
      signalPut();
      return pendingPut;
    });
    const slowLoad = loadSyncedList(CK, LK, OPTS(storage, slowFetch));
    await putStarted;
    expect(storage._dump()).toEqual(original); // No completion before PUT settles.

    cloud.state.value = [{ id: 'remote-now' }];
    const fastFetch = vi.fn(async (url, opts = {}) => opts.method === 'PUT' && otherOutcome === 'failure'
      ? { ok: false, status: 503 }
      : cloud.fetchImpl(url, opts));
    const fastResult = await loadSyncedList(CK, LK, OPTS(storage, fastFetch));
    const afterFastLoad = storage._dump();
    finishPut({ ok: false, status: 503 });
    expect(await slowLoad).toEqual({ list: local, source: 'local', cloudRead: true });
    expect(fastResult).toEqual({ list: [...local, { id: 'remote-now' }], source: otherOutcome === 'success' ? 'cloud' : 'local', cloudRead: true });
    expect(storage._dump()).toEqual(afterFastLoad);
    expect(afterFastLoad).toEqual(otherOutcome === 'success'
      ? { [LK]: JSON.stringify(fastResult.list), [flagKey]: 'true' }
      : original);
    for (const fetchImpl of [slowFetch, fastFetch]) {
      expect(fetchImpl.mock.calls.filter(([, opts]) => opts.method === 'PUT')).toHaveLength(1);
    }
  });

  it.each(['flag', 'cache', 'both'])('successful PUT with %s storage write failure remains best-effort locally', async (failure) => {
    const storage = fakeStorage({ [LK]: rawLocal });
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
      if (failure === 'both' || key === (failure === 'flag' ? flagKey : LK)) throw new Error('quota');
      setItem(key, value);
    };
    const cloud = fakeCloud([{ id: 'remote' }]);
    const expected = [...local, { id: 'remote' }];
    expect(await loadSyncedList(CK, LK, OPTS(storage, cloud.fetchImpl))).toEqual({ list: expected, source: 'cloud', cloudRead: true });
    expect(cloud.state.puts).toBe(1);
    expect(cloud.state.value).toEqual(expected);
    expect(storage.getItem(flagKey)).toBe(failure === 'cache' ? 'true' : null);
    expect(storage.getItem(LK)).toBe(failure === 'flag' ? JSON.stringify(expected) : rawLocal);
  });
});


describe('session-cookie browser transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([undefined, 'public-browser-token'])('uses default browser fetch/storage without a token when public env is %s', async (publicToken) => {
    vi.stubEnv('NEXT_PUBLIC_INBOX_TOKEN', publicToken);
    vi.resetModules(); // Read env at import time too, guarding against the old TOKEN constant.
    const { loadSyncedList: load, saveSyncedList: save } = await import('../lib/app-state-sync.js');
    const storage = fakeStorage({ [LK]: '[{"id":"local"}]' });
    const cloud = fakeCloud([{ id: 'remote' }]);
    const browserFetch = vi.fn(cloud.fetchImpl);
    vi.stubGlobal('fetch', browserFetch);
    vi.stubGlobal('localStorage', storage);

    expect(await load(CK, LK)).toEqual({ list: [{ id: 'local' }, { id: 'remote' }], source: 'cloud', cloudRead: true });
    expect(await save(CK, LK, [{ id: 'edited' }])).toBe(true);
    expect(cloud.state.value).toEqual([{ id: 'edited' }]);
    expect(browserFetch.mock.calls.map(([, opts]) => opts.method || 'GET')).toEqual(['GET', 'PUT', 'PUT']);
    for (const [url, opts] of browserFetch.mock.calls) {
      expect(url).toBe(`/api/app-state?key=${CK}`);
      expect(opts.credentials).toBe('same-origin');
      expect(new Headers(opts.headers).has('authorization')).toBe(false);
      if (opts.method === 'PUT') expect(new Headers(opts.headers).get('content-type')).toBe('application/json');
    }
  });

  it('preserves explicit trusted token injection for GET and PUT', async () => {
    const cloud = fakeCloud([]);
    const fetchImpl = vi.fn(cloud.fetchImpl);
    const storage = fakeStorage();
    await loadSyncedList(CK, LK, { storage, fetchImpl, token: 'explicit-trusted-token' });
    await saveSyncedList(CK, LK, [], { storage, fetchImpl, token: 'explicit-trusted-token' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const [, opts] of fetchImpl.mock.calls) {
      expect(opts.credentials).toBe('same-origin');
      expect(new Headers(opts.headers).get('authorization')).toBe('Bearer explicit-trusted-token');
    }
  });

  it('a no-token GET 401 preserves local fallback without starting consolidation', async () => {
    const storage = fakeStorage({ [LK]: '[ {"id":"local"} ]' });
    const original = storage._dump();
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401 }));
    expect(await loadSyncedList(CK, LK, { storage, fetchImpl })).toEqual({ list: [{ id: 'local' }], source: 'local', cloudRead: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(storage._dump()).toEqual(original);
  });

  it('a no-token consolidation PUT 401 preserves the retry fix and full union', async () => {
    const storage = fakeStorage({ [LK]: '[ {"id":"local"} ]' });
    const original = storage._dump();
    const fetchImpl = vi.fn(async (_, opts) => opts.method === 'PUT'
      ? { ok: false, status: 401 }
      : { ok: true, json: async () => ({ value: [{ id: 'remote' }] }) });
    for (let attempt = 1; attempt <= 2; attempt++) {
      expect(await loadSyncedList(CK, LK, { storage, fetchImpl })).toEqual({ list: [{ id: 'local' }, { id: 'remote' }], source: 'local', cloudRead: true });
      expect(storage._dump()).toEqual(original);
      expect(fetchImpl).toHaveBeenCalledTimes(attempt * 2);
    }
  });

  it('a no-token save PUT failure still writes through to local cache', async () => {
    const storage = fakeStorage();
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401 }));
    expect(await saveSyncedList(CK, LK, [{ id: 'edit' }], { storage, fetchImpl })).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(storage._dump()).toEqual({ [LK]: '[{"id":"edit"}]' });
  });
});

describe('app-state PUT failure diagnostics', () => {
  const prefix = '[app-state-sync] PUT failed';
  const secret = 'PRIVATE-list-token-key-url-credentials-body';
  const list = [{ id: secret }];
  const raw = `[ { "id": "${secret}" } ]`;
  const flagKey = `${LK}:cloudmerged`;
  const failures = [
    ...[401, 403].map((status) => [String(status), () => ({ ok: false, status }), { category: 'auth_rejected', status }]),
    ...[400, 413, 422].map((status) => [String(status), () => ({ ok: false, status }), { category: 'client_rejected', status }]),
    ...[500, 503, 599].map((status) => [String(status), () => ({ ok: false, status }), { category: 'server_error', status }]),
    ['network', () => { throw new Error(secret, { cause: new Error(secret) }); }, { category: 'network_error' }],
    ['missing response', () => undefined, { category: 'invalid_transport' }],
    ['null response', () => null, { category: 'invalid_transport' }],
    ['empty response', () => ({}), { category: 'invalid_transport' }],
    ['non-boolean ok', () => ({ ok: secret, status: 200 }), { category: 'invalid_transport', status: 200 }],
    ['missing ok', () => ({ status: 503 }), { category: 'invalid_transport', status: 503 }],
    ['inconsistent success', () => ({ ok: true, status: 401 }), { category: 'invalid_transport', status: 401 }],
    ['inconsistent failure', () => ({ ok: false, status: 200 }), { category: 'invalid_transport', status: 200 }],
    ['redirect', () => ({ ok: false, status: 302 }), { category: 'invalid_transport', status: 302 }],
    ['failure without status', () => ({ ok: false }), { category: 'invalid_transport' }],
    ...[secret, '503', null, 0, 99, 600, 503.5, NaN, Infinity, { secret }].map((status, index) => [
      `invalid status ${index}`, () => ({ ok: true, status }), { category: 'invalid_transport' },
    ]),
    ['throwing response accessor', () => ({ get ok() { throw new Error(secret); } }), { category: 'invalid_transport' }],
  ];

  describe.each(['consolidation', 'save'])('%s', (operation) => {
    it.each(failures)('%s returns failure and emits only the exact safe diagnostic', async (_, failPut, diagnostic) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const storage = fakeStorage({ [LK]: raw, [flagKey]: '"pending"' });
      const original = storage._dump();
      const write = vi.spyOn(storage, 'setItem');
      const readBody = vi.fn(() => { throw new Error(secret); });
      const fetchImpl = vi.fn(async (url, opts = {}) => {
        if (opts.method !== 'PUT') return { ok: true, json: async () => ({ value: [{ id: 'remote' }] }) };
        const response = failPut();
        // The diagnostic must never read or emit response payloads, URLs,
        // native errors, causes, stacks, keys, list contents or credentials.
        return response && Object.assign(response, { url: secret, body: secret, text: readBody, json: readBody });
      });
      const opts = { storage, fetchImpl, token: secret };
      if (operation === 'consolidation') {
        await expect(loadSyncedList(secret, LK, opts)).resolves.toEqual({ list: [...list, { id: 'remote' }], source: 'local', cloudRead: true });
        expect(storage._dump()).toEqual(original);
        expect(write).not.toHaveBeenCalled();
      } else {
        await expect(saveSyncedList(secret, LK, list, opts)).resolves.toBe(false);
        expect(storage.getItem(LK)).toBe(JSON.stringify(list));
        expect(storage.getItem(flagKey)).toBe('"pending"');
      }
      expect(warn.mock.calls).toEqual([[prefix, diagnostic]]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
      expect(readBody).not.toHaveBeenCalled();
      expect(fetchImpl.mock.calls.filter(([, opts]) => opts.method === 'PUT')).toHaveLength(1);
    });
  });

  it.each([undefined, 200, 204, 299])('successful PUT with status %s stays boolean true and emits no warning', async (status) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = fakeStorage({ [LK]: raw });
    const fetchImpl = vi.fn(async (url, opts = {}) => opts.method === 'PUT'
      ? { ok: true, ...(status === undefined ? {} : { status }) }
      : { ok: true, json: async () => ({ value: [] }) });
    await expect(loadSyncedList(CK, LK, OPTS(storage, fetchImpl))).resolves.toEqual({ list, source: 'cloud', cloudRead: true });
    expect(storage.getItem(flagKey)).toBe('true');
    await expect(saveSyncedList(CK, LK, list, OPTS(storage, fetchImpl))).resolves.toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('an explicit empty token uses cookie transport successfully without diagnostics', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = fakeStorage({ [LK]: raw });
    const cloud = fakeCloud([{ id: 'remote' }]);
    const fetchImpl = vi.fn(cloud.fetchImpl);
    const opts = { storage, fetchImpl, token: '' };
    await expect(loadSyncedList(CK, LK, opts)).resolves.toEqual({ list: [...list, { id: 'remote' }], source: 'cloud', cloudRead: true });
    expect(storage.getItem(flagKey)).toBe('true');
    await expect(saveSyncedList(CK, LK, list, opts)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    for (const [, request] of fetchImpl.mock.calls) {
      expect(request.credentials).toBe('same-origin');
      expect(new Headers(request.headers).has('authorization')).toBe(false);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['no fetch', 'invalid fetch'])('%s fails boolean false with a safe diagnostic', async (reason) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn();
    vi.stubGlobal('fetch', undefined);
    const opts = {
      storage: fakeStorage(),
      token: secret,
      fetchImpl: reason === 'no fetch' ? null : {},
    };
    await expect(saveSyncedList(secret, secret, list, opts)).resolves.toBe(false);
    expect(warn.mock.calls).toEqual([[prefix, { category: reason === 'invalid fetch' ? 'invalid_transport' : 'unavailable' }]]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['http', 'network', 'malformed', 'unavailable'])('throwing warning sink cannot disrupt %s failure persistence', async (failure) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { throw new Error(secret); });
    const storage = fakeStorage({ [LK]: raw, [flagKey]: 'false' });
    const original = storage._dump();
    const write = vi.spyOn(storage, 'setItem');
    const fetchImpl = vi.fn(async (url, opts = {}) => {
      if (opts.method !== 'PUT') return { ok: true, json: async () => ({ value: [{ id: 'remote' }] }) };
      if (failure === 'network') throw new Error(secret);
      return failure === 'malformed' ? { ok: 'yes' } : { ok: false, status: 403 };
    });
    // No token is valid cookie transport; unavailable means no fetch here.
    if (failure === 'unavailable') vi.stubGlobal('fetch', undefined);
    const opts = { storage, fetchImpl: failure === 'unavailable' ? null : fetchImpl, token: secret };
    await expect(loadSyncedList(CK, LK, opts)).resolves.toEqual({
      list: failure === 'unavailable' ? list : [...list, { id: 'remote' }], source: 'local', cloudRead: failure !== 'unavailable',
    });
    expect(storage._dump()).toEqual(original);
    expect(write).not.toHaveBeenCalled();
    await expect(saveSyncedList(CK, LK, list, opts)).resolves.toBe(false);
    expect(storage.getItem(LK)).toBe(JSON.stringify(list));
    expect(storage.getItem(flagKey)).toBe('false');
    expect(warn).toHaveBeenCalledTimes(failure === 'unavailable' ? 1 : 2);
  });
});


describe('verified cloud read write fence', () => {
  const unreadable = [
    ['503', () => ({ ok: false, status: 503 })],
    ['401', () => ({ ok: false, status: 401 })],
    ['network error', () => { throw new Error('private error'); }],
    ['invalid JSON', () => ({ ok: true, status: 200, json: async () => JSON.parse('{') })],
    ...[null, [], 'private DTO', 1, false, {}, { error: 'private error' },
      { value: {} }, { value: 'private value' }, { value: 0 }, { value: false },
      { value: undefined }, Object.create({ value: [] }), Object.assign([], { value: [] }),
    ].map((dto, i) => [`malformed DTO/value ${i}`, () => ({ ok: true, status: 200, json: async () => dto })]),
    ['truthy ok', () => ({ ok: 'yes', status: 200, json: async () => ({ value: [] }) })],
    ['inconsistent status', () => ({ ok: true, status: 401, json: async () => ({ value: [] }) })],
    ['invalid status', () => ({ ok: true, status: '200', json: async () => ({ value: [] }) })],
  ];

  it.each(unreadable)('%s cannot write cache, acknowledge merge, or authorize a later save', async (_, response) => {
    for (const flag of [undefined, 'true']) {
      const raw = '[ { "id": "local" } ]';
      const storage = fakeStorage({ [LK]: raw, ...(flag ? { [`${LK}:cloudmerged`]: flag } : {}) });
      const original = storage._dump();
      const cacheWrite = vi.spyOn(storage, 'setItem');
      const remote = [{ id: 'unseen' }];
      const cloud = fakeCloud(remote);
      const fetchImpl = vi.fn((url, options) => options.method === 'PUT'
        ? cloud.fetchImpl(url, options) : response());
      const loaded = await loadSyncedList(CK, LK, { storage, fetchImpl });
      expect.soft(loaded).toEqual({ list: [{ id: 'local' }], source: 'local', cloudRead: false });
      expect.soft(cacheWrite).not.toHaveBeenCalled();
      expect.soft(storage._dump()).toEqual(original);
      const edited = [...loaded.list, { id: 'new-local' }];
      expect.soft(await saveSyncedList(CK, LK, edited, { storage, fetchImpl, cloudRead: loaded.cloudRead })).toBe(false);
      expect.soft(cloud.state.value).toEqual(remote);
      expect.soft(fetchImpl.mock.calls.map(([, opts]) => opts.method || 'GET')).toEqual(['GET']);
      expect.soft(JSON.parse(storage.getItem(LK))).toEqual(edited);
      expect.soft(storage.getItem(`${LK}:cloudmerged`)).toBe(flag ?? null);
    }
  });

  it.each([null, [], [{ id: 'remote' }]].map(value => [value]))('usable value %j grants permission, including an empty/absent list', async value => {
    const storage = fakeStorage();
    const cloud = fakeCloud(value);
    expect(await loadSyncedList(CK, LK, OPTS(storage, cloud.fetchImpl))).toEqual({
      list: value ?? [], source: 'cloud', cloudRead: true,
    });
    expect(cloud.state.puts).toBe(0);
  });

  it.each([undefined, {}])('unavailable/non-callable fetch %j does not authorize writes', async fetchImpl => {
    vi.stubGlobal('fetch', undefined);
    const storage = fakeStorage({ [LK]: '[{"id":"local"}]' });
    const write = vi.spyOn(storage, 'setItem');
    expect(await loadSyncedList(CK, LK, { storage, fetchImpl })).toEqual({
      list: [{ id: 'local' }], source: 'local', cloudRead: false,
    });
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['normal', 'quota', 'throwing diagnostic'])('explicit false is local best-effort only with %s', async mode => {
    const secret = 'private-key-token-list-error';
    const storage = fakeStorage();
    if (mode === 'quota') vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new Error(secret); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {
      if (mode === 'throwing diagnostic') throw new Error(secret);
    });
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200 }));
    const list = [{ id: secret }];
    expect(await saveSyncedList(secret, LK, list, { storage, fetchImpl, token: secret, cloudRead: false })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(storage.getItem(LK)).toBe(mode === 'quota' ? null : JSON.stringify(list));
    expect(storage.getItem(`${LK}:cloudmerged`)).toBeNull();
    expect(warn.mock.calls).toEqual([['[app-state-sync] PUT failed', { category: 'read_unverified' }]]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
  });
});

describe('15-second network deadlines', () => {
  it.each(['GET', 'JSON'])('settles hanging %s at its deadline and ignores late success', async phase => {
    vi.useFakeTimers();
    const local = [{ id: 'local' }];
    const storage = fakeStorage({ [LK]: JSON.stringify(local) });
    const original = storage._dump();
    let resolveOld, request;
    const pending = new Promise(resolve => { resolveOld = resolve; });
    const fetchImpl = vi.fn((url, options) => {
      request = options;
      return phase === 'GET' ? pending : { ok: true, json: () => pending };
    });
    let result;
    const loading = loadSyncedList(CK, LK, OPTS(storage, fetchImpl)).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(14999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ list: local, source: 'local', cloudRead: false });
    await loading;
    expect(request.signal.aborted).toBe(true);
    expect(request.credentials).toBe('same-origin');
    expect(request.headers.Authorization).toBe('Bearer tok');
    expect(storage._dump()).toEqual(original);
    resolveOld(phase === 'GET' ? { ok: true, json: async () => ({ value: [{ id: 'remote' }] }) } : { value: [{ id: 'remote' }] });
    await vi.advanceTimersByTimeAsync(0);
    expect(result.cloudRead).toBe(false);
    expect(storage._dump()).toEqual(original);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('includes time already spent fetching in the JSON deadline', async () => {
    vi.useFakeTimers();
    let resolveFetch;
    const fetchImpl = () => new Promise(resolve => { resolveFetch = resolve; });
    let result;
    const loading = loadSyncedList(CK, LK, OPTS(fakeStorage(), fetchImpl)).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(10000);
    resolveFetch({ ok: true, json: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(4999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ list: [], source: 'local', cloudRead: false });
    await loading;
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['success', 'rejection'])('returns the cloud-primary union on PUT timeout, fencing late %s', async late => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = fakeStorage({ [LK]: '[ { "id": "shared", "v": "local" }, { "id": "local" } ]' });
    const original = storage._dump();
    let resolvePut, rejectPut, putOptions;
    const pending = new Promise((resolve, reject) => { resolvePut = resolve; rejectPut = reject; });
    const fetchImpl = vi.fn((url, options) => {
      if (options.method === 'PUT') { putOptions = options; return pending; }
      return { ok: true, json: async () => ({ value: [{ id: 'shared', v: 'cloud' }, { id: 'remote' }] }) };
    });
    let result;
    const loading = loadSyncedList(CK, LK, OPTS(storage, fetchImpl)).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(14999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    const union = [{ id: 'shared', v: 'cloud' }, { id: 'local' }, { id: 'remote' }];
    expect(result).toEqual({ list: union, source: 'local', cloudRead: true });
    await loading;
    expect(JSON.parse(putOptions.body).value).toEqual(union);
    expect(putOptions.signal.aborted).toBe(true);
    expect(putOptions.credentials).toBe('same-origin');
    expect(putOptions.headers.Authorization).toBe('Bearer tok');
    expect(storage._dump()).toEqual(original);
    expect(warn.mock.calls).toEqual([['[app-state-sync] PUT failed', { category: 'timeout' }]]);
    // Late completion must not overwrite a different completed operation's cache.
    storage.setItem(LK, '[{"id":"newer"}]');
    storage.setItem(LK + ':cloudmerged', 'true');
    const newer = storage._dump();
    if (late === 'success') resolvePut({ ok: true });
    else rejectPut(new Error('sensitive late transport error'));
    await vi.advanceTimersByTimeAsync(0);
    expect(storage._dump()).toEqual(newer);
    expect(result).toEqual({ list: union, source: 'local', cloudRead: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['success', 'rejection'])('bounds ordinary saves and fences late %s without changing newer cache', async late => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = fakeStorage();
    let resolvePut, rejectPut, request, result;
    const fetchImpl = (url, options) => {
      request = options;
      return new Promise((resolve, reject) => { resolvePut = resolve; rejectPut = reject; });
    };
    const saving = saveSyncedList(CK, LK, [{ id: 'intent' }], { storage, fetchImpl }).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(14999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
    await saving;
    expect(request.signal.aborted).toBe(true);
    expect(request.credentials).toBe('same-origin');
    expect(request.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(storage.getItem(LK))).toEqual([{ id: 'intent' }]);
    storage.setItem(LK, '[{"id":"newer"}]');
    if (late === 'success') resolvePut({ ok: true });
    else rejectPut(new Error('sensitive late error'));
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe(false);
    expect(storage.getItem(LK)).toBe('[{"id":"newer"}]');
    expect(warn.mock.calls).toEqual([['[app-state-sync] PUT failed', { category: 'timeout' }]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([true, false])('cleans normal GET/PUT timers for success=%s without later aborts', async ok => {
    vi.useFakeTimers();
    const requests = [];
    const storage = fakeStorage({ [LK]: '[{"id":"local"}]' });
    const fetchImpl = (url, options) => {
      requests.push(options);
      return { ok, json: async () => ({ value: [{ id: 'remote' }] }) };
    };
    const loaded = await loadSyncedList(CK, LK, { storage, fetchImpl });
    expect(loaded.cloudRead).toBe(ok);
    expect(vi.getTimerCount()).toBe(0);
    expect(await saveSyncedList(CK, LK, loaded.list, { storage, fetchImpl })).toBe(ok);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(30000);
    for (const request of requests) expect(request.signal.aborted).toBe(false);
  });
});

describe('deadline cancellation and rejection boundaries', () => {
  it.each(['missing', 'constructor throws', 'abort throws'])('still settles when AbortController is %s', async mode => {
    vi.useFakeTimers();
    vi.stubGlobal('AbortController', mode === 'missing' ? undefined : class {
      constructor() { if (mode === 'constructor throws') throw new Error('unavailable'); }
      abort() { throw new Error('abort unavailable'); }
    });
    let result;
    const loading = loadSyncedList(CK, LK, {
      storage: fakeStorage(), fetchImpl: () => new Promise(() => {}),
    }).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(15000);
    expect(result).toEqual({ list: [], source: 'local', cloudRead: false });
    await loading;
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['GET', 'JSON'])('observes late %s rejection without granting read permission', async phase => {
    vi.useFakeTimers();
    let rejectOld, result;
    const pending = new Promise((resolve, reject) => { rejectOld = reject; });
    const storage = fakeStorage();
    const loading = loadSyncedList(CK, LK, {
      storage,
      fetchImpl: () => phase === 'GET' ? pending : { ok: true, json: () => pending },
    }).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(15000);
    expect(result).toEqual({ list: [], source: 'local', cloudRead: false });
    await loading;
    rejectOld(new Error('late sensitive rejection'));
    await vi.advanceTimersByTimeAsync(0);
    expect(storage._dump()).toEqual({});
    expect(result.cloudRead).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives consolidation its own 15 seconds after a slow usable GET', async () => {
    vi.useFakeTimers();
    let resolveGet, putSignal, result;
    const storage = fakeStorage({ [LK]: '[{"id":"local"}]' });
    const loading = loadSyncedList(CK, LK, {
      storage,
      fetchImpl: (url, options) => options.method === 'PUT'
        ? (putSignal = options.signal, new Promise(() => {}))
        : new Promise(resolve => { resolveGet = resolve; }),
    }).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(10000);
    resolveGet({ ok: true, json: async () => ({ value: [{ id: 'remote' }] }) });
    await vi.advanceTimersByTimeAsync(14999);
    expect(result).toBeUndefined();
    expect(putSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ list: [{ id: 'local' }, { id: 'remote' }], source: 'local', cloudRead: true });
    await loading;
    expect(putSignal.aborted).toBe(true);
    expect(storage._dump()).toEqual({ [LK]: '[{"id":"local"}]' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['GET', 'JSON', 'PUT'])('clears the timer when %s rejects normally', async phase => {
    vi.useFakeTimers();
    let signal;
    const storage = fakeStorage();
    const fetchImpl = (url, options) => {
      signal = options.signal;
      if (phase === 'JSON') return { ok: true, json: async () => { throw new Error('invalid JSON'); } };
      throw new Error('offline');
    };
    const opts = { storage, fetchImpl };
    if (phase === 'PUT') expect(await saveSyncedList(CK, LK, [], opts)).toBe(false);
    else expect(await loadSyncedList(CK, LK, opts)).toEqual({ list: [], source: 'local', cloudRead: false });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(15000);
    expect(signal.aborted).toBe(false);
  });
});
