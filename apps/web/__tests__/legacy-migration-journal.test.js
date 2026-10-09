import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBObjectStore, IDBDatabase, IDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { webcrypto } from 'node:crypto';
import { createLegacyMigrationJournal, LegacyMigrationJournalError } from '../lib/local/legacy-migration-journal.js';
import { DB_NAME, DB_VERSION, STORES, openLegacyDb } from '../lib/local/db.js';

const SOURCE = 'osborn_pa_local_v1';
const JOURNAL = 'osborn_pa_legacy_migration_journal_v1';
// Independent native fixture, matching db.js (Dexie v1 is native version 10).
const TABLES = {
  knowledge: ['id', false, ['status', 'folder', 'created_at', 'updated_at', '_dirty']],
  goals: ['id', false, ['column', 'done', 'archived', 'updated_at', '_dirty']],
  schedule: ['id', false, ['date', 'timeStart', 'status', 'updated_at', '_dirty']],
  outbox: ['seq', true, ['entity', 'op', 'ref_id', 'status', 'attempts', 'last_attempt_at']],
  sync_state: ['entity', false, []],
};
let idb;
let journals;
const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = resolve;
  tx.onabort = () => reject(tx.error || new Error('aborted'));
});
const request = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
async function source(rows = {}, { version = 10, change } = {}) {
  const r = idb.open(SOURCE, version);
  r.onupgradeneeded = () => {
    for (const [name, [keyPath, autoIncrement, indexes]] of Object.entries(TABLES)) {
      const store = r.result.createObjectStore(name, { keyPath, autoIncrement });
      for (const name of indexes) store.createIndex(name, name);
    }
    change?.(r.result, r.transaction);
  };
  const db = await request(r);
  if (Object.keys(rows).length) {
    const tx = db.transaction(Object.keys(rows), 'readwrite');
    const complete = done(tx);
    for (const [table, values] of Object.entries(rows)) for (const value of values) tx.objectStore(table).put(value);
    await complete;
  }
  db.close();
}
function journal(options = {}) {
  const j = createLegacyMigrationJournal({ indexedDB: idb, crypto: webcrypto, ...options });
  journals.push(j);
  return j;
}
async function mutateJournal(digest, edit) {
  const db = await request(idb.open(JOURNAL));
  const tx = db.transaction('snapshots', 'readwrite');
  const complete = done(tx);
  const store = tx.objectStore('snapshots');
  const r = store.get(digest);
  r.onsuccess = () => store.put(edit(r.result));
  await complete;
  db.close();
}
async function journalCount() {
  const db = await request(idb.open(JOURNAL));
  const tx = db.transaction('snapshots');
  const complete = done(tx);
  const count = await request(tx.objectStore('snapshots').count());
  await complete;
  db.close();
  return count;
}
beforeEach(() => { idb = new IDBFactory(); journals = []; });
afterEach(() => { journals.forEach((j) => j.close()); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const uncertain = {
  owner: 'UNKNOWN', historyCertainty: 'UNKNOWN', applyReady: false,
  writerFence: false, backupAgainstOriginEviction: false,
};

it('captures the actual production legacy schema and refuses subsequent schema drift', async () => {
  const dependencies = { ...Dexie.dependencies };
  vi.stubGlobal('indexedDB', idb);
  Object.assign(Dexie.dependencies, { indexedDB: idb, IDBKeyRange });
  let db;
  try {
    // Real production builder of the unsuffixed single-owner database (the
    // migration source since P0-f); no copied fixture establishes correspondence.
    db = openLegacyDb();
    await db.open();
    expect(db.name).toBe(DB_NAME);
    expect(db.verno).toBe(DB_VERSION);
    expect(db.tables.map(table => table.name).sort()).toEqual(Object.keys(STORES).sort());
    await db.table('knowledge').add({ id: 'production', content: 'preserved' });
    const j = journal();
    const saved = await j.capture();
    expect(saved.status).toBe('saved');
    const { payload } = await j.read(saved.digest);
    expect(payload.source.name).toBe(DB_NAME);
    expect(payload.source.storageVersion).toBe(db.backendDB().version);
    expect(payload.tables.knowledge).toEqual([{ key: 'production', value: { id: 'production', content: 'preserved' } }]);
    // Drift only one index, retaining the real exported version and all other
    // production declarations. A separate shim avoids any production migration.
    const driftIdb = new IDBFactory();
    const driftDb = new Dexie(DB_NAME, { indexedDB: driftIdb, IDBKeyRange });
    try {
      driftDb.version(DB_VERSION).stores({ ...STORES, knowledge: `${STORES.knowledge}, drift` });
      await driftDb.open();
      expect(driftDb.backendDB().version).toBe(db.backendDB().version);
      await expect(journal({ indexedDB: driftIdb }).capture()).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
      expect((await driftIdb.databases()).map(x => x.name)).toEqual([DB_NAME]);
    } finally { driftDb.close(); }
    expect(await journalCount()).toBe(1);
  } finally {
    db?.close();
    Object.assign(Dexie.dependencies, dependencies);
  }
});

it('omits only redundant fresh-add payload comparison serialization', async () => {
  const marker = 'unique-payload-serialization-marker';
  await source({ knowledge: [{ id: 'k', content: marker }] });
  const stringify = JSON.stringify;
  let passes = 0;
  vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
    if (value === marker) passes++;
    return stringify(value, ...args);
  });
  const j = journal();
  const first = await j.capture();
  // Cursor budget, payload validation, envelope validation, payload revalidation.
  expect(passes).toBe(4);
  passes = 0;
  expect((await j.capture()).digest).toBe(first.digest);
  expect(passes).toBe(6); // Existing entry still needs two exact comparison passes.
});

