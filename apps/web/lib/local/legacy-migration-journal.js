// Dormant evidence journal. Deliberately independent of mutable legacy helpers.
const SOURCE_NAME = 'osborn_pa_local_v1';
const JOURNAL_NAME = 'osborn_pa_legacy_migration_journal_v1';
const DOMAIN = 'OSBORN-PA/legacy-migration-journal/payload/v1\n';
const DEFAULT_LIMITS = Object.freeze({
  maxRows: 10_000, maxBytes: 8 * 1024 * 1024, maxNodes: 500_000, maxDepth: 64,
  maxSnapshots: 100, maxListBytes: 64 * 1024 * 1024, maxListNodes: 1_000_000,
});
const UNCERTAINTY = Object.freeze({
  owner: 'UNKNOWN', historyCertainty: 'UNKNOWN', applyReady: false,
  writerFence: false, backupAgainstOriginEviction: false,
});
const DEFINITIONS = freeze({
  knowledge: ['id', false, ['status', 'folder', 'created_at', 'updated_at', '_dirty']],
  goals: ['id', false, ['column', 'done', 'archived', 'updated_at', '_dirty']],
  schedule: ['id', false, ['date', 'timeStart', 'status', 'updated_at', '_dirty']],
  outbox: ['seq', true, ['entity', 'op', 'ref_id', 'status', 'attempts', 'last_attempt_at']],
  sync_state: ['entity', false, []],
});
const NAMES = Object.freeze(Object.keys(DEFINITIONS).sort());
const SCHEMA = freeze({
  name: SOURCE_NAME, storageVersion: 10,
  stores: NAMES.map(name => ({
    name, keyPath: DEFINITIONS[name][0], autoIncrement: DEFINITIONS[name][1],
    indexes: [...DEFINITIONS[name][2]].sort().map(name => ({
      name, keyPath: name, unique: false, multiEntry: false,
    })),
  })),
});

export class LegacyMigrationJournalError extends Error {
  constructor(code) {
    super(code); // Never attach native messages, causes, keys, or row material.
    this.name = 'LegacyMigrationJournalError';
    this.code = code;
  }
}
const error = code => new LegacyMigrationJournalError(code);
const fail = code => { throw error(code); };
function typed(err, fallback = 'TRANSACTION_FAILED') {
  if (err instanceof LegacyMigrationJournalError) return err;
  return error(err?.name === 'QuotaExceededError' ? 'QUOTA_EXCEEDED' : fallback);
}
const ordinaryObject = value => value !== null && typeof value === 'object'
  && Object.getPrototypeOf(value) === Object.prototype;
const exactKeys = (value, keys) => ordinaryObject(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const digestValid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const instantValid = value => typeof value === 'string'
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const now = () => new Date().toISOString();
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) freeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

