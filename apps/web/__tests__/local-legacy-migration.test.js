// __tests__/local-legacy-migration.test.js
// Design §3.7 "legacy 数据迁移": replay the unsuffixed outbox under the owner's
// verified session first, quarantine what still fails, and only then delete the
// unsuffixed caches and the legacy database. Never without a verified session.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Dexie from 'dexie';

import { DB_NAME, openLegacyDb, getDbForUser, _resetDbSingletonForTests } from '../lib/local/db.js';
import { dbName, durableStorageKey, setScope, _resetScopeForTests } from '../lib/local/scope.js';
import { _configureSessionScopeForTests } from '../lib/local/session-scope.js';
import { replay } from '../lib/local/outbox.js';
import { runLegacyMigration, listQuarantine, exportQuarantine, LEGACY_CACHE_KEYS, LEGACY_DURABLE_KEYS, META_KEY, CLAIM_KEY } from '../lib/local/legacy-migration.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

class MemoryStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

const request = (id) => ({ url: `/api/life/goals?id=${id}`, method: 'PATCH', headers: {}, body: JSON.stringify({ done: true }) });

async function seedLegacy({ outbox = [], goals = [] } = {}) {
  const legacy = openLegacyDb();
  await legacy.open();
  for (const row of outbox) await legacy.table('outbox').add({ entity: 'goals', op: 'patch', status: 'pending', attempts: 0, created_at: 't', updated_at: 't', ...row, dedupe_key: `goals:patch:${row.ref_id}:` });
  for (const g of goals) await legacy.table('goals').add(g);
  legacy.close();
}

let storage;
beforeEach(async () => {
  _resetDbSingletonForTests(); _resetScopeForTests();
  _configureSessionScopeForTests({ auth: null });
  storage = new MemoryStorage();
  vi.stubGlobal('localStorage', storage);
  await Dexie.delete(DB_NAME); await Dexie.delete(dbName(A)); await Dexie.delete(dbName(B));
});
afterEach(async () => { _resetDbSingletonForTests(); _configureSessionScopeForTests({}); vi.unstubAllGlobals(); });

