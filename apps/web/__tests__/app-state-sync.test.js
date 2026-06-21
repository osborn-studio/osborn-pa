// __tests__/app-state-sync.test.js
// The cloud-backed list sync (要事矩阵 / milestones) — the migration logic
// is safety-critical (must never lose the user's items), so it's tested
// thoroughly with injected fetch + storage.

import { describe, it, expect, beforeEach } from 'vitest';
import { unionById, loadSyncedList, saveSyncedList } from '../lib/app-state-sync.js';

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