// Measure every JSON string BEFORE JSON.stringify allocates an escaped copy.
// UTF-16 lone surrogates become six ASCII bytes; pairs become four UTF-8 bytes.
function stringBytes(value, budget) {
  budget.bytes(2);
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c === 34 || c === 92 || c === 8 || c === 9 || c === 10 || c === 12 || c === 13) budget.bytes(2);
    else if (c < 32) budget.bytes(6);
    else if (c < 128) budget.bytes(1);
    else if (c < 2048) budget.bytes(2);
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < value.length
      && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff) {
      budget.bytes(4); i++;
    } else budget.bytes(c >= 0xd800 && c <= 0xdfff ? 6 : 3);
  }
}
function makeBudget(limits) {
  let bytes = 0;
  let nodes = 0;
  return {
    bytes(n) { bytes += n; if (bytes > limits.maxBytes) fail('LIMIT_BYTES'); },
    node(depth) {
      if (depth > limits.maxDepth) fail('LIMIT_DEPTH');
      if (++nodes > limits.maxNodes) fail('LIMIT_NODES');
    },
    // Refuse huge key lists / arrays before accumulating or sorting children.
    children(n) { if (n > limits.maxNodes - nodes) fail('LIMIT_NODES'); },
  };
}
function serialize(value, limits, budget = makeBudget(limits), depth = 0, active = new Set()) {
  budget.node(depth);
  if (value === null) { budget.bytes(4); return 'null'; }
  if (typeof value === 'boolean') { budget.bytes(value ? 4 : 5); return value ? 'true' : 'false'; }
  if (typeof value === 'string') { stringBytes(value, budget); return JSON.stringify(value); }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) fail('UNSUPPORTED_VALUE');
    const text = JSON.stringify(value); budget.bytes(text.length); return text;
  }
  if (typeof value !== 'object' || active.has(value)) fail('UNSUPPORTED_VALUE');
  const array = Array.isArray(value);
  if (array ? Object.getPrototypeOf(value) !== Array.prototype : !ordinaryObject(value)) fail('UNSUPPORTED_VALUE');
  const keys = Reflect.ownKeys(value);
  budget.children(array ? value.length : keys.length * 2);
  if (keys.some(key => typeof key !== 'string')) fail('UNSUPPORTED_VALUE');
  if (array && keys.length !== value.length + 1) fail('UNSUPPORTED_VALUE');
  active.add(value);
  const parts = [];
  budget.bytes(2);
  const ordered = array ? null : keys.sort();
  const length = array ? value.length : ordered.length;
  for (let i = 0; i < length; i++) {
    if (i) budget.bytes(1);
    const key = array ? String(i) : ordered[i];
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail('UNSUPPORTED_VALUE');
    let prefix = '';
    if (!array) {
      budget.node(depth + 1); stringBytes(key, budget); budget.bytes(1);
      prefix = `${JSON.stringify(key)}:`;
    }
    parts.push(prefix + serialize(descriptor.value, limits, budget, depth + 1, active));
  }
  active.delete(value);
  return (array ? '[' : '{') + parts.join(',') + (array ? ']' : '}');
}

const bucket = (value, allowed) => allowed.includes(value) ? value : 'unknown';
const counters = keys => Object.fromEntries([...keys, 'unknown'].map(key => [key, 0]));
// These are signatures, not an API-validity or migration-safety determination.
const COMPLETION_FIELDS = ['done', 'doneAt', 'done_at', 'status', 'work_status'];
function requestClass(row) {
  if (!ordinaryObject(row) || !['goals', 'schedule', 'knowledge'].includes(row.entity)
    || !['patch', 'create', 'delete'].includes(row.op) || !ordinaryObject(row.request)) return 'unknown';
  let body = row.request.body;
  if (typeof body === 'string') {
    // Classification is deliberately narrower than lossless capture.
    if (body.length > 65_536) return 'unknown';
    try { body = JSON.parse(body); } catch { return 'unknown'; }
  }
  if (!ordinaryObject(body)) return 'unknown';
  const keys = Object.keys(body);
  if (!keys.length) return 'unknown';
  const completion = keys.filter(key => COMPLETION_FIELDS.includes(key)).length;
  return completion ? (completion === keys.length ? 'completion-only' : 'mixed') : 'metadata';
}
function summarize(payload) {
  const counts = Object.fromEntries(NAMES.map(name => [name, payload.tables[name].length]));
  const statuses = counters(['pending', 'in_flight', 'synced', 'dead']);
  const entities = counters(['knowledge', 'goals', 'schedule']);
  const operations = counters(['patch', 'create', 'delete']);
  const classes = counters(['completion-only', 'mixed', 'metadata']);
  for (const { value } of payload.tables.outbox) {
    statuses[bucket(value.status, ['pending', 'in_flight', 'synced', 'dead'])]++;
    entities[bucket(value.entity, ['knowledge', 'goals', 'schedule'])]++;
    operations[bucket(value.op, ['patch', 'create', 'delete'])]++;
    classes[requestClass(value)]++;
  }
  return { ...UNCERTAINTY, totalRows: Object.values(counts).reduce((a, b) => a + b, 0),
    counts, outbox: { statuses, entities, operations, classes } };
}
function schemaMatches(db, tx, expected) {
  if (db.version !== expected.storageVersion
    || JSON.stringify(Array.from(db.objectStoreNames)) !== JSON.stringify(expected.stores.map(s => s.name))) fail('SCHEMA_MISMATCH');
  for (const descriptor of expected.stores) {
    const store = tx.objectStore(descriptor.name);
    if (store.keyPath !== descriptor.keyPath || store.autoIncrement !== descriptor.autoIncrement
      || JSON.stringify(Array.from(store.indexNames)) !== JSON.stringify(descriptor.indexes.map(i => i.name))) fail('SCHEMA_MISMATCH');
    for (const index of descriptor.indexes) {
      const actual = store.index(index.name);
      if (actual.keyPath !== index.keyPath || actual.unique !== index.unique || actual.multiEntry !== index.multiEntry) fail('SCHEMA_MISMATCH');
    }
  }
}
const JOURNAL_SCHEMA = freeze({ storageVersion: 1, stores: [{
  name: 'snapshots', keyPath: 'digest', autoIncrement: false, indexes: [],
}] });