it('refuses unequal payloads under an injected digest collision without replacing evidence', async () => {
  const crypto = { subtle: { digest: async () => new ArrayBuffer(32) } };
  await source({ knowledge: [{ id: 'k', content: 'first' }] });
  const j = journal({ crypto });
  const first = await j.capture();
  await source({ knowledge: [{ id: 'k', content: 'second' }] });
  await expect(j.capture()).rejects.toMatchObject({ code: 'HASH_COLLISION' });
  expect((await j.read(first.digest)).payload.tables.knowledge[0].value.content).toBe('first');
  expect(await journalCount()).toBe(1);
});

it('bounds the default at 8 MiB and permits an explicit bounded override without truncation', async () => {
  const cap = 8 * 1024 * 1024;
  // ~1.4M code units expand sixfold: exercise the real default without a 32 MiB input.
  const content = '\u0000'.repeat(Math.ceil(cap / 6));
  await source({ knowledge: [{ id: 'k', content }] });
  await expect(journal().capture()).rejects.toMatchObject({ code: 'LIMIT_BYTES' });
  expect((await idb.databases()).map(x => x.name)).toEqual([SOURCE]);
  const raised = journal({ limits: { maxBytes: cap + 16_384 } });
  const saved = await raised.capture();
  const { payload } = await raised.read(saved.digest);
  expect(payload.tables.knowledge[0].value.content).toBe(content);
  const bytes = Buffer.byteLength(JSON.stringify(payload));
  expect(bytes).toBeGreaterThan(cap);
  expect(bytes).toBeLessThan(cap + 16_384);
  await expect(journal().read(saved.digest)).rejects.toMatchObject({ code: 'LIMIT_BYTES' });
  await expect(journal({ limits: { maxBytes: bytes - 1 } }).capture()).rejects.toMatchObject({ code: 'LIMIT_BYTES' });
  expect(await journalCount()).toBe(1);
}, 15_000);

it('rejects an injected journal database name mismatch before any readwrite transaction begins', async () => {
  await source();
  const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction');
  const wrapper = { cmp: idb.cmp.bind(idb), open(name) {
    const r = idb.open(name);
    if (name === JOURNAL) r.addEventListener('success', () => {
      Object.defineProperty(r.result, 'name', { value: 'private-wrong-database' });
    });
    return r;
  } };
  const result = await journal({ indexedDB: wrapper }).capture().catch(err => err);
  expect(transactions.mock.calls.filter(([, mode]) => mode === 'readwrite')).toEqual([]);
  expect(result).toBeInstanceOf(LegacyMigrationJournalError);
  expect(result).toMatchObject({ code: 'WRITE_TARGET_MISMATCH', message: 'WRITE_TARGET_MISMATCH' });
  expect(await journalCount()).toBe(0);
});

it.each([true, false])('rejects limit accessors without executing getters (enumerable=%s)', enumerable => {
  const getter = vi.fn(() => 1);
  const limits = Object.defineProperty({}, 'maxRows', { enumerable, get: getter });
  const caught = (() => { try { journal({ limits }); } catch (err) { return err; } })();
  expect(getter).not.toHaveBeenCalled();
  expect(caught).toBeInstanceOf(LegacyMigrationJournalError);
  expect(caught).toMatchObject({ code: 'INVALID_OPTIONS' });
});

it.each(['value', 'accessor'])('rejects symbol limit keys with %s descriptors without invoking getters', kind => {
  const getter = vi.fn(() => 1);
  const limits = Object.defineProperty({}, Symbol('private-limit'), kind === 'value' ? { value: 1 } : { get: getter });
  expect(() => journal({ limits })).toThrow('INVALID_OPTIONS');
  expect(getter).not.toHaveBeenCalled();
});

it('rejects top-level option getters without executing them', () => {
  const getter = vi.fn(() => ({}));
  const options = Object.defineProperty({}, 'limits', { enumerable: true, get: getter });
  expect(() => createLegacyMigrationJournal(options)).toThrow('INVALID_OPTIONS');
  expect(getter).not.toHaveBeenCalled();
});