describe('runLegacyMigration', () => {
  it('does nothing without a verified session', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    storage.setItem('humaner_notion_goals_cache', '{"data":[]}');
    expect(await runLegacyMigration({ userId: A, verified: false, replay })).toEqual({ status: 'unavailable', quarantined: 0, copied: 0 });
    expect(await runLegacyMigration({ userId: null, verified: true, replay })).toMatchObject({ status: 'unavailable' });
    expect(await Dexie.exists(DB_NAME)).toBe(true);
    expect(storage.getItem('humaner_notion_goals_cache')).toBe('{"data":[]}');
  });

  it('replays the legacy outbox under the verified session, then deletes legacy caches and database', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }, { ref_id: 'g2', request: request('g2'), status: 'in_flight' }], goals: [{ id: 'g1', text: 'old cache' }] });
    for (const k of LEGACY_CACHE_KEYS) storage.setItem(k, 'legacy');
    storage.setItem(LEGACY_DURABLE_KEYS[0], '{"version":1,"value":{"height":180}}');
    setScope({ userId: A, verified: true });
    const sent = [];
    const fetcher = vi.fn(async (url) => { sent.push(url); return { ok: true, status: 200 }; });
    const result = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) });
    expect(result).toEqual({ status: 'done', quarantined: 0, copied: 2 });
    expect(sent).toEqual(['/api/life/goals?id=g1', '/api/life/goals?id=g2']); // seq order preserved
    const db = getDbForUser(A);
    expect((await db.table('outbox').toArray()).map((r) => [r.status, r.user_id, r.legacy_seq])).toEqual([['synced', A, 1], ['synced', A, 2]]);
    expect(await Dexie.exists(DB_NAME)).toBe(false);
    for (const k of LEGACY_CACHE_KEYS) expect(storage.getItem(k)).toBeNull();
    // Device-only health data is moved, never deleted.
    expect(storage.getItem(LEGACY_DURABLE_KEYS[0])).toBeNull();
    expect(storage.getItem(durableStorageKey(LEGACY_DURABLE_KEYS[0], A))).toBe('{"version":1,"value":{"height":180}}');
    expect(await db.table('meta').get(META_KEY)).toMatchObject({ stage: 'done', copied: 2, quarantined: 0 });
    // Idempotent: a second run is a no-op.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: () => { throw new Error('must not replay'); } })).toMatchObject({ status: 'done' });
  });

  it('quarantines entries that exhaust their attempts and keeps them exportable; legacy is deleted only afterwards', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'ok', request: request('ok') }, { ref_id: 'bad', request: request('bad') }] });
    setScope({ userId: A, verified: true });
    const fetcher = vi.fn(async (url) => ({ ok: !url.includes('bad'), status: url.includes('bad') ? 500 : 200 }));
    const result = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) });
    expect(result).toEqual({ status: 'done', quarantined: 1, copied: 2 });
    const quarantine = await listQuarantine(A);
    expect(quarantine).toHaveLength(1);
    expect(quarantine[0]).toMatchObject({ ref_id: 'bad', status: 'dead', legacy_seq: 2, user_id: A });
    expect(await getDbForUser(A).table('outbox').filter((r) => r.ref_id === 'bad').count()).toBe(0);
    const exported = JSON.parse(await exportQuarantine(A));
    expect(exported).toMatchObject({ user_id: A, count: 1 });
    expect(exported.rows[0].request.url).toBe('/api/life/goals?id=bad');
    expect(await Dexie.exists(DB_NAME)).toBe(false);
  });

  it('defers (keeps legacy data) while offline and resumes without duplicating copied rows', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    storage.setItem('humaner_notion_goals_cache', 'legacy');
    setScope({ userId: A, verified: true });
    // Offline: no fetcher → nothing attempted → stop after copying.
    const first = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }) });
    expect(first).toEqual({ status: 'deferred', quarantined: 0, copied: 1 });
    expect(await Dexie.exists(DB_NAME)).toBe(true);
    expect(storage.getItem('humaner_notion_goals_cache')).toBe('legacy');
    expect(await getDbForUser(A).table('outbox').count()).toBe(1);
    // Next load, online.
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    const second = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) });
    expect(second).toEqual({ status: 'done', quarantined: 0, copied: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await getDbForUser(A).table('outbox').count()).toBe(1);
    expect(await Dexie.exists(DB_NAME)).toBe(false);
  });

  it('two tabs migrating at once copy each legacy entry exactly once', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }, { ref_id: 'g2', request: request('g2') }] });
    setScope({ userId: A, verified: true });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    const run = () => runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) });
    const [first, second] = await Promise.all([run(), run()]);
    expect([first.status, second.status].sort()).toEqual(['done', 'done']);
    const rows = await getDbForUser(A).table('outbox').toArray();
    expect(rows.map((r) => r.legacy_seq).sort()).toEqual([1, 2]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('moves device-only keys even when the copy checkpoint was already recorded', async () => {
    // A tab closed right after the `copied` journal row and before the durable move.
    setScope({ userId: A, verified: true });
    await getDbForUser(A).table('meta').put({ key: META_KEY, stage: 'copied', copied: 0 });
    storage.setItem(LEGACY_DURABLE_KEYS[1], '{"version":1,"value":{"steps":1}}');
    expect(await runLegacyMigration({ userId: A, verified: true, replay })).toMatchObject({ status: 'done' });
    expect(storage.getItem(LEGACY_DURABLE_KEYS[1])).toBeNull();
    expect(storage.getItem(durableStorageKey(LEGACY_DURABLE_KEYS[1], A))).toBe('{"version":1,"value":{"steps":1}}');
  });

  it('the legacy source is claimed by the first verified user; another account never adopts it', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    setScope({ userId: A, verified: true });
    // A's migration is deferred (offline) — the claim is already A's.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }) })).toMatchObject({ status: 'deferred' });
    expect(storage.getItem(CLAIM_KEY)).toBe(A);
    // B signs in to the same browser before A completes.
    setScope({ userId: B, verified: true });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await runLegacyMigration({ userId: B, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toEqual({ status: 'claimed-by-other', quarantined: 0, copied: 0 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await getDbForUser(B).table('outbox').count()).toBe(0);
    expect(await Dexie.exists(DB_NAME)).toBe(true);
    // A returns online and finishes.
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', copied: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('a transport failure (fetch rejects) defers instead of quarantining, without spending the retry budget', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    setScope({ userId: A, verified: true });
    const offline = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const result = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: offline }) });
    expect(result).toEqual({ status: 'deferred', quarantined: 0, copied: 1 });
    expect(offline).toHaveBeenCalledTimes(1);
    const [row] = await getDbForUser(A).table('outbox').toArray();
    expect(row).toMatchObject({ status: 'pending', attempts: 0, last_error: null });
    expect(await Dexie.exists(DB_NAME)).toBe(true);
    expect(await listQuarantine(A)).toEqual([]);
    // Back online: completes normally.
    const online = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: online }) })).toEqual({ status: 'done', quarantined: 0, copied: 1 });
    expect(online).toHaveBeenCalledTimes(1);
  });

  it('with nothing legacy present marks itself done without replaying', async () => {
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: () => { throw new Error('no'); } })).toEqual({ status: 'none', quarantined: 0, copied: 0 });
  });
});
