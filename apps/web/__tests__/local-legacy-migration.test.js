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
  // Legacy rows predate the upgrade: an old (but valid) timestamp by default.
  for (const row of outbox) await legacy.table('outbox').add({ entity: 'goals', op: 'patch', status: 'pending', attempts: 0, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', dedupe_key: `goals:patch:${row.ref_id}:`, ...row });
  for (const g of goals) await legacy.table('goals').add(g);
  legacy.close();
}

/** The legacy database is kept as an emptied shell (see legacy-migration.js step 4): what matters is that its outbox is drained and its caches cleared. */
async function legacyOutboxCount() {
  if (!(await Dexie.exists(DB_NAME))) return 0;
  const legacy = openLegacyDb(); await legacy.open();
  try { return await legacy.table('outbox').count(); } finally { legacy.close(); }
}
async function legacyCacheRows() {
  const legacy = openLegacyDb(); await legacy.open();
  try { return (await legacy.table('goals').count()) + (await legacy.table('knowledge').count()) + (await legacy.table('schedule').count()); } finally { legacy.close(); }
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
    expect(await legacyOutboxCount()).toBe(0);
    expect(await legacyCacheRows()).toBe(0); // the legacy goals cache is cleared; the shell stays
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
    expect(await legacyOutboxCount()).toBe(0);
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
    expect(await legacyOutboxCount()).toBe(0);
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

  it('a mixed round keeps the budget of the transport-failed entry while a server refusal counts', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'server', request: request('server') }, { ref_id: 'net', request: request('net') }] });
    setScope({ userId: A, verified: true });
    const mixed = vi.fn(async (url) => { if (url.includes('net')) throw new TypeError('Failed to fetch'); return { ok: false, status: 500 }; });
    const result = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: mixed }) });
    expect(result).toMatchObject({ status: 'deferred', copied: 2 });
    const rows = await getDbForUser(A).table('outbox').toArray();
    expect(rows.find((r) => r.ref_id === 'server')).toMatchObject({ status: 'dead', attempts: 3 });
    expect(rows.find((r) => r.ref_id === 'net')).toMatchObject({ status: 'pending', attempts: 0, last_error: null });
    expect(await listQuarantine(A)).toEqual([]); // nothing quarantined while the transport is down
    // Online again: the network-failed entry is sent; the refused one is quarantined.
    const online = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: online }) })).toEqual({ status: 'done', quarantined: 1, copied: 2 });
    expect(online.mock.calls.map(([url]) => url)).toEqual(['/api/life/goals?id=net']);
    expect((await listQuarantine(A)).map((r) => r.ref_id)).toEqual(['server']);
  });

  it('a knowledge chain blocked behind a dead predecessor is quarantined in order instead of deferring forever', async () => {
    const bridge = (status, seqHint) => ({ entity: 'knowledge', op: 'event', ref_id: 'item-1', status, attempts: status === 'dead' ? 3 : 0, dedupe_key: `knowledge:event:item-1:${seqHint}`, request: { url: '/api/knowledge-read', method: 'POST', headers: {}, body: JSON.stringify({ id: 'item-1', event_id: seqHint, expected_revision: seqHint }) } });
    await seedLegacy({ outbox: [bridge('dead', 1), bridge('pending', 2)] });
    setScope({ userId: A, verified: true });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    const result = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) });
    expect(result).toEqual({ status: 'done', quarantined: 2, copied: 2 });
    expect(fetcher).not.toHaveBeenCalled(); // the successor was never sent out of order
    const quarantine = await listQuarantine(A);
    expect(quarantine.map((r) => [r.legacy_seq, r.status, !!r.barrier_kept_in_queue])).toEqual([[1, 'dead', true], [2, 'dead', true]]);
    // Unresolved bridge events stay in the queue as ordering barriers (exported, dead, retryable).
    expect((await getDbForUser(A).table('outbox').toArray()).map((r) => [r.legacy_seq, r.status]).sort()).toEqual([[1, 'dead'], [2, 'dead']]);
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('Reader chains follow replay\'s rule: an ambiguous dead predecessor blocks, a rejected one does not', async () => {
    const reader = (status, n, extra = {}) => ({ entity: 'knowledge', op: 'patch', ref_id: 'item-r', status, attempts: status === 'dead' ? 3 : 0, dedupe_key: `knowledge:patch:item-r:read${n}`, request: { url: '/api/knowledge-read', method: 'POST', headers: {}, body: JSON.stringify({ id: 'item-r', status: 'read', event_uuid: `u${n}` }) }, ...extra });
    // Chain 1 (blocked): ambiguous dead → pending.  Chain 2 (free): rejected dead → pending, different item.
    const rejected = (status, n) => ({ ...reader(status, n, { knowledge_rejected: true, knowledge_ambiguous: false }), ref_id: 'item-x', dedupe_key: `knowledge:patch:item-x:read${n}`, request: { url: '/api/knowledge-read', method: 'POST', headers: {}, body: JSON.stringify({ id: 'item-x', status: 'read', event_uuid: `x${n}` }) } });
    await seedLegacy({ outbox: [reader('dead', 1, { knowledge_ambiguous: true }), reader('pending', 2), rejected('dead', 3), { ...rejected('pending', 4), knowledge_rejected: false }] });
    setScope({ userId: A, verified: true });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    const result = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) });
    expect(result).toEqual({ status: 'done', quarantined: 3, copied: 4 });
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(init.body).id)).toEqual(['item-x']); // only the free successor was sent
    expect((await listQuarantine(A)).map((r) => r.legacy_seq).sort()).toEqual([1, 2, 3]);
  });

  it('imported legacy mutations replay before changes already queued in the user\'s namespace', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ done: true, origin: 'legacy' }) } }] });
    // Under a provisional (offline) session the user already edited g1 again before verification.
    setScope({ userId: A, verified: false });
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { done: false, origin: 'newer' } } });
    setScope({ userId: A, verified: true });
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', copied: 1 });
    await replay({ fetcher }); // the user's own edit goes out with ordinary replay (LocalScopeBoot flushes after a done migration)
    expect(sent).toEqual(['legacy', 'newer']); // the older change never overwrites the newer one
    const rows = (await getDbForUser(A).table('outbox').toArray()).sort((a, b) => a.seq - b.seq);
    expect(rows.map((r) => [r.seq < 0, !!r.legacy_migrated, r.status])).toEqual([[true, true, 'synced'], [false, false, 'synced']]);
  });

  it('an interrupted in-flight Reader request is migrated as in_flight so replay recovers it as ambiguous', async () => {
    const reader = { entity: 'knowledge', op: 'patch', ref_id: 'item-r', status: 'in_flight', attempts: 1, dedupe_key: 'knowledge:patch:item-r:read', request: { url: '/api/knowledge-read', method: 'POST', headers: {}, body: JSON.stringify({ id: 'item-r', status: 'read', event_uuid: 'u1' }) } };
    await seedLegacy({ outbox: [reader] });
    setScope({ userId: A, verified: true });
    // Offline copy first: the row keeps its in_flight status.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }) })).toMatchObject({ status: 'deferred' });
    expect((await getDbForUser(A).table('outbox').toArray())[0]).toMatchObject({ status: 'in_flight', legacy_seq: 1 });
    // Online: the server now says the request is terminally rejected — but delivery of the original
    // attempt is unresolved, so the row is ambiguous (not definitively rejected) and cannot be discarded.
    const fetcher = vi.fn(async () => ({ ok: false, status: 409, json: async () => ({ error: 'STALE_REVISION' }) }));
    await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) });
    const quarantined = await listQuarantine(A);
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0]).toMatchObject({ knowledge_attempted: true, knowledge_ambiguous: true, knowledge_rejected: false });
  });

  it('ordinary replay waits until the legacy outbox has been copied, so older mutations are sent first', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ origin: 'legacy' }) } }] });
    setScope({ userId: A, verified: false }); // offline, provisional: the user keeps editing
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'newer' } } });
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    // Reconnect: OutboxReplay fires before verification/migration — nothing may be sent yet.
    const first = await replay({ fetcher });
    expect(first.attempted).toBe(0); expect(first.deferred_legacy).toBeTruthy();
    setScope({ userId: A, verified: true });
    const second = await replay({ fetcher });
    expect(second.attempted).toBe(0); expect(second.deferred_legacy).toBeTruthy();
    expect(sent).toEqual([]);
    // The migration copies and replays the import; afterwards ordinary replay is free and sends the user's edit.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', copied: 1 });
    expect(sent).toEqual(['legacy']);
    expect(await replay({ fetcher })).toMatchObject({ attempted: 1, synced: 1 });
    expect(sent).toEqual(['legacy', 'newer']);
  });

  it('ordinary replay is not held up by legacy data another account has claimed', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    storage.setItem(CLAIM_KEY, B);
    setScope({ userId: A, verified: true });
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g2', request: { url: '/api/life/goals?id=g2', method: 'PATCH', headers: {}, body: {} } });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await replay({ fetcher })).toMatchObject({ attempted: 1, synced: 1 });
  });

  it('never discards a legacy health slot the user already overwrote offline: it is kept for recovery and merged', async () => {
    const { mergeEnvelopes } = await import('../lib/local/legacy-migration.js');
    setScope({ userId: A, verified: true });
    const legacy = JSON.stringify({ version: 1, value: { nutrition: { kcal: 1800 }, updatedAt: 'old' } });
    storage.setItem(LEGACY_DURABLE_KEYS[1], legacy); // signals
    storage.setItem(durableStorageKey(LEGACY_DURABLE_KEYS[1], A), JSON.stringify({ version: 1, value: { sleep: 7, updatedAt: 'new' } })); // saved offline before verification
    expect(await runLegacyMigration({ userId: A, verified: true, replay })).toMatchObject({ status: 'done' });
    expect(storage.getItem(LEGACY_DURABLE_KEYS[1])).toBeNull();
    expect(JSON.parse(storage.getItem(durableStorageKey(LEGACY_DURABLE_KEYS[1], A)))).toEqual({ version: 1, value: { nutrition: { kcal: 1800 }, sleep: 7, updatedAt: 'new' } });
    expect(storage.getItem(durableStorageKey(`${LEGACY_DURABLE_KEYS[1]}:conflict`, A))).toBe(legacy);
    expect(mergeEnvelopes('{"version":1,"value":[1]}', legacy)).toBeNull(); // unmergeable shapes keep the newer value as is
    // A conflict key is durable: sign-out never clears it.
    const { clearUserCaches } = await import('../lib/local/scope.js');
    clearUserCaches(A, { storages: [storage] });
    expect(storage.getItem(durableStorageKey(`${LEGACY_DURABLE_KEYS[1]}:conflict`, A))).toBe(legacy);
  });

  it('a new edit merges into the newest matching row, never into an imported legacy row ahead of it', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ done: true, origin: 'legacy' }) } }] });
    setScope({ userId: A, verified: false });
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { done: false, origin: 'scoped' } } });
    setScope({ userId: A, verified: true });
    // Copied but deferred (offline): both rows now share the dedupe key, legacy at a negative seq.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }) })).toMatchObject({ status: 'deferred', copied: 1 });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { done: false, origin: 'latest' } } });
    const rows = (await getDbForUser(A).table('outbox').toArray()).sort((a, b) => a.seq - b.seq);
    expect(rows.map((r) => [r.seq < 0, JSON.parse(r.request.body).origin])).toEqual([[true, 'legacy'], [false, 'latest']]);
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    await replay({ fetcher });
    expect(sent).toEqual(['legacy', 'latest']); // the latest intent reaches the server last
  });

  it('an unresolved legacy Reader row with a newer non-legacy successor stays as the ordering barrier', async () => {
    const legacyReader = { entity: 'knowledge', op: 'patch', ref_id: 'item-r', status: 'dead', attempts: 3, knowledge_attempted: true, knowledge_ambiguous: true, dedupe_key: 'knowledge:patch:item-r:read', request: { url: '/api/knowledge-read', method: 'POST', headers: {}, body: JSON.stringify({ id: 'item-r', status: 'read', event_uuid: 'u1' }) } };
    await seedLegacy({ outbox: [legacyReader] });
    setScope({ userId: A, verified: true });
    // A newer Reader change for the same item queued in the new namespace (before migration).
    await getDbForUser(A).table('outbox').add({ entity: 'knowledge', op: 'patch', ref_id: 'item-r', user_id: A, status: 'pending', attempts: 0, dedupe_key: 'knowledge:patch:item-r:star', created_at: 't', updated_at: 't', request: { url: '/api/knowledge-read', method: 'POST', headers: {}, body: JSON.stringify({ id: 'item-r', status: 'star', event_uuid: 'u2' }) } });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    const result = await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) });
    expect(result).toMatchObject({ status: 'done', quarantined: 1, copied: 1 });
    expect(fetcher).not.toHaveBeenCalled(); // the newer mutation never overtakes the unresolved one
    const rows = await getDbForUser(A).table('outbox').toArray();
    expect(rows.find((r) => r.legacy_migrated)).toMatchObject({ status: 'dead', knowledge_ambiguous: true, legacy_barrier_exported: true });
    expect(rows.find((r) => !r.legacy_migrated)).toMatchObject({ status: 'pending' });
    expect((await listQuarantine(A)).map((r) => !!r.barrier_kept_in_queue)).toEqual([true]); // exported, but kept in the queue
  });

  it('a full or unavailable localStorage never wedges the queue: the claim falls back to the legacy database', async () => {
    const { claimLegacySourceInDb } = await import('../lib/local/legacy-migration.js');
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    const full = new MemoryStorage(); full.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); };
    vi.stubGlobal('localStorage', full);
    setScope({ userId: A, verified: true });
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g2', request: { url: '/api/life/goals?id=g2', method: 'PATCH', headers: {}, body: {} } });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200 }));
    // Before the copy the gate holds (the claim lives in the legacy database now)...
    expect((await replay({ fetcher })).deferred_legacy).toBeTruthy();
    // ...the migration proceeds with the IndexedDB claim and completes...
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', copied: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    // ...and ordinary replay is free afterwards (sends the user's own edit).
    expect(await replay({ fetcher })).toMatchObject({ attempted: 1, synced: 1 });
    expect(await replay({ fetcher })).toEqual({ attempted: 0, synced: 0, failed: 0, dead: 0 });
    // Another account cannot adopt a source claimed in the legacy database either (A's migration of
    // a legacy source still pending; the claim row lives in that database).
    await seedLegacy({ outbox: [{ ref_id: 'g3', request: request('g3') }] });
    expect(await claimLegacySourceInDb(A)).toBe(true);
    expect(await claimLegacySourceInDb(B)).toBe(false);
    setScope({ userId: B, verified: true });
    expect(await runLegacyMigration({ userId: B, verified: true, replay })).toEqual({ status: 'claimed-by-other', quarantined: 0, copied: 0 });
    expect((await replay({ fetcher })).deferred_legacy).toBeUndefined(); // B's queue is not held by A's legacy data
  });

  it('a localStorage claim is never minted for an account the legacy database says is not the owner', async () => {
    const { resolveLegacyClaim, adoptLegacyDurableKeys } = await import('../lib/local/legacy-migration.js');
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    // A migrated while localStorage was unavailable: ownership lives in the legacy database only.
    vi.stubGlobal('localStorage', null);
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }), storage: null })).toMatchObject({ status: 'deferred', copied: 1 });
    // localStorage recovers before B signs in.
    vi.stubGlobal('localStorage', storage);
    storage.setItem(LEGACY_DURABLE_KEYS[0], 'A-health');
    expect(await resolveLegacyClaim(B, storage)).toBe(false);
    expect(storage.getItem(CLAIM_KEY)).toBeNull();
    expect(await adoptLegacyDurableKeys(B, storage)).toBe(0);
    expect(storage.getItem(LEGACY_DURABLE_KEYS[0])).toBe('A-health');
    setScope({ userId: B, verified: true });
    expect(await runLegacyMigration({ userId: B, verified: true, replay })).toEqual({ status: 'claimed-by-other', quarantined: 0, copied: 0 });
    expect(await getDbForUser(B).table('outbox').count()).toBe(0);
    // A returns: both stores now name A.
    expect(await resolveLegacyClaim(A, storage)).toBe(true);
    expect(storage.getItem(CLAIM_KEY)).toBe(A);
    expect(await adoptLegacyDurableKeys(A, storage)).toBe(1);
  });

  it('a newer mutation of the same record waits while its legacy predecessor retries', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ done: true, origin: 'legacy' }) } }] });
    setScope({ userId: A, verified: false });
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { done: false, origin: 'newer' } } });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g2', request: { url: '/api/life/goals?id=g2', method: 'PATCH', headers: {}, body: { origin: 'other-record' } } });
    setScope({ userId: A, verified: true });
    const sent = [];
    let legacyAttempts = 0;
    const fetcher = vi.fn(async (url, init) => {
      const body = JSON.parse(init.body); sent.push(body.origin);
      if (body.origin === 'legacy' && ++legacyAttempts === 1) return { ok: false, status: 500 }; // first try fails
      return { ok: true, status: 200 };
    });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', copied: 1 });
    expect(sent).toEqual(['legacy', 'legacy']); // only the import is retried by the migration
    await replay({ fetcher });
    expect(sent).toEqual(['legacy', 'legacy', 'newer', 'other-record']); // the user's rows in enqueue order; g1's newer change never precedes its legacy retry
    expect(sent.indexOf('newer')).toBeGreaterThan(sent.lastIndexOf('legacy'));
  });

  it('mutations an old tab writes after the snapshot are imported, never lost; rows already copied are gone from its view', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ origin: 'first' }) } }, { ref_id: 'g2', request: { ...request('g2'), body: JSON.stringify({ origin: 'second' }) } }] });
    setScope({ userId: A, verified: true });
    // Copy, then deferred (offline).
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }) })).toMatchObject({ status: 'deferred', copied: 2 });
    // The copied rows were drained from the source; an old tab sees only what it writes now.
    expect(await legacyOutboxCount()).toBe(0);
    const legacy = openLegacyDb(); await legacy.open();
    await legacy.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g3', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:g3:', created_at: 't', updated_at: 't', request: { ...request('g3'), body: JSON.stringify({ origin: 'late' }) } });
    expect(await legacy.table('outbox').update(2, { status: 'synced' })).toBe(0); // nothing to mark: already ours
    legacy.close();
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    // Online: the reconcile before replay imports g3 after the first batch; everything goes out in order.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    expect(sent).toEqual(['first', 'second', 'late']);
    const rows = (await getDbForUser(A).table('outbox').toArray()).sort((a, b) => a.seq - b.seq);
    expect(rows.map((r) => [JSON.parse(r.request.body).origin, r.status, !!r.legacy_late])).toEqual([['first', 'synced', false], ['second', 'synced', false], ['late', 'synced', true]]);
    expect(rows[2].seq).toBeGreaterThan(-1); expect(rows[2].seq).toBeLessThan(0);
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('a legacy database re-created by an old tab after completion is imported again', async () => {
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay })).toEqual({ status: 'none', quarantined: 0, copied: 0 });
    await seedLegacy({ outbox: [{ ref_id: 'g9', request: { ...request('g9'), body: JSON.stringify({ origin: 'reborn' }) } }] });
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    expect(sent).toEqual(['reborn']);
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('an old tab\'s later edit of a copied record arrives as a new row and is sent after it; successive late batches get unique keys', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ origin: 'v1' }) } }] });
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }) })).toMatchObject({ status: 'deferred', copied: 1 });
    // Old tab: its dedupe finds no pending row for g1 any more (drained), so a later edit is a NEW row; then it adds more, one run at a time.
    let legacy = openLegacyDb(); await legacy.open();
    await legacy.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g2', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:g2:', created_at: 't', updated_at: 't', request: { ...request('g2'), body: JSON.stringify({ origin: 'late-1' }) } });
    await legacy.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g1', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:g1:', created_at: 't', updated_at: 't', request: { ...request('g1'), body: JSON.stringify({ origin: 'v2' }) } });
    legacy.close();
    // Still offline: reconcile runs, nothing sent.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }) })).toMatchObject({ status: 'deferred' });
    legacy = openLegacyDb(); await legacy.open();
    await legacy.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g3', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:g3:', created_at: 't', updated_at: 't', request: { ...request('g3'), body: JSON.stringify({ origin: 'late-2' }) } });
    legacy.close();
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    expect(sent).toEqual(['v1', 'late-1', 'v2', 'late-2']); // original first, then the later edits in arrival order
    expect(sent.lastIndexOf('v2')).toBeGreaterThan(sent.indexOf('v1')); // the newer edit of g1 reaches the server last
    const seqs = (await getDbForUser(A).table('outbox').toArray()).map((r) => r.seq).sort((a, b) => a - b);
    expect(new Set(seqs).size).toBe(4);
    expect(seqs.every((s) => s < 0)).toBe(true);
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('rows an old tab writes into the shell after completion are imported on the next verified load', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ origin: 'gen1' }) } }] });
    setScope({ userId: A, verified: true });
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', copied: 1 });
    // An old tab writes into the kept shell after the migration finished.
    await seedLegacy({ outbox: [{ ref_id: 'g7', request: { ...request('g7'), body: JSON.stringify({ origin: 'gen2' }) } }] });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    expect(sent).toEqual(['gen1', 'gen2']);
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('synced imported receipts survive garbage collection until the legacy source is gone', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }, { ref_id: 'g2', request: request('g2') }] });
    setScope({ userId: A, verified: true });
    // g1 succeeds, g2 keeps failing with a network error (deferred); then 31 minutes pass.
    const flaky = vi.fn(async (url) => { if (url.includes('g2')) throw new TypeError('Failed to fetch'); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: flaky }) })).toMatchObject({ status: 'deferred' });
    const { gcSynced } = await import('../lib/local/outbox.js');
    await gcSynced(Date.now() + 31 * 60_000);
    expect((await getDbForUser(A).table('outbox').toArray()).map((r) => [r.ref_id, r.status]).sort()).toEqual([['g1', 'synced'], ['g2', 'pending']]);
    // Back online: g1 is NOT replayed again (its receipt was kept), g2 goes out, legacy deleted.
    const sent = [];
    const ok = vi.fn(async (url) => { sent.push(url); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: ok }) })).toMatchObject({ status: 'done' });
    expect(sent).toEqual(['/api/life/goals?id=g2']);
    // Once done, ordinary GC reclaims the receipts.
    await gcSynced(Date.now() + 31 * 60_000);
    expect(await getDbForUser(A).table('outbox').count()).toBe(0);
  });

  it('a post-import edit is a separate entry, so an old tab\'s receipt for the legacy request cannot swallow it', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ origin: 'legacy' }) } }] });
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }) })).toMatchObject({ status: 'deferred', copied: 1 });
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'newer' } } });
    const rows = (await getDbForUser(A).table('outbox').toArray()).sort((a, b) => a.seq - b.seq);
    expect(rows.map((r) => [r.seq < 0, JSON.parse(r.request.body).origin])).toEqual([[true, 'legacy'], [false, 'newer']]); // not merged into the import
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    await replay({ fetcher });
    expect(sent).toEqual(['legacy', 'newer']); // the import first, the user's own later edit last — never merged into it
  });

  it('a tab still running the pre-upgrade bundle keeps working against the shell, and what it writes is never lost', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    const oldTab = openLegacyDb(); await oldTab.open(); // a pre-upgrade bundle holding the database open
    setScope({ userId: A, verified: true });
    const sent = [];
    const fetcher = vi.fn(async (url) => { sent.push(url); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', copied: 1 });
    expect(sent).toEqual(['/api/life/goals?id=g1']);
    // The old tab acknowledges a new mutation right after we finished (the database is still there).
    await oldTab.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g2', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:g2:', created_at: 't', updated_at: 't', request: request('g2') });
    oldTab.close();
    // Next verified load: imported and sent; nothing was deleted uncopied.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    expect(sent).toEqual(['/api/life/goals?id=g1', '/api/life/goals?id=g2']);
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('a row an old tab updates in place between the snapshot and the drain is not deleted; its newer payload wins', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ origin: 'v1' }) } }, { ref_id: 'g2', request: request('g2') }] });
    setScope({ userId: A, verified: true });
    const oldTabEdit = async () => { const l = openLegacyDb(); await l.open(); await l.table('outbox').update(1, { request: { ...request('g1'), body: JSON.stringify({ origin: 'v2' }) }, updated_at: 'later' }); l.close(); };
    // Offline copy; the old tab merges a newer edit into seq 1 right after our snapshot.
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }), _afterCopy: oldTabEdit })).toMatchObject({ status: 'deferred', copied: 2 });
    // The drain skipped the changed seq 1; the reconcile that follows adopted its newer payload into our copy and only then drained it.
    expect(await legacyOutboxCount()).toBe(0);
    expect((await getDbForUser(A).table('outbox').toArray()).map((r) => JSON.parse(r.request.body).origin).filter(Boolean)).toEqual(['v2']);
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    expect(sent.filter((o) => o)).toEqual(['v2']); // the stale v1 was never sent
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('accelerated migration retries touch imported rows only; the user\'s own queued edits keep their backoff', async () => {
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    setScope({ userId: A, verified: true });
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g9', request: { url: '/api/life/goals?id=g9', method: 'PATCH', headers: {}, body: {} } });
    const unavailable = vi.fn(async () => ({ ok: false, status: 503 }));
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: unavailable }) })).toMatchObject({ status: 'done', quarantined: 1 });
    expect(unavailable.mock.calls.map(([url]) => url)).toEqual(['/api/life/goals?id=g1', '/api/life/goals?id=g1', '/api/life/goals?id=g1']); // g9 never tried here
    const own = (await getDbForUser(A).table('outbox').toArray()).find((r) => r.ref_id === 'g9');
    expect(own).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('after completion, ordinary replay imports what an old tab queued in the shell before sending newer edits', async () => {
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay })).toEqual({ status: 'none', quarantined: 0, copied: 0 });
    // Old tab: an older change to g1 lands in the shell. User (new bundle): a newer change to g1.
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: { ...request('g1'), body: JSON.stringify({ done: true, origin: 'legacy' }) } }] });
    const { enqueue } = await import('../lib/local/outbox.js');
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { done: false, origin: 'newer' } } });
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    await replay({ fetcher }); // no LocalScopeBoot run in between: replay itself imports first
    expect(sent).toEqual(['legacy', 'newer']);
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('a copy that lost the race to another tab drains nothing: a row only it saw is imported by the winner\'s reconcile', async () => {
    // Tab 1 already copied g1 (journal + copy present); an old tab then added g2; tab 2 now runs its own copy with the larger snapshot.
    await seedLegacy({ outbox: [{ ref_id: 'g1', request: request('g1') }] });
    setScope({ userId: A, verified: true });
    const db = getDbForUser(A);
    await db.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g1', user_id: A, status: 'pending', attempts: 0, seq: -1, legacy_seq: 1, legacy_generation: 'g', legacy_body: JSON.stringify({ done: true }), legacy_migrated: true, dedupe_key: 'goals:patch:g1:', request: request('g1') });
    await db.table('meta').put({ key: META_KEY, stage: 'copied', copied: 1, legacy_generation: 'g' });
    const legacy = openLegacyDb(); await legacy.open();
    await legacy.table('sync_state').put({ entity: 'legacy_claim', user_id: A, generation: 'g' });
    await legacy.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g2', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:g2:', created_at: 't', updated_at: 't', request: request('g2') });
    legacy.close();
    const { _copyLegacyOutboxForTests } = await import('../lib/local/legacy-migration.js');
    expect(await _copyLegacyOutboxForTests(db, A)).toBe(0); // lost: nothing copied by this tab...
    expect(await legacyOutboxCount()).toBe(2); // ...and nothing drained (g1 and g2 still in the source)
    const sent = [];
    const fetcher = vi.fn(async (url) => { sent.push(url); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    expect(sent).toEqual(['/api/life/goals?id=g1', '/api/life/goals?id=g2']); // g2 was never lost
    expect(await legacyOutboxCount()).toBe(0);
  });

  it('a late legacy edit newer than a scoped one replays after it; an older one before it (order by created_at across both queues)', async () => {
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay })).toEqual({ status: 'none', quarantined: 0, copied: 0 });
    const { enqueue } = await import('../lib/local/outbox.js');
    const t = (ms) => new Date(Date.UTC(2026, 9, 9, 12, 0, 0, ms)).toISOString();
    // Old tab: an edit at t0 (older). New tab: an edit at t1. Old tab: an edit at t2 (newest) — all on g1.
    const legacy = openLegacyDb(); await legacy.open();
    await legacy.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g1', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:g1:a', created_at: t(0), updated_at: t(0), request: { ...request('g1'), body: JSON.stringify({ origin: 'old-first' }) } });
    legacy.close();
    vi.useFakeTimers({ now: Date.parse(t(1000)), toFake: ['Date'] });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'new-middle' } } });
    vi.useRealTimers();
    const legacy2 = openLegacyDb(); await legacy2.open();
    await legacy2.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g1', status: 'pending', attempts: 0, dedupe_key: 'goals:patch:g1:b', created_at: t(2000), updated_at: t(2000), request: { ...request('g1'), body: JSON.stringify({ origin: 'old-last' }) } });
    legacy2.close();
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    await replay({ fetcher });
    expect(sent).toEqual(['old-first', 'new-middle', 'old-last']); // the latest intent reaches the server last
  });

  it('coalesced edits are ordered by their last intent, not their creation time, in both queues', async () => {
    const { intentStampOf } = await import('../lib/local/legacy-migration.js');
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay })).toEqual({ status: 'none', quarantined: 0, copied: 0 });
    const { enqueue } = await import('../lib/local/outbox.js');
    const t = (ms) => new Date(Date.UTC(2026, 9, 9, 12, 0, 0, ms)).toISOString();
    // New tab: g1 created at t1, then edited (coalesced into the same row) at t3.
    vi.useFakeTimers({ now: Date.parse(t(1000)), toFake: ['Date'] });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'new-t1' } } });
    vi.setSystemTime(Date.parse(t(3000)));
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'new-t3' } } });
    vi.useRealTimers();
    const scoped = (await getDbForUser(A).table('outbox').toArray())[0];
    expect(scoped.created_at).toBe(t(1000)); expect(scoped.intent_at).toBe(t(3000)); expect(intentStampOf(scoped)).toBe(Date.parse(t(3000)));
    // Old tab: g1 edited at t2 — created at t0 but coalesced at t2 (no attempt since: last_attempt_at null).
    const legacy = openLegacyDb(); await legacy.open();
    await legacy.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g1', status: 'pending', attempts: 0, last_attempt_at: null, dedupe_key: 'goals:patch:g1:', created_at: t(0), updated_at: t(2000), request: { ...request('g1'), body: JSON.stringify({ origin: 'old-t2' }) } });
    legacy.close();
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    await replay({ fetcher });
    expect(sent).toEqual(['old-t2', 'new-t3']); // the t3 intent is sent last although its row was created at t1
    // A legacy row retried since its last merge falls back to created_at (conservative).
    expect(intentStampOf({ created_at: t(0), updated_at: t(5000), last_attempt_at: t(5000) })).toBe(Date.parse(t(0)));
  });

  it('a copied row whose source payload changed is re-placed by its new intent, not updated at its old position', async () => {
    const t = (ms) => new Date(Date.UTC(2026, 9, 9, 12, 0, 0, ms)).toISOString();
    await seedLegacy({ outbox: [{ ref_id: 'g1', created_at: t(0), updated_at: t(0), request: { ...request('g1'), body: JSON.stringify({ origin: 'old-t0' }) } }] });
    setScope({ userId: A, verified: true });
    // Copy, with the old tab updating the row in place right after the snapshot (so it is not drained)…
    const oldTabEdit = async () => { const l = openLegacyDb(); await l.open(); await l.table('outbox').update(1, { request: { ...request('g1'), body: JSON.stringify({ origin: 'old-t2' }) }, updated_at: t(2000), last_attempt_at: null }); l.close(); };
    // …while the new bundle had queued its own edit at t1 before that.
    const { enqueue } = await import('../lib/local/outbox.js');
    vi.useFakeTimers({ now: Date.parse(t(1000)), toFake: ['Date'] });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'new-t1' } } });
    vi.useRealTimers();
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher: null }), _afterCopy: oldTabEdit })).toMatchObject({ status: 'deferred' });
    const rows = (await getDbForUser(A).table('outbox').toArray()).sort((a, b) => a.seq - b.seq);
    expect(rows.map((r) => JSON.parse(r.request.body).origin)).toEqual(['new-t1', 'old-t2']); // re-placed after the t1 edit
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done' });
    await replay({ fetcher });
    expect(sent).toEqual(['new-t1', 'old-t2']); // the newest intent reaches the server last; old-t0 never sent
  });

  it('an edit after an intervening late import is appended, not merged into the earlier scoped row', async () => {
    const t = (ms) => new Date(Date.UTC(2026, 9, 9, 12, 0, 0, ms)).toISOString();
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay })).toEqual({ status: 'none', quarantined: 0, copied: 0 });
    const { enqueue } = await import('../lib/local/outbox.js');
    vi.useFakeTimers({ now: Date.parse(t(1000)), toFake: ['Date'] });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'first' } } });
    vi.useRealTimers();
    // Old tab: an edit at t2 → imported between (seq 1.5).
    const legacy = openLegacyDb(); await legacy.open();
    await legacy.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g1', status: 'pending', attempts: 0, last_attempt_at: null, dedupe_key: 'goals:patch:g1:', created_at: t(2000), updated_at: t(2000), request: { ...request('g1'), body: JSON.stringify({ origin: 'middle' }) } });
    legacy.close();
    const { importLateLegacyRows } = await import('../lib/local/legacy-migration.js');
    expect(await importLateLegacyRows(getDbForUser(A), A)).toBe(1);
    // New tab: a later edit at t3 — appended after the import, never merged into seq 1.
    vi.useFakeTimers({ now: Date.parse(t(3000)), toFake: ['Date'] });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'latest' } } });
    vi.useRealTimers();
    const rows = (await getDbForUser(A).table('outbox').toArray()).sort((a, b) => a.seq - b.seq);
    expect(rows.map((r) => JSON.parse(r.request.body).origin)).toEqual(['first', 'middle', 'latest']);
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    await replay({ fetcher });
    expect(sent).toEqual(['first', 'middle', 'latest']);
  });

  it('the initial copy is placed by intent too: a legacy edit newer than a provisional scoped edit replays after it', async () => {
    const t = (ms) => new Date(Date.UTC(2026, 9, 9, 12, 0, 0, ms)).toISOString();
    // Provisional (offline) session: the new bundle queues g1 at t1 before verification…
    setScope({ userId: A, verified: false });
    const { enqueue } = await import('../lib/local/outbox.js');
    vi.useFakeTimers({ now: Date.parse(t(1000)), toFake: ['Date'] });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'new-t1' } } });
    vi.useRealTimers();
    // …and an old tab edits g1 at t2 (and g2 at t0, older) before the first verified migration.
    await seedLegacy({ outbox: [{ ref_id: 'g2', created_at: t(0), updated_at: t(0), request: { ...request('g2'), body: JSON.stringify({ origin: 'old-t0' }) } }, { ref_id: 'g1', created_at: t(2000), updated_at: t(2000), request: { ...request('g1'), body: JSON.stringify({ origin: 'old-t2' }) } }] });
    setScope({ userId: A, verified: true });
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', copied: 2 });
    await replay({ fetcher });
    expect(sent).toEqual(['old-t0', 'new-t1', 'old-t2']); // chronological across both queues; the latest g1 intent last
  });

  it('an unresolved legacy Reader row stays as a barrier even with no successor yet: a later edit of the item waits', async () => {
    const legacyReader = { entity: 'knowledge', op: 'patch', ref_id: 'item-r', status: 'dead', attempts: 3, knowledge_attempted: true, knowledge_ambiguous: true, dedupe_key: 'knowledge:patch:item-r:read', request: { url: '/api/knowledge-read', method: 'POST', headers: {}, body: JSON.stringify({ id: 'item-r', status: 'read', event_uuid: 'u1' }) } };
    await seedLegacy({ outbox: [legacyReader] });
    setScope({ userId: A, verified: true });
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    expect(await runLegacyMigration({ userId: A, verified: true, replay: (opts) => replay({ ...opts, fetcher }) })).toMatchObject({ status: 'done', quarantined: 1 });
    expect((await getDbForUser(A).table('outbox').toArray()).map((r) => r.status)).toEqual(['dead']); // kept
    // Later, the user changes the same article's status: it must wait behind the unresolved delivery.
    const { enqueue, canDiscard } = await import('../lib/local/outbox.js');
    const { knowledgeReaderMutation } = await import('../lib/local/knowledge-reader-status.js');
    await enqueue(knowledgeReaderMutation('item-r', 'star', {}));
    await replay({ fetcher });
    expect(fetcher).not.toHaveBeenCalled();
    const barrier = (await getDbForUser(A).table('outbox').toArray()).find((r) => r.legacy_migrated);
    expect(canDiscard(barrier)).toBe(false); // the inspector refuses to discard an unresolved delivery
  });

  it('successive late imports after a scoped edit keep their own order', async () => {
    const t = (ms) => new Date(Date.UTC(2026, 9, 9, 12, 0, 0, ms)).toISOString();
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay })).toEqual({ status: 'none', quarantined: 0, copied: 0 });
    const { enqueue } = await import('../lib/local/outbox.js');
    vi.useFakeTimers({ now: Date.parse(t(1000)), toFake: ['Date'] });
    await enqueue({ entity: 'goals', op: 'patch', ref_id: 'g1', request: { url: '/api/life/goals?id=g1', method: 'PATCH', headers: {}, body: { origin: 'one' } } });
    vi.useRealTimers();
    const { importLateLegacyRows } = await import('../lib/local/legacy-migration.js');
    const oldTab = async (origin, ms) => { const l = openLegacyDb(); await l.open(); await l.table('outbox').add({ entity: 'goals', op: 'patch', ref_id: 'g1', status: 'pending', attempts: 0, last_attempt_at: null, dedupe_key: `goals:patch:g1:${origin}`, created_at: t(ms), updated_at: t(ms), request: { ...request('g1'), body: JSON.stringify({ origin }) } }); l.close(); };
    await oldTab('two', 2000); expect(await importLateLegacyRows(getDbForUser(A), A)).toBe(1);
    await oldTab('three', 3000); expect(await importLateLegacyRows(getDbForUser(A), A)).toBe(1);
    const rows = (await getDbForUser(A).table('outbox').toArray()).sort((a, b) => a.seq - b.seq);
    expect(rows.map((r) => JSON.parse(r.request.body).origin)).toEqual(['one', 'two', 'three']);
    expect(rows[1].seq).toBeGreaterThan(1); expect(rows[2].seq).toBeGreaterThan(rows[1].seq);
    const sent = [];
    const fetcher = vi.fn(async (url, init) => { sent.push(JSON.parse(init.body).origin); return { ok: true, status: 200 }; });
    await replay({ fetcher });
    expect(sent).toEqual(['one', 'two', 'three']);
  });

  it('with nothing legacy present marks itself done without replaying', async () => {
    setScope({ userId: A, verified: true });
    expect(await runLegacyMigration({ userId: A, verified: true, replay: () => { throw new Error('no'); } })).toEqual({ status: 'none', quarantined: 0, copied: 0 });
  });
});