it('honors and copies non-enumerable own data limit overrides', async () => {
  await source({ goals: [{ id: 'a' }, { id: 'b' }] });
  const limits = Object.defineProperty({}, 'maxRows', { value: 1, writable: true });
  const j = journal({ limits });
  limits.maxRows = 2;
  await expect(j.capture()).rejects.toMatchObject({ code: 'LIMIT_ROWS' });
  expect((await idb.databases()).map(x => x.name)).toEqual([SOURCE]);
});

describe('legacy migration journal', () => {
  it('distinguishes absent from empty and never creates a missing source or read-only journal', async () => {
    const j = journal();
    expect(await j.capture()).toMatchObject({ status: 'absent', ...uncertain });
    expect(await j.listSummaries()).toMatchObject({ status: 'absent', snapshots: [] });
    await expect(j.read('0'.repeat(64))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await idb.databases()).toEqual([]);
    await source();
    const saved = await j.capture();
    expect(saved).toMatchObject({ status: 'saved', summary: { totalRows: 0, ...uncertain } });
    expect((await j.read(saved.digest)).payload.source.storageVersion).toBe(10);
  });

  it('captures all primary keys, values, watermark and immutable uncertainty without side effects', async () => {
    const rows = {
      knowledge: [{ id: 'k', content: 'private content' }], goals: [{ id: 'g', done: true }],
      schedule: [{ id: 's', done: false }],
      outbox: [{ seq: 9, entity: 'goals', op: 'patch', status: 'synced', attempts: 0, user_id: 'unverified', request: { body: '{"done":true}' } }],
      sync_state: [{ entity: 'goals', cursor: 'watermark' }],
    };
    await source(rows);
    const network = vi.fn(() => { throw new Error('network forbidden'); });
    vi.stubGlobal('fetch', network);
    vi.stubGlobal('localStorage', new Proxy({}, { get() { throw new Error('storage forbidden'); } }));
    const j = journal();
    const saved = await j.capture();
    expect(saved.summary).toMatchObject({ ...uncertain, totalRows: 5 });
    expect(JSON.stringify(saved)).not.toMatch(/private content|unverified|watermark|request/);
    const read = await j.read(saved.digest);
    for (const [name, values] of Object.entries(rows)) {
      expect(read.payload.tables[name]).toEqual(values.map(value => ({ key: value[TABLES[name][0]], value })));
    }
    expect(Object.isFrozen(read.payload.tables.goals[0].value)).toBe(true);
    expect(() => { read.payload.tables.goals[0].value.done = false; }).toThrow();
    expect((await j.compare(saved.digest)).status).toBe('unchanged');
    expect(network).not.toHaveBeenCalled();
  });

  it('converges concurrent captures and preserves first capturedAt; object order is not identity', async () => {
    await source({ goals: [{ id: 'g', b: 2, a: 1 }] });
    const j = journal();
    const results = await Promise.all([j.capture(), journal().capture(), j.capture()]);
    expect(new Set(results.map(x => x.digest)).size).toBe(1);
    expect(new Set(results.map(x => x.capturedAt)).size).toBe(1);
    await source({ goals: [{ a: 1, id: 'g', b: 2 }] });
    expect((await j.capture()).capturedAt).toBe(results[0].capturedAt);
    expect(await journalCount()).toBe(1);
  });
});

it.each([
  ['version', { version: 11 }],
  ['missing store', { change: db => db.deleteObjectStore('knowledge') }],
  ['extra store', { change: db => db.createObjectStore('alien') }],
  ['key path', { change: db => { db.deleteObjectStore('sync_state'); db.createObjectStore('sync_state', { keyPath: 'wrong' }); } }],
  ['auto increment', { change: db => { db.deleteObjectStore('sync_state'); db.createObjectStore('sync_state', { keyPath: 'entity', autoIncrement: true }); } }],
  ['missing index', { change: (db, tx) => tx.objectStore('goals').deleteIndex('done') }],
  ['extra index', { change: (db, tx) => tx.objectStore('goals').createIndex('extra', 'extra') }],
  ['index key', { change: (db, tx) => { const s = tx.objectStore('goals'); s.deleteIndex('done'); s.createIndex('done', 'wrong'); } }],
  ['unique index', { change: (db, tx) => { const s = tx.objectStore('goals'); s.deleteIndex('done'); s.createIndex('done', 'done', { unique: true }); } }],
  ['multiEntry index', { change: (db, tx) => { const s = tx.objectStore('goals'); s.deleteIndex('done'); s.createIndex('done', 'done', { multiEntry: true }); } }],
])('fails closed for incompatible %s', async (_, options) => {
  await source({}, options);
  await expect(journal().capture()).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  expect((await idb.databases()).map(x => x.name)).toEqual([SOURCE]);
});