/** See docs/refactor/legacy-migration-journal.md for the evidence-only contract. */
export function createLegacyMigrationJournal(options = {}) {
  if (!ordinaryObject(options) || Reflect.ownKeys(options).some(key =>
    !['indexedDB', 'crypto', 'limits'].includes(key)
    || !Object.hasOwn(Object.getOwnPropertyDescriptor(options, key), 'value'))) fail('INVALID_OPTIONS');
  const { indexedDB = globalThis.indexedDB, crypto = globalThis.crypto, limits: overrides = {} } = options;
  if (!ordinaryObject(overrides)) fail('INVALID_OPTIONS');
  const limits = { ...DEFAULT_LIMITS };
  for (const key of Reflect.ownKeys(overrides)) {
    const descriptor = Object.getOwnPropertyDescriptor(overrides, key);
    if (typeof key !== 'string' || !Object.hasOwn(DEFAULT_LIMITS, key)
      || !Object.hasOwn(descriptor, 'value')) fail('INVALID_OPTIONS');
    limits[key] = descriptor.value;
  }
  if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 1)
    || limits.maxDepth > 256) fail('INVALID_OPTIONS');
  const envelopeLimits = { ...limits, maxDepth: limits.maxDepth + 1,
    maxBytes: limits.maxBytes + 16_384, maxNodes: limits.maxNodes + 1_024 };
  const connections = new Set();
  let closed = false;
  function assertOpen() {
    if (closed) fail('CLOSED');
    if (!indexedDB || typeof indexedDB.open !== 'function' || typeof indexedDB.cmp !== 'function') fail('INDEXEDDB_UNAVAILABLE');
  }
  function release(db) { db.close(); connections.delete(db); }
  function open(name, create = false) {
    assertOpen();
    return new Promise((resolve, reject) => {
      let settled = false;
      let absent = false;
      let failure;
      let r;
      const rejectOnce = err => { if (!settled) { settled = true; reject(err); } };
      try { r = indexedDB.open(name); } catch (err) { rejectOnce(typed(err, 'OPEN_FAILED')); return; }
      r.onblocked = () => rejectOnce(error('OPEN_BLOCKED'));
      r.onupgradeneeded = () => {
        if (!create || settled || closed) {
          absent = !create && !settled && !closed;
          if (closed) failure = error('CLOSED');
          r.transaction.abort();
          return;
        }
        try { r.result.createObjectStore('snapshots', { keyPath: 'digest' }); }
        catch (err) { failure = typed(err, 'OPEN_FAILED'); r.transaction.abort(); }
      };
      r.onerror = () => {
        if (settled) return;
        if (absent) { settled = true; resolve(null); }
        else rejectOnce(failure || typed(r.error, 'OPEN_FAILED'));
      };
      r.onsuccess = () => {
        const db = r.result;
        if (settled || closed) { db.close(); rejectOnce(error('CLOSED')); return; }
        connections.add(db);
        db.onversionchange = () => release(db);
        settled = true;
        resolve(db);
      };
    });
  }
  function transaction(db, stores, mode, work) {
    return new Promise((resolve, reject) => {
      let tx;
      let result;
      let failure;
      try {
        assertOpen();
        if (mode === 'readwrite' && db.name !== JOURNAL_NAME) fail('WRITE_TARGET_MISMATCH');
        if (!stores.length) fail('SCHEMA_MISMATCH');
        tx = mode === 'readwrite'
          ? db.transaction(stores, mode, { durability: 'strict' }) : db.transaction(stores, mode);
      } catch (err) { reject(typed(err)); return; }
      const abort = err => {
        failure = typed(err);
        try { tx.abort(); } catch { /* oncomplete still rejects with failure */ }
      };
      tx.onabort = () => reject(failure || typed(tx.error));
      tx.onerror = event => { failure ||= typed(event.target.error || tx.error); };
      tx.oncomplete = () => failure ? reject(failure) : resolve(result);
      try { work(tx, value => { result = value; }, abort); } catch (err) { abort(err); }
    });
  }
  async function hash(serialized) {
    try {
      const bytes = new TextEncoder().encode(DOMAIN + serialized);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      if (!(digest instanceof ArrayBuffer) || digest.byteLength !== 32) fail('DIGEST_FAILED');
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch { fail('DIGEST_FAILED'); }
  }
  function validatePayload(payload) {
    // Limits and subset checks precede field inspection and hash allocation.
    const serialized = serialize(payload, limits);
    if (!exactKeys(payload, ['version', 'source', 'tables']) || payload.version !== 1
      || serialize(payload.source, limits) !== serialize(SCHEMA, limits)
      || !exactKeys(payload.tables, NAMES)) fail('STORED_INVALID');
    let rows = 0;
    for (const name of NAMES) {
      const records = payload.tables[name];
      if (!Array.isArray(records)) fail('STORED_INVALID');
      if ((rows += records.length) > limits.maxRows) fail('LIMIT_ROWS');
      let previous;
      for (let i = 0; i < records.length; i++) {
        const record = records[i];
        if (!exactKeys(record, ['key', 'value']) || !ordinaryObject(record.value)
          || !Object.hasOwn(record.value, DEFINITIONS[name][0])) fail('STORED_INVALID');
        try {
          if (indexedDB.cmp(record.key, record.value[DEFINITIONS[name][0]]) !== 0
            || (i > 0 && indexedDB.cmp(previous, record.key) >= 0)) fail('STORED_INVALID');
        } catch { fail('STORED_INVALID'); }
        previous = record.key;
      }
    }
    return serialized;
  }
  async function validateEnvelope(envelope, expectedDigest) {
    serialize(envelope, envelopeLimits);
    if (!exactKeys(envelope, ['version', 'digest', 'capturedAt', 'payload', 'summary'])
      || envelope.version !== 1 || !digestValid(envelope.digest)
      || envelope.digest !== expectedDigest || !instantValid(envelope.capturedAt)) fail('STORED_INVALID');
    const serialized = validatePayload(envelope.payload);
    if (await hash(serialized) !== envelope.digest) fail('HASH_MISMATCH');
    const summary = summarize(envelope.payload);
    if (serialize(summary, envelopeLimits) !== serialize(envelope.summary, envelopeLimits)) fail('STORED_INVALID');
    return { ...envelope, summary };
  }
  function projection(envelope) {
    return { digest: envelope.digest, capturedAt: envelope.capturedAt, summary: envelope.summary };
  }
  async function captureSource() {
    assertOpen();
    const observedAt = now();
    const db = await open(SOURCE_NAME);
    if (!db) return { status: 'absent', observedAt, readCompletedAt: now(), ...UNCERTAINTY };
    const payload = { version: 1, source: SCHEMA, tables: Object.fromEntries(NAMES.map(name => [name, []])) };
    try {
      // One transaction spans every store; all cursor work is synchronous in
      // IDB callbacks. No awaits can release its consistent read snapshot.
      await transaction(db, Array.from(db.objectStoreNames), 'readonly', (tx, set, abort) => {
        schemaMatches(db, tx, SCHEMA);
        const budget = makeBudget(limits);
        serialize(payload, limits, budget);
        let rows = 0;
        for (const name of NAMES) {
          const r = tx.objectStore(name).openCursor();
          r.onsuccess = () => {
            try {
              const cursor = r.result;
              if (!cursor) return;
              if (++rows > limits.maxRows) fail('LIMIT_ROWS');
              const record = { key: cursor.primaryKey, value: cursor.value };
              if (payload.tables[name].length) budget.bytes(1);
              serialize(record, limits, budget, 3);
              payload.tables[name].push(record);
              cursor.continue();
            } catch (err) { abort(err); }
          };
        }
      });
    } finally { release(db); }
    const readCompletedAt = now();
    const serialized = validatePayload(payload);
    const digest = await hash(serialized);
    return { status: 'present', observedAt, readCompletedAt, payload, digest, summary: summarize(payload) };
  }
  async function readEnvelope(digest) {
    assertOpen();
    if (!digestValid(digest)) fail('INVALID_DIGEST');
    const db = await open(JOURNAL_NAME);
    if (!db) fail('NOT_FOUND');
    let envelope;
    try {
      envelope = await transaction(db, Array.from(db.objectStoreNames), 'readonly', (tx, set) => {
        schemaMatches(db, tx, JOURNAL_SCHEMA);
        const r = tx.objectStore('snapshots').get(digest);
        r.onsuccess = () => set(r.result);
      });
    } finally { release(db); }
    if (envelope === undefined) fail('NOT_FOUND');
    return validateEnvelope(envelope, digest);
  }
  async function capture() {
    const current = await captureSource();
    if (current.status === 'absent') return freeze(current);
    const candidate = { version: 1, digest: current.digest, capturedAt: current.observedAt,
      payload: current.payload, summary: current.summary };
    const db = await open(JOURNAL_NAME, true);
    let persisted;
    try {
      persisted = await transaction(db, Array.from(db.objectStoreNames), 'readwrite', (tx, set, abort) => {
        schemaMatches(db, tx, JOURNAL_SCHEMA);
        const store = tx.objectStore('snapshots');
        const r = store.add(candidate);
        r.onsuccess = () => set(candidate);
        r.onerror = event => {
          if (r.error?.name !== 'ConstraintError') return;
          // Keep this transaction alive to read the winning immutable entry.
          event.preventDefault(); event.stopPropagation();
          try {
            const existing = store.get(candidate.digest);
            existing.onsuccess = () => set(existing.result);
          } catch (err) { abort(err); }
        };
      });
    } finally { release(db); }
    const validated = await validateEnvelope(persisted, current.digest);
    // Fresh add retains this payload reference; full envelope/hash validation
    // above still runs. Existing entries require exact comparison beyond hashes.
    if (validated.payload !== candidate.payload
      && serialize(validated.payload, limits) !== serialize(candidate.payload, limits)) fail('HASH_COLLISION');
    return freeze({ status: 'saved', observedAt: current.observedAt, readCompletedAt: current.readCompletedAt,
      ...projection(validated) });
  }
  async function read(digest) {
    const envelope = await readEnvelope(digest);
    return freeze({ ...envelope, readAt: now() });
  }
  async function listSummaries() {
    assertOpen();
    const db = await open(JOURNAL_NAME);
    if (!db) return freeze({ status: 'absent', readAt: now(), snapshots: [] });
    const envelopes = [];
    try {
      await transaction(db, Array.from(db.objectStoreNames), 'readonly', (tx, set, abort) => {
        schemaMatches(db, tx, JOURNAL_SCHEMA);
        const budget = makeBudget({ ...envelopeLimits, maxBytes: limits.maxListBytes, maxNodes: limits.maxListNodes });
        const r = tx.objectStore('snapshots').openCursor();
        r.onsuccess = () => {
          try {
            const cursor = r.result;
            if (!cursor) return;
            if (envelopes.length >= limits.maxSnapshots) fail('LIMIT_SNAPSHOTS');
            serialize(cursor.value, envelopeLimits, budget);
            envelopes.push({ key: cursor.primaryKey, value: cursor.value });
            cursor.continue();
          } catch (err) { abort(err); }
        };
      });
    } finally { release(db); }
    const snapshots = [];
    for (const { key, value } of envelopes) snapshots.push(projection(await validateEnvelope(value, key)));
    snapshots.sort((a, b) => a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1
      : a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0);
    return freeze({ status: 'present', readAt: now(), snapshots });
  }
  async function compare(digest) {
    const saved = await readEnvelope(digest);
    const savedReadAt = now();
    const current = await captureSource();
    return freeze({
      status: current.status === 'absent' ? 'absent' : current.digest === digest ? 'unchanged' : 'changed',
      saved: projection(saved), savedReadAt, readAt: now(), ...UNCERTAINTY,
      current: current.status === 'absent' ? current : {
        digest: current.digest, observedAt: current.observedAt, readCompletedAt: current.readCompletedAt, summary: current.summary,
      },
    });
  }
  function close() {
    closed = true;
    for (const db of connections) release(db);
  }
  return Object.freeze({ capture, listSummaries, read, compare, close });
}