it('uses one all-table read transaction while a competing writer waits', async () => {
  const initial = Object.fromEntries(Object.entries(TABLES).map(([name, [key]]) => [name, [{ [key]: name === 'outbox' ? 1 : name, revision: 0 }]]));
  await source(initial);
  const writer = await request(idb.open(SOURCE));
  let writeComplete;
  let started = false;
  const original = IDBObjectStore.prototype.openCursor;
  vi.spyOn(IDBObjectStore.prototype, 'openCursor').mockImplementation(function (...args) {
    const r = original.apply(this, args);
    if (this.transaction.db.name === SOURCE) {
      expect(this.transaction.mode).toBe('readonly');
      expect(Array.from(this.transaction.objectStoreNames)).toEqual(Object.keys(TABLES).sort());
      r.addEventListener('success', () => {
        if (started) return;
        started = true;
        const tx = writer.transaction(Object.keys(TABLES), 'readwrite');
        writeComplete = done(tx);
        for (const [name, [value]] of Object.entries(initial)) tx.objectStore(name).put({ ...value, revision: 1 });
      });
    }
    return r;
  });
  const j = journal();
  const saved = await j.capture();
  await writeComplete;
  writer.close();
  const read = await j.read(saved.digest);
  expect(Object.values(read.payload.tables).map(rows => rows[0].value.revision)).toEqual([0, 0, 0, 0, 0]);
  expect((await j.compare(saved.digest)).status).toBe('changed');
  expect(await journalCount()).toBe(1);
});

it('hashes raw body strings and sync watermarks without normalization; compare never saves', async () => {
  await source({ outbox: [{ seq: 1, request: { body: '{"a":1,"b":2}' } }] });
  const j = journal();
  const first = await j.capture();
  await source({ outbox: [{ seq: 1, request: { body: '{"b":2,"a":1}' } }] });
  const changed = await j.compare(first.digest);
  expect(changed.status).toBe('changed');
  expect(changed.current).not.toHaveProperty('payload');
  const second = await j.capture();
  await source({ sync_state: [{ entity: 'goals', cursor: 2 }] });
  expect((await j.compare(second.digest)).status).toBe('changed');
  expect(await journalCount()).toBe(2);
  await request(idb.deleteDatabase(SOURCE));
  expect(await j.compare(first.digest)).toMatchObject({ status: 'absent', current: { status: 'absent', ...uncertain } });
  expect(await journalCount()).toBe(2);
});

it('round trips edge keys, primary-key order, JS strings and JSON values losslessly', async () => {
  const special = JSON.parse('{"__proto__":{"polluted":true},"constructor":5,"10":"ten","2":"two"}');
  const value = { id: 'b', ...special, text: '\ud800\udfff\ud800x\udfff\u0000\n"\\😀', json: [null, true, false, 0, 1.25, -1e20, {}, []] };
  await source({ knowledge: [value, { id: 'a', nested: special }], outbox: [{ seq: 10 }, { seq: 2 }] });
  const j = journal();
  const saved = await j.capture();
  const read = await j.read(saved.digest);
  expect(read.payload.tables.knowledge.map(x => x.key)).toEqual(['a', 'b']);
  expect(read.payload.tables.outbox.map(x => x.key)).toEqual([2, 10]);
  expect(read.payload.tables.knowledge[1].value).toEqual(value);
  expect(Object.hasOwn(read.payload.tables.knowledge[1].value, '__proto__')).toBe(true);
  expect({}.polluted).toBeUndefined();
  value.text = 'caller changed';
  expect((await j.read(saved.digest)).payload.tables.knowledge[1].value.text).not.toBe(value.text);
});

const cycle = {}; cycle.self = cycle;
it.each([
  ['undefined', undefined], ['negative zero', -0], ['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity],
  ['Date', new Date()], ['RegExp', /x/], ['Map', new Map()], ['Set', new Set()],
  ['Blob', new Blob(['private'])], ['ArrayBuffer', new ArrayBuffer(1)], ['typed array', new Uint8Array(1)],
  ['DataView', new DataView(new ArrayBuffer(1))], ['BigInt', 1n], ['cycle', cycle],
  ['sparse array', Array(2)], ['extra array property', Object.assign([1], { extra: true })],
])('rejects whole source containing %s, without creating a journal', async (_, unsupported) => {
  await source({ knowledge: [{ id: 'not-in-errors', content: unsupported }] });
  const j = journal();
  await expect(j.capture()).rejects.toMatchObject({ code: 'UNSUPPORTED_VALUE', message: 'UNSUPPORTED_VALUE' });
  expect((await idb.databases()).map(x => x.name)).toEqual([SOURCE]);
});

it.each([
  ['rows', { maxRows: 1 }, 'LIMIT_ROWS'],
  ['bytes', { maxBytes: 3000 }, 'LIMIT_BYTES'],
  ['nodes', { maxNodes: 400 }, 'LIMIT_NODES'],
  ['depth', { maxDepth: 8 }, 'LIMIT_DEPTH'],
])('rejects whole snapshots at the %s limit', async (_, limits, code) => {
  const nested = Array.from({ length: 12 }).reduce(acc => ({ nested: acc }), null);
  await source({ knowledge: [{ id: 'a', text: '\u0000'.repeat(5000), many: Array(500).fill(null), nested }, { id: 'b' }] });
  await expect(journal({ limits }).capture()).rejects.toMatchObject({ code });
  expect((await idb.databases()).map(x => x.name)).toEqual([SOURCE]);
});

it('applies an exact encoded UTF-8 byte boundary including escaped strings and schema', async () => {
  await source({ knowledge: [{ id: 'a', text: '\ud800\u0000😀é' }] });
  const j = journal();
  const saved = await j.capture();
  const read = await j.read(saved.digest);
  // Ordering does not affect byte length; this independently measures encoding.
  const bytes = Buffer.byteLength(JSON.stringify(read.payload), 'utf8');
  expect((await journal({ limits: { maxBytes: bytes } }).capture()).digest).toBe(saved.digest);
  await expect(journal({ limits: { maxBytes: bytes - 1 } }).capture()).rejects.toMatchObject({ code: 'LIMIT_BYTES' });
});

it('classifies conservatively with bounded, allowlisted buckets; no status proves ownership or delivery', async () => {
  const bodies = [
    '{"done":true}', '{"doneAt":null}', '{"done_at":"date"}', '{"work_status":"done"}', '{"status":"todo"}',
    '{"done":false,"text":"private"}', '{"note":"private"}', 'null', '[]', '42', 'true', '"private"', '{', '{}',
    { done: false }, null, undefined,
  ];
  const outbox = bodies.map((body, i) => ({ seq: i + 1, entity: 'goals', op: 'patch', status: ['pending', 'dead', 'synced', 'in_flight'][i % 4], attempts: 0,
    user_id: 'NOT_OWNER', request: body === undefined ? {} : { body } }));
  outbox.push({ seq: 100, entity: '__proto__', op: 'private-op', status: 'private-status', request: { body: '{"done":true}' } });
  outbox.push({ seq: 101, entity: 'goals', op: 'patch', request: { body: ' '.repeat(65537) + '{"done":true}' } });
  await source({ outbox });
  const saved = await journal().capture();
  expect(saved.summary).toMatchObject({ ...uncertain, outbox: {
    classes: { 'completion-only': 6, mixed: 1, metadata: 1, unknown: 11 },
    entities: { goals: 18, unknown: 1 }, operations: { patch: 18, unknown: 1 },
    statuses: { pending: 5, dead: 4, synced: 4, in_flight: 4, unknown: 2 },
  } });
  expect(JSON.stringify(saved)).not.toMatch(/NOT_OWNER|private|__proto__/);
});

it.each([
  ['version', e => ({ ...e, version: 2 }), 'STORED_INVALID'],
  ['extra envelope', e => ({ ...e, applyReady: true }), 'STORED_INVALID'],
  ['timestamp', e => ({ ...e, capturedAt: 'invalid' }), 'STORED_INVALID'],
  ['bad date', e => ({ ...e, capturedAt: '2026-02-30T00:00:00.000Z' }), 'STORED_INVALID'],
  ['extra payload', e => ({ ...e, payload: { ...e.payload, principal: 'secret' } }), 'STORED_INVALID'],
  ['source schema', e => ({ ...e, payload: { ...e.payload, source: { ...e.payload.source, storageVersion: 1 } } }), 'STORED_INVALID'],
  ['row key', e => { e.payload.tables.goals[0].key = 'different'; return e; }, 'STORED_INVALID'],
  ['tamper', e => { e.payload.tables.goals[0].value.done = true; return e; }, 'HASH_MISMATCH'],
  ['summary', e => { e.summary.totalRows = 0; return e; }, 'STORED_INVALID'],
  ['extra summary', e => { e.summary.trusted = true; return e; }, 'STORED_INVALID'],
])('rejects stored %s in read, list, compare and collision capture', async (_, edit, code) => {
  await source({ goals: [{ id: 'g', done: false }] });
  const j = journal();
  const saved = await j.capture();
  await mutateJournal(saved.digest, edit);
  await expect(j.read(saved.digest)).rejects.toMatchObject({ code });
  await expect(j.listSummaries()).rejects.toMatchObject({ code });
  await expect(j.compare(saved.digest)).rejects.toMatchObject({ code });
  await expect(j.capture()).rejects.toMatchObject({ code });
  expect(await journalCount()).toBe(1);
});

it('rejects malformed digest, unknown stored payload version, and unsorted stored primary keys', async () => {
  await source({ goals: [{ id: 'a' }, { id: 'b' }] });
  const j = journal();
  const saved = await j.capture();
  await expect(j.read('private-input')).rejects.toMatchObject({ code: 'INVALID_DIGEST', message: 'INVALID_DIGEST' });
  await mutateJournal(saved.digest, e => { e.payload.tables.goals.reverse(); return e; });
  await expect(j.read(saved.digest)).rejects.toMatchObject({ code: 'STORED_INVALID' });
  await mutateJournal(saved.digest, e => { e.payload.tables.goals.reverse(); e.payload.version = 2; return e; });
  await expect(j.read(saved.digest)).rejects.toMatchObject({ code: 'STORED_INVALID' });
  await mutateJournal(saved.digest, e => ({ ...e, digest: 'invalid-digest' }));
  await expect(j.listSummaries()).rejects.toMatchObject({ code: 'STORED_INVALID' });
});

it('orders summaries by first capturedAt then digest and bounds list accumulation', async () => {
  await source({ goals: [{ id: 'a' }] });
  const j = journal();
  const first = await j.capture();
  await source({ goals: [{ id: 'b' }] });
  const second = await j.capture();
  for (const item of [first, second]) await mutateJournal(item.digest, e => ({ ...e, capturedAt: '2026-01-01T00:00:00.000Z' }));
  const list = await j.listSummaries();
  expect(list.snapshots.map(x => x.digest)).toEqual([first.digest, second.digest].sort());
  expect(list.snapshots.every(x => !Object.hasOwn(x, 'payload'))).toBe(true);
  expect((await j.read(first.digest)).digest).toBe(first.digest); // timestamp is format-only metadata
  await expect(journal({ limits: { maxSnapshots: 1 } }).listSummaries()).rejects.toMatchObject({ code: 'LIMIT_SNAPSHOTS' });
  await expect(journal({ limits: { maxListBytes: 10 } }).listSummaries()).rejects.toMatchObject({ code: 'LIMIT_BYTES' });
  await expect(journal({ limits: { maxListNodes: 10 } }).listSummaries()).rejects.toMatchObject({ code: 'LIMIT_NODES' });
});

it('does not depend on databases(), and treats unavailable/open failure/crypto failure as errors', async () => {
  await source();
  idb.databases = undefined;
  const j = journal();
  expect((await j.capture()).status).toBe('saved');
  await expect(journal({ indexedDB: null }).capture()).rejects.toMatchObject({ code: 'INDEXEDDB_UNAVAILABLE' });
  const bad = { open() { throw new Error('private URL body'); }, cmp: idb.cmp.bind(idb) };
  await expect(journal({ indexedDB: bad }).capture()).rejects.toMatchObject({ code: 'OPEN_FAILED', message: 'OPEN_FAILED' });
  await expect(journal({ crypto: null }).capture()).rejects.toMatchObject({ code: 'DIGEST_FAILED' });
  const broken = { subtle: { digest: vi.fn().mockRejectedValue(new Error('private')) } };
  await expect(journal({ crypto: broken }).capture()).rejects.toMatchObject({ code: 'DIGEST_FAILED' });
});

it('never creates the journal if hashing fails', async () => {
  await source();
  await expect(journal({ crypto: { subtle: { digest: () => Promise.resolve(new ArrayBuffer(0)) } } }).capture())
    .rejects.toMatchObject({ code: 'DIGEST_FAILED' });
  expect((await idb.databases()).map(x => x.name)).toEqual([SOURCE]);
});

it('propagates quota and aborts after successful add, never reporting saved before commit', async () => {
  await source();
  const original = IDBObjectStore.prototype.add;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function () {
    throw new DOMException('private body', 'QuotaExceededError');
  });
  await expect(journal().capture()).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED', message: 'QUOTA_EXCEEDED' });
  expect(await journalCount()).toBe(0);
  spy.mockImplementation(function (...args) {
    const r = original.apply(this, args);
    r.addEventListener('success', () => this.transaction.abort());
    return r;
  });
  await expect(journal().capture()).rejects.toMatchObject({ code: 'TRANSACTION_FAILED' });
  expect(await journalCount()).toBe(0);
  spy.mockRestore();
  expect((await journal().capture()).status).toBe('saved');
  expect(await journalCount()).toBe(1);
});

it('rejects source cursor transaction abort; unreadable current is never reported changed or empty', async () => {
  await source({ goals: [{ id: 'g' }] });
  const j = journal();
  const saved = await j.capture();
  const original = IDBObjectStore.prototype.openCursor;
  vi.spyOn(IDBObjectStore.prototype, 'openCursor').mockImplementation(function (...args) {
    const r = original.apply(this, args);
    if (this.transaction.db.name === SOURCE) r.addEventListener('success', () => this.transaction.abort(), { once: true });
    return r;
  });
  await expect(j.compare(saved.digest)).rejects.toMatchObject({ code: 'TRANSACTION_FAILED' });
});

it('close is terminal and account/principal options are rejected', async () => {
  expect(() => journal({ principal: 'owner' })).toThrow('INVALID_OPTIONS');
  expect(() => journal({ account: 'owner' })).toThrow('INVALID_OPTIONS');
  expect(() => journal({ limits: { maxRows: -1 } })).toThrow('INVALID_OPTIONS');
  const j = journal();
  j.close(); j.close();
  await expect(j.capture()).rejects.toMatchObject({ code: 'CLOSED' });
  await expect(j.listSummaries()).rejects.toMatchObject({ code: 'CLOSED' });
});


it.each([
  ['accessor', () => Object.defineProperty({}, 'body', { enumerable: true, get() { throw new Error('must not invoke'); } })],
  ['symbol', () => ({ [Symbol('secret')]: 1 })],
  ['non-enumerable', () => Object.defineProperty({}, 'body', { value: 1 })],
  ['custom prototype', () => Object.create({ inherited: true })],
  ['null prototype', () => Object.create(null)],
  ['array custom prototype', () => Object.setPrototypeOf([], { custom: true })],
  ['function', () => () => {}],
  ['symbol value', () => Symbol('secret')],
])('rejects %s at the IDB delivery boundary without invoking/coercing it', async (_, makeValue) => {
  await source({ goals: [{ id: 'g' }] });
  // Structured clone normally removes descriptors/prototypes or rejects these
  // before storage. Inject only the delivered value, retaining real cursors/txs.
  const original = IDBObjectStore.prototype.openCursor;
  vi.spyOn(IDBObjectStore.prototype, 'openCursor').mockImplementation(function (...args) {
    const r = original.apply(this, args);
    r.addEventListener('success', () => {
      if (r.result) Object.defineProperty(r.result, 'value', { value: { id: 'g', nested: makeValue() }, configurable: true });
    });
    return r;
  });
  await expect(journal().capture()).rejects.toMatchObject({ code: 'UNSUPPORTED_VALUE' });
  expect((await idb.databases()).map(x => x.name)).toEqual([SOURCE]);
});

it('rejects unsupported primary keys rather than converting or omitting them', async () => {
  await source({ goals: [{ id: new Date('2020-01-01') }] });
  await expect(journal().capture()).rejects.toMatchObject({ code: 'UNSUPPORTED_VALUE' });
});

it('rejects an over-limit string before allocating its escaped representation', async () => {
  const huge = '\u0000'.repeat(100_000);
  await source({ goals: [{ id: 'g', content: huge }] });
  const original = JSON.stringify;
  let escapedHuge = false;
  vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
    if (value === huge) escapedHuge = true;
    return original(value, ...args);
  });
  await expect(journal({ limits: { maxBytes: 10_000 } }).capture()).rejects.toMatchObject({ code: 'LIMIT_BYTES' });
  expect(escapedHuge).toBe(false);
});

it('accounts rows, nodes, and bytes globally across tables', async () => {
  await source({ goals: [{ id: 'g', text: 'x'.repeat(1000) }], knowledge: [{ id: 'k', text: 'x'.repeat(1000) }] });
  const j = journal();
  const saved = await j.capture();
  const bytes = Buffer.byteLength(JSON.stringify((await j.read(saved.digest)).payload));
  await expect(journal({ limits: { maxRows: 1 } }).capture()).rejects.toMatchObject({ code: 'LIMIT_ROWS' });
  await expect(journal({ limits: { maxBytes: bytes - 500 } }).capture()).rejects.toMatchObject({ code: 'LIMIT_BYTES' });
});

it('rejects blocked opens immediately and closes the late successful native connection', async () => {
  await source();
  let late;
  let lateSuccess;
  const successful = new Promise(resolve => { lateSuccess = resolve; });
  const dbClose = vi.spyOn(IDBDatabase.prototype, 'close');
  const wrapper = { cmp: idb.cmp.bind(idb), open(name) {
    late = idb.open(name);
    late.addEventListener('success', () => queueMicrotask(lateSuccess));
    // Fault injection: a blocked signal on an otherwise real native request.
    queueMicrotask(() => late.onblocked());
    return late;
  } };
  await expect(journal({ indexedDB: wrapper }).capture()).rejects.toMatchObject({ code: 'OPEN_BLOCKED' });
  await successful;
  expect(dbClose.mock.contexts).toContain(late.result);
  await request(idb.deleteDatabase(SOURCE)); // late connection cannot hold deletion hostage
});

it('aborts late upgrade after a blocked open instead of creating the absent source', async () => {
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const wrapper = { cmp: idb.cmp.bind(idb), open(name) {
    const r = idb.open(name);
    r.addEventListener('error', finish);
    queueMicrotask(() => r.onblocked());
    return r;
  } };
  await expect(journal({ indexedDB: wrapper }).capture()).rejects.toMatchObject({ code: 'OPEN_BLOCKED' });
  await finished;
  expect(await idb.databases()).toEqual([]);
});

it('closes on real versionchange while the existing read transaction completes', async () => {
  await source({ goals: [{ id: 'g' }] });
  const original = IDBObjectStore.prototype.openCursor;
  let upgrading;
  let started = false;
  let versionChanged = false;
  vi.spyOn(IDBObjectStore.prototype, 'openCursor').mockImplementation(function (...args) {
    const r = original.apply(this, args);
    if (!started && this.transaction.db.name === SOURCE) {
      started = true;
      this.transaction.db.addEventListener('versionchange', () => { versionChanged = true; });
      r.addEventListener('success', () => {
        if (!upgrading) upgrading = request(idb.open(SOURCE, 11));
      });
    }
    return r;
  });
  const saved = await journal().capture();
  expect(saved.status).toBe('saved');
  const upgraded = await upgrading;
  upgraded.close();
  expect(versionChanged).toBe(true);
  await expect(journal().capture()).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
});

it('closing during a pending open leaves the missing database absent', async () => {
  const j = journal();
  const capturing = j.capture();
  j.close();
  await expect(capturing).rejects.toMatchObject({ code: 'CLOSED' });
  expect(await idb.databases()).toEqual([]);
});

it('detects read/list crypto failure and validates saved data before touching current source', async () => {
  await source();
  const j = journal();
  const saved = await j.capture();
  const broken = journal({ crypto: null });
  await expect(broken.read(saved.digest)).rejects.toMatchObject({ code: 'DIGEST_FAILED' });
  await expect(broken.listSummaries()).rejects.toMatchObject({ code: 'DIGEST_FAILED' });
  const openSpy = vi.spyOn(idb, 'open');
  await expect(broken.compare(saved.digest)).rejects.toMatchObject({ code: 'DIGEST_FAILED' });
  expect(openSpy.mock.calls.every(([name]) => name === JOURNAL)).toBe(true);
});

it('rejects an existing journal with incompatible native schema without repair', async () => {
  await source();
  const r = idb.open(JOURNAL, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('wrong', { keyPath: 'id' });
  (await request(r)).close();
  const j = journal();
  await expect(j.capture()).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  await expect(j.listSummaries()).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
  const db = await request(idb.open(JOURNAL));
  expect(Array.from(db.objectStoreNames)).toEqual(['wrong']);
  db.close();
});

it('returns typed errors for invalid factory inputs and entirely empty incompatible native schema', async () => {
  expect(() => createLegacyMigrationJournal(null)).toThrow('INVALID_OPTIONS');
  const r = idb.open(SOURCE, 10);
  (await request(r)).close();
  await expect(journal().capture()).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
});

it('propagates native asynchronous open errors instead of treating failure as absence', async () => {
  await source();
  const wrapper = { cmp: idb.cmp.bind(idb), open: name => idb.open(name, 1) };
  await expect(journal({ indexedDB: wrapper }).capture()).rejects.toMatchObject({ code: 'OPEN_FAILED' });
  expect((await idb.databases()).map(x => [x.name, x.version])).toEqual([[SOURCE, 10]]);
});

it('rejects a corrupt member of a multi-record list instead of skipping it', async () => {
  await source({ goals: [{ id: 'a' }] });
  const j = journal();
  const first = await j.capture();
  await source({ goals: [{ id: 'b' }] });
  await j.capture();
  await mutateJournal(first.digest, e => { e.summary.counts.goals = 999; return e; });
  await expect(j.listSummaries()).rejects.toMatchObject({ code: 'STORED_INVALID' });
  expect(await journalCount()).toBe(2);
});

it('awaits a strict write transaction completion before resolving capture', async () => {
  await source();
  const original = IDBDatabase.prototype.transaction;
  let committed = false;
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (...args) {
    const tx = original.apply(this, args);
    if (this.name === JOURNAL && args[1] === 'readwrite') {
      expect(args[2]).toEqual({ durability: 'strict' });
      tx.addEventListener('complete', () => { committed = true; });
    }
    return tx;
  });
  expect((await journal().capture()).status).toBe('saved');
  expect(committed).toBe(true);
});

it('checks the domain-separated SHA-256 independently and excludes timestamps', async () => {
  await source({ goals: [{ id: 'g', text: '\ud800' }] });
  const j = journal();
  const first = await j.capture();
  const { payload } = await j.read(first.digest);
  const stable = value => {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
  };
  const bytes = new TextEncoder().encode('OSBORN-PA/legacy-migration-journal/payload/v1\n' + stable(payload));
  const digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex');
  expect(first.digest).toBe(digest);
  expect(first.observedAt <= first.readCompletedAt).toBe(true);
  expect(payload).not.toHaveProperty('capturedAt');
  await mutateJournal(first.digest, e => ({ ...e, capturedAt: '2000-01-01T00:00:00.000Z' }));
  expect((await j.capture()).capturedAt).toBe('2000-01-01T00:00:00.000Z');
});
