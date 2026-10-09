// apps/web/lib/local/legacy-migration.js
// One-time move of the owner's pre-P0-f (unsuffixed) browser data into the
// verified user's namespace (design §3.7 "legacy 数据迁移"). Runs only under a
// VERIFIED session; without one legacy data is never touched.
//
// Order, journaled in the user's `meta` store so an interrupted run resumes:
//   1. copy      every unsent legacy outbox row (pending / in_flight / dead) is
//                copied, in seq order, into `osborn_pa_local_v1:<uid>`.outbox
//                stamped with the user id; only after that commit are exactly
//                those rows (by seq) removed from the legacy outbox. Device-only
//                durable keys are moved into the user's namespace.
//   2. replay    the copied rows are replayed under the verified session until
//                none is pending (or every one has exhausted its attempts).
//                Offline / no fetch: stop here and resume on the next load.
//   3. quarantine rows that still failed move to the user's `quarantine` store
//                (never deleted; the UI offers a JSON export).
//   4. drain     only now are the unsuffixed caches removed: the legacy cache
//                tables and localStorage keys are cleared. The legacy database
//                itself is kept as an emptied shell. A tab still running the
//                pre-upgrade bundle cannot be fenced (Dexie 4 recreates a missing
//                table and tolerates a higher version), so deleting the database
//                could lose a mutation such a tab acknowledged a moment earlier.
//                Instead every verified load reconciles the shell: rows found
//                there are imported (older than anything queued here) and then
//                removed by seq. Nothing acknowledged is ever deleted uncopied.

import Dexie from 'dexie';
import { DB_NAME, getDbForUser, openLegacyDb } from './db.js';
import { isUserId, durableStorageKey } from './scope.js';

export const META_KEY = 'legacy_migration';
/**
 * Browser-wide claim on the unsuffixed legacy source: the first VERIFIED user to
 * migrate owns it; no other account ever copies (and relabels) those mutations.
 * Registration stays closed through Phase 0 (design §3.8), so the first verified
 * session after the upgrade in this browser is the owner's. Durable, never purged.
 */
export const CLAIM_KEY = 'pa.local.legacyClaim';
export const STAGES = Object.freeze({ copied: 'copied', quarantined: 'quarantined', done: 'done' });

/** Unsuffixed cache keys deleted at the end of the migration (rebuildable from PA Cloud). */
export const LEGACY_CACHE_KEYS = Object.freeze([
  'humaner_notion_goals_cache',
  'humaner_gcal_cache',
  'pa.reader.labelling',
  'osborn.activeWorkspaceId',
]);

/**
 * Unsuffixed device-only keys moved (never deleted) into the user's durable
 * namespace: health slots, and the verdict-exposure history (which verdicts the
 * account has seen — nothing on the server can rebuild it, and losing it would
 * let a seen article be labelled "blind").
 */
export const LEGACY_DURABLE_KEYS = Object.freeze([
  'osborn-pa:life-horizon:v1:profile',
  'osborn-pa:life-horizon:v1:signals',
  'osborn-pa:life-horizon:v1:authorization',
  'pa.reader.verdictSeen',
]);

const MAX_REPLAY_ROUNDS = 6;

// Accessing `localStorage` itself can throw (SecurityError under some browser
// policies). A storage failure must only defer the migration, never surface as
// an exception to the session scope: resolve the store through this guard.
function safeLocalStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}
const storeOf = (storage) => (storage === undefined ? safeLocalStorage() : storage);

function hasLegacyKeys(storage) {
  try {
    return [...LEGACY_CACHE_KEYS, ...LEGACY_DURABLE_KEYS].some((k) => storage?.getItem(k) != null);
  } catch { return false; }
}

/**
 * Claim the legacy source for `userId` in localStorage (first verified user wins).
 * true = ours, false = another account holds it, null = localStorage cannot
 * record a claim (unavailable or full) — callers then use the IndexedDB claim.
 */
export function claimLegacySource(userId, storage, { create = true } = {}) {
  if (!isUserId(userId)) return false;
  storage = storeOf(storage);
  if (!storage) return null;
  try {
    const current = storage.getItem(CLAIM_KEY);
    if (current) return current === userId;
    if (!create) return null; // unclaimed here; the caller consults the legacy database first
    storage.setItem(CLAIM_KEY, userId);
    const readback = storage.getItem(CLAIM_KEY);
    return readback === userId ? true : readback ? false : null;
  } catch { return null; }
}

/**
 * Durable fallback for the claim when localStorage cannot hold it: a row in the
 * legacy database's own sync_state (shared by every account, exists exactly when
 * there is something to claim). true = ours, false = another account's,
 * null = IndexedDB unavailable too.
 */
export async function claimLegacySourceInDb(userId, { create = true } = {}) {
  if (!isUserId(userId)) return false;
  try {
    if (!(await legacyDbExists())) return true; // nothing to claim
    const legacy = openLegacyDb();
    if (!legacy) return null;
    try {
      await legacy.open();
      return await legacy.transaction('rw', legacy.table('sync_state'), async () => {
        const row = await legacy.table('sync_state').get('legacy_claim');
        if (row?.user_id) return row.user_id === userId;
        if (!create) return null; // unclaimed
        await legacy.table('sync_state').put({ entity: 'legacy_claim', user_id: userId, claimed_at: new Date().toISOString() });
        return true;
      });
    } finally { legacy.close(); }
  } catch { return null; }
}

/**
 * Resolve ownership of the legacy source, reconciling BOTH claim stores before
 * granting it: an existing claim in either store (localStorage, or the legacy
 * database when localStorage was unavailable at the time) is honored, and a
 * fresh claim is recorded in both. true = ours, false = another account's,
 * null = no store can hold a claim.
 */
export async function resolveLegacyClaim(userId, storage) {
  storage = storeOf(storage);
  const local = claimLegacySource(userId, storage, { create: false });
  if (local === false) return false;
  const inDb = await claimLegacySourceInDb(userId); // honors an existing row, otherwise claims
  if (inDb === false) return false;
  if (inDb === null && local === null) return null;
  if (local === null) claimLegacySource(userId, storage); // mirror the (new or confirmed) claim locally, best effort
  return true;
}

/** Resolve the claim, then adopt the owner's device-only keys. Returns the number of keys moved. */
export async function adoptLegacyDurableKeys(userId, storage) {
  storage = storeOf(storage);
  if (!storage || !isUserId(userId)) return 0;
  if ((await resolveLegacyClaim(userId, storage)) !== true) return 0;
  return moveLegacyDurableKeys(userId, storage);
}

/**
 * Move the unsuffixed device-only keys into `userId`'s durable namespace —
 * only for the user who holds the legacy claim (never another account's
 * health data). Idempotent (a legacy key is only ever moved, never deleted
 * while unmoved), so it is safe to run at every verified sign-in until
 * nothing is left.
 */
export function moveLegacyDurableKeys(userId, storage) {
  storage = storeOf(storage);
  // Read-only check: the claim must already have been resolved (resolveLegacyClaim) so a local
  // claim is never minted for an account that the legacy database says is not the owner.
  if (!storage || claimLegacySource(userId, storage, { create: false }) !== true) return 0;
  let moved = 0;
  for (const key of LEGACY_DURABLE_KEYS) {
    try {
      const value = storage?.getItem(key);
      if (value == null) continue;
      const target = durableStorageKey(key, userId);
      const existing = storage.getItem(target);
      if (existing == null) {
        storage.setItem(target, value);
      } else if (existing !== value) {
        // The user already saved this slot in the new namespace (e.g. offline, under a provisional
        // session) before the legacy copy could be adopted. The legacy envelope is the only copy of
        // its previous values: keep it whole under a durable conflict key, then fill in the fields
        // the newer value lacks. Nothing is removed before both writes succeeded.
        storage.setItem(durableStorageKey(`${key}:conflict`, userId), value);
        const merged = mergeDurableValues(key, existing, value);
        if (merged) storage.setItem(target, merged);
      }
      storage.removeItem(key);
      moved += 1;
    } catch { /* leave the legacy key in place; retried on the next run */ }
  }
  return moved;
}

/**
 * Key-aware merge of a legacy durable value into the one already saved under the
 * new namespace. The verdict-exposure history is a set: the result is the
 * deduplicated union (an article seen under either must never be labelled
 * "blind"). Health slots are envelopes: newer wins per field, legacy fills gaps.
 */
export function mergeDurableValues(key, existingRaw, legacyRaw) {
  if (key === 'pa.reader.verdictSeen') return mergeSeenLists(existingRaw, legacyRaw);
  return mergeEnvelopes(existingRaw, legacyRaw);
}

const SEEN_LIMIT = 2000; // same bound as useLabellingMode
export function mergeSeenLists(existingRaw, legacyRaw) {
  const list = (raw) => { try { const v = JSON.parse(raw); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : null; } catch { return null; } };
  const existing = list(existingRaw), legacy = list(legacyRaw);
  if (!existing && !legacy) return null;
  const union = [...new Set([...(legacy || []), ...(existing || [])])];
  return JSON.stringify(union.slice(-SEEN_LIMIT));
}

/** Newer envelope wins per field; legacy fields it lacks are kept. Null when the shapes do not merge. */
export function mergeEnvelopes(existingRaw, legacyRaw) {
  try {
    const existing = JSON.parse(existingRaw), legacy = JSON.parse(legacyRaw);
    const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if (!plain(existing) || !plain(legacy) || !plain(existing.value) || !plain(legacy.value)) return null;
    return JSON.stringify({ ...existing, value: { ...legacy.value, ...existing.value } });
  } catch { return null; }
}

function removeLegacyCaches(storage) {
  for (const key of LEGACY_CACHE_KEYS) { try { storage?.removeItem(key); } catch { /* best effort */ } }
}

// `indexedDB.databases()` is a pure existence check. (Dexie.exists opens the
// database in dynamic mode, which creates-then-deletes a missing one and can
// interfere with a concurrent schema open; it is deliberately not used here.)
// Browsers without `databases()` report true: opening the legacy database then
// creates an empty one at worst, which the final step deletes again.
async function legacyDbExists() {
  try {
    if (typeof indexedDB === 'undefined') return false;
    if (typeof indexedDB.databases !== 'function') return true;
    return (await indexedDB.databases()).some((d) => d.name === DB_NAME);
  } catch { return true; }
}

/**
 * Clear the legacy database's cache tables (rebuildable from PA Cloud) and its
 * bookkeeping rows except the claim/generation row. The database shell stays:
 * see step 4 above. Returns false when the shell could not be opened (retried).
 */
async function drainLegacyCacheTables() {
  if (!(await legacyDbExists())) return true;
  const legacy = openLegacyDb();
  if (!legacy) return false;
  try {
    await legacy.open();
    await legacy.transaction('rw', ['knowledge', 'goals', 'schedule', 'sync_state'].map((t) => legacy.table(t)), async () => {
      for (const t of ['knowledge', 'goals', 'schedule']) await legacy.table(t).clear();
      const keep = new Set(['legacy_claim']);
      const stale = (await legacy.table('sync_state').toCollection().primaryKeys()).filter((k) => !keep.has(k));
      if (stale.length) await legacy.table('sync_state').bulkDelete(stale);
    });
    return true;
  } catch { return false; } finally { legacy.close(); }
}

/**
 * Place legacy rows among the user's queue by intent (see intentStampOf): each
 * goes right after the last scoped row whose last intent precedes its own and
 * before the next row, with fractional, unique keys. Rows with no usable
 * timestamp, or older than every scoped row, go before everything (negative
 * keys, in their legacy order). `existing` are the user's current outbox rows.
 */
function placeByIntent(existing, rows) {
  const sorted = [...existing].sort((a, b) => a.seq - b.seq);
  const seqs = sorted.map((r) => r.seq);
  const negatives = seqs.filter((q) => q < 0);
  const negativeTail = negatives.length ? Math.max(...negatives) : -1;
  const gapOf = (row) => {
    const at = intentStampOf(row);
    let lo = negativeTail;
    // Every row with a usable intent counts as a predecessor — including rows imported earlier, so
    // successive late imports after a scoped edit keep their own order (1 → 1.5 → 1.75, never 1.25).
    if (at !== null) for (const r of sorted) { const rs = intentStampOf(r); if (rs !== null && rs <= at) lo = Math.max(lo, r.seq); }
    const above = seqs.filter((q) => q > lo);
    // Below the negative tail the gap is capped at 0 (keys stay negative); otherwise it ends at the next key.
    const hi = Math.min(...(above.length ? [Math.min(...above)] : []), ...(lo < 0 ? [0] : [lo + 1]));
    return { lo, hi };
  };
  const groups = new Map(); // lo → rows in legacy order
  for (const row of rows) { const { lo, hi } = gapOf(row); if (!groups.has(lo)) groups.set(lo, { hi, rows: [] }); groups.get(lo).rows.push(row); }
  const placed = [];
  for (const [lo, { hi, rows: group }] of groups) group.forEach((row, index) => placed.push({ ...row, seq: lo + (hi - lo) * ((index + 1) / (group.length + 1)) }));
  return placed;
}

// Each legacy database instance carries a generation id in its own sync_state
// (written by the first copy). A re-created database has a new generation, so
// its restarted sequence numbers are never mistaken for rows already copied.
async function legacyGeneration(legacy, { create = true } = {}) {
  return legacy.transaction('rw', legacy.table('sync_state'), async () => {
    const row = await legacy.table('sync_state').get('legacy_claim');
    if (row?.generation) return row.generation;
    if (!create) return null;
    const generation = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`);
    await legacy.table('sync_state').put({ ...(row || { entity: 'legacy_claim' }), entity: 'legacy_claim', generation });
    return generation;
  });
}
const bodyOf = (row) => { const b = row?.request?.body; return b == null ? null : typeof b === 'string' ? b : JSON.stringify(b); };

async function copyLegacyOutbox(db, userId, { _afterCopy } = {}) {
  if (!(await legacyDbExists())) return 0;
  const legacy = openLegacyDb();
  if (!legacy) return 0;
  try {
    await legacy.open();
    const generation = await legacyGeneration(legacy);
    const rows = (await legacy.table('outbox').filter((r) => r.status !== 'synced').toArray()).sort((a, b) => a.seq - b.seq);
    const snapshot = rows.map((r) => ({ seq: r.seq, body: bodyOf(r), status: r.status }));
    const copied = await db.transaction('rw', db.table('outbox'), db.table('meta'), async () => {
      // Another tab may have copied first; transactions on this database serialize, so this check is decisive.
      if (await db.table('meta').get(META_KEY)) return false;
      // Legacy mutations are usually older than anything queued in this namespace (edits made under a
      // provisional session before verification) — but not always: an old tab may have edited a record
      // after the new bundle did. They are placed by intent, like late imports; with nothing scoped
      // queued they all get negative keys in their original order.
      const existing = await db.table('outbox').toArray();
      const prepared = rows.map((row) => {
        const { seq, ...rest } = row;
        return {
          ...rest,
          user_id: userId,
          legacy_seq: seq,
          legacy_generation: generation,
          legacy_body: bodyOf(row), // payload at copy time: a later update by an old tab is detectable
          legacy_migrated: true,
          // An interrupted in-flight attempt stays in_flight: replay's recoverInFlight marks it attempted
          // and (for ordered knowledge) ambiguous, exactly as it would have in the legacy database.
          status: row.status,
        };
      });
      await db.table('outbox').bulkAdd(placeByIntent(existing, prepared));
      await db.table('meta').put({ key: META_KEY, stage: STAGES.copied, copied: rows.length, legacy_generation: generation, copied_at: new Date().toISOString() });
      return true;
    });
    // Lost the race to another tab: ITS snapshot was copied, not necessarily ours (an old tab may have
    // added a row in between). Drain nothing; the winner's reconcile imports whatever it did not see.
    if (!copied) return 0;
    if (typeof _afterCopy === 'function') await _afterCopy(); // test seam: an old tab acting between copy and drain
    // Durably copied: remove exactly these rows from the source, each only if it is still the row we
    // copied. Anything an old tab writes later has a new seq, and a row it changed meanwhile stays for
    // the next reconcile; nothing is ever removed before being copied.
    await drainCopiedLegacyRows(legacy, snapshot);
    return snapshot.length;
  } finally { legacy.close(); }
}

/**
 * Delete the copied rows from the legacy outbox — inside one legacy write
 * transaction, re-reading each row and deleting it only when payload and status
 * still equal the snapshot we copied. An old tab's dedupe merge can update a row
 * in place (same seq, newer payload); such a row is left for reconciliation,
 * which updates or re-imports our copy before draining it.
 */
async function drainCopiedLegacyRows(legacy, snapshot) {
  if (!snapshot.length) return 0;
  try {
    return await legacy.transaction('rw', legacy.table('outbox'), async () => {
      let deleted = 0;
      for (const snap of snapshot) {
        const current = await legacy.table('outbox').get(snap.seq);
        if (!current) continue;
        if (bodyOf(current) === snap.body && current.status === snap.status) { await legacy.table('outbox').delete(snap.seq); deleted += 1; }
      }
      return deleted;
    });
  } catch { return 0; } // re-reconciled by identity on the next run
}

/**
 * Run (or resume) the migration for `userId`. `replay` is the outbox replay
 * function (injected to avoid a module cycle). Returns
 * `{ status: 'none'|'deferred'|'done'|'unavailable', quarantined, copied }`.
 */
export async function runLegacyMigration(options = {}) {
  const { userId, verified = true } = options;
  if (!verified || !isUserId(userId)) return { status: 'unavailable', quarantined: 0, copied: 0 };
  // One tab at a time where Web Locks exist; the journal checks inside each
  // transaction keep the steps idempotent where they do not.
  if (globalThis.navigator?.locks?.request) {
    return navigator.locks.request(`osborn-pa-legacy-migration:${userId}`, () => migrate(options));
  }
  return migrate(options);
}

// A rejected fetch (TypeError: Failed to fetch / Load failed / network error /
// timeout) means the transport is unavailable, not that the server refused the
// mutation: such a round must not consume the retry budget or end in quarantine.
const TRANSPORT_FAILURE = /failed to fetch|load failed|networkerror|network request failed|fetch failed|timed out|timeout|ECONN|ENOTFOUND/i;
export function isTransportFailure(message) { return TRANSPORT_FAILURE.test(String(message || '')); }

async function migrate({ userId, replay, storage, _afterCopy }) {
  storage = storeOf(storage);
  const db = getDbForUser(userId);
  if (!db) return { status: 'unavailable', quarantined: 0, copied: 0 };
  const claim = await resolveLegacyClaim(userId, storage);
  if (claim === null) return { status: 'unavailable', quarantined: 0, copied: 0 };
  if (claim === false) return { status: 'claimed-by-other', quarantined: 0, copied: 0 };

  let meta = await db.table('meta').get(META_KEY);
  if (meta?.stage === STAGES.done) {
    // Finished earlier — unless a tab still running the pre-upgrade bundle wrote to the shell since.
    if (!(await legacyDbExists()) || !(await reconcileLateLegacyWrites(db, userId))) return { status: 'done', quarantined: meta.quarantined || 0, copied: meta.copied || 0 };
    meta = await db.table('meta').get(META_KEY); // back to `copied`: replay, quarantine, drain again below
  }

  if (!meta) {
    if (!(await legacyDbExists()) && !hasLegacyKeys(storage)) {
      await db.table('meta').put({ key: META_KEY, stage: STAGES.done, copied: 0, quarantined: 0, done_at: new Date().toISOString() });
      return { status: 'none', quarantined: 0, copied: 0 };
    }
    const copied = await copyLegacyOutbox(db, userId, { _afterCopy });
    meta = await db.table('meta').get(META_KEY);
    if (!meta) { // no legacy database: only unsuffixed keys to handle
      meta = { key: META_KEY, stage: STAGES.copied, copied, copied_at: new Date().toISOString() };
      await db.table('meta').put(meta);
    }
  }
  // Resumable on its own: runs at every stage until the migration is done.
  moveLegacyDurableKeys(userId, storage);

  if (meta.stage === STAGES.copied) {
    // Before replaying: pick up what an old tab wrote or synced since the snapshot (no double sends).
    await reconcileLateLegacyWrites(db, userId);
    const isLegacyOpen = (r) => r.legacy_migrated && (r.status === 'pending' || r.status === 'in_flight');
    const legacyPending = () => db.table('outbox').filter(isLegacyOpen).count();
    for (let round = 0; round < MAX_REPLAY_ROUNDS && (await legacyPending()) > 0; round++) {
      if (typeof replay !== 'function') break;
      if (globalThis.navigator?.onLine === false) break; // known offline: resume on the next load
      // Snapshot the retry budget: an offline round is rolled back, not counted.
      const before = new Map((await db.table('outbox').filter(isLegacyOpen).toArray()).map((r) => [r.seq, r]));
      let summary = null;
      // Accelerated retries apply to imported rows only: the user's own queued edits keep their normal backoff.
      try { summary = await replay({ ignoreBackoff: true, filter: (entry) => !!entry.legacy_migrated }); } catch { summary = null; }
      if (summary && !summary.attempted && summary.waiting) {
        // Every remaining import waits behind a scoped edit of the same record (placed by intent):
        // one ordinary round lets those predecessors go, then the imports follow.
        try { summary = await replay({}); } catch { summary = null; }
        if (summary?.attempted) continue;
      }
      if (!summary || !summary.attempted) break; // no fetcher / no scope / nothing sendable: resume on the next load
      const after = await db.table('outbox').filter((r) => r.legacy_migrated && before.has(r.seq)).toArray();
      const touched = after.filter((r) => (r.attempts || 0) > (before.get(r.seq).attempts || 0) || r.status === 'dead');
      // Per entry: a transport failure gets its retry budget back (the server never saw it);
      // a server refusal keeps counting. If nothing but transport failures happened, stop here.
      const transportFailed = touched.filter((r) => r.status !== 'synced' && isTransportFailure(r.last_error));
      if (transportFailed.length) {
        await db.table('outbox').bulkPut(transportFailed.map((r) => {
          const prev = before.get(r.seq);
          return { ...r, status: prev.status === 'in_flight' ? 'pending' : prev.status, attempts: prev.attempts || 0, last_attempt_at: prev.last_attempt_at || null, last_error: prev.last_error || null };
        }));
        if (transportFailed.length === touched.length) break; // transport unavailable: resume on the next load
      }
    }
    // Ordered knowledge chains: a pending successor behind a dead predecessor for the same item can
    // never be sent (replay blocks it on purpose). The whole chain is exported, in order, instead of
    // leaving the migration deferred forever.
    await markChainsBlockedByDeadPredecessor(db);
    if ((await legacyPending()) > 0) return { status: 'deferred', quarantined: 0, copied: meta.copied || 0 };

    await db.transaction('rw', db.table('outbox'), db.table('quarantine'), db.table('meta'), async () => {
      const current = await db.table('meta').get(META_KEY);
      if (current?.stage !== STAGES.copied) return; // another tab already quarantined
      const all = await db.table('outbox').toArray();
      // An unresolved (ambiguous) legacy knowledge row is the ordering barrier prepareReader relies
      // on (the same protection canDiscard gives) — for a newer mutation of that item queued now OR
      // later. It is exported to the quarantine like any failed row but stays in the queue (dead,
      // retryable from the sync inspector); removing it would let a later status change overtake a
      // delivery that is still unresolved.
      const isBarrier = (r) => isOrderedRow(r) && blocksSuccessors(r);
      const dead = all.filter((r) => r.legacy_migrated && r.status === 'dead');
      const stamp = new Date().toISOString();
      for (const row of dead) {
        const { seq, ...rest } = row;
        if (isBarrier(row)) {
          if (!row.legacy_barrier_exported) {
            await db.table('quarantine').add({ ...rest, outbox_seq: seq, quarantined_at: stamp, barrier_kept_in_queue: true });
            await db.table('outbox').put({ ...row, legacy_barrier_exported: true });
          }
          continue;
        }
        await db.table('quarantine').add({ ...rest, outbox_seq: seq, quarantined_at: stamp });
        await db.table('outbox').delete(seq);
      }
      await db.table('meta').put({ ...current, stage: STAGES.quarantined, quarantined: dead.length, quarantined_at: stamp });
    });
    meta = await db.table('meta').get(META_KEY);
  }

  if (meta.stage === STAGES.quarantined) {
    if (moveLegacyDurableKeys(userId, storage) === 0 && LEGACY_DURABLE_KEYS.some((k) => { try { return storage?.getItem(k) != null; } catch { return false; } })) {
      return { status: 'deferred', quarantined: meta.quarantined || 0, copied: meta.copied || 0 }; // storage write failed; keep the legacy keys
    }
    // Last look: anything written to the legacy outbox since our snapshot is imported first.
    if (await reconcileLateLegacyWrites(db, userId)) return { status: 'deferred', quarantined: meta.quarantined || 0, copied: (meta.copied || 0) + 1 };
    removeLegacyCaches(storage);
    if (!(await drainLegacyCacheTables())) return { status: 'deferred', quarantined: meta.quarantined || 0, copied: meta.copied || 0 };
    await db.table('meta').put({ ...meta, stage: STAGES.done, done_at: new Date().toISOString() });
  }
  return { status: 'done', quarantined: meta.quarantined || 0, copied: meta.copied || 0 };
}

// Ordered knowledge rows — the same classification replay uses (outbox.js): bridge
// events (`knowledge:event:` dedupe keys) and Reader status mutations (/api/knowledge-read).
const isBridgeRow = (r) => r.entity === 'knowledge' && String(r.dedupe_key || '').startsWith('knowledge:event:');
const isReaderRow = (r) => r.request?.url === '/api/knowledge-read' && !isBridgeRow(r);
const isOrderedRow = (r) => isBridgeRow(r) || isReaderRow(r);
const isLegacyBridge = (r) => r.legacy_migrated && isBridgeRow(r);
const isLegacyReader = (r) => r.legacy_migrated && isReaderRow(r);
const isLegacyOrdered = (r) => r.legacy_migrated && isOrderedRow(r);
function orderedItem(r) {
  let body = r.request?.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  const id = body?.id ?? r.ref_id;
  return typeof id === 'string' ? id.toLowerCase() : String(id);
}
// A dead row blocks every later row of the same item unless it is a Reader mutation the server
// definitively rejected (prepareReader skips those), mirroring replay's ordering rule.
const blocksSuccessors = (r) => r.status === 'dead' && !(isLegacyReader(r) && r.knowledge_rejected && !r.knowledge_ambiguous);

async function markChainsBlockedByDeadPredecessor(db) {
  const rows = (await db.table('outbox').filter(isLegacyOrdered).toArray()).sort((a, b) => a.seq - b.seq);
  const deadItems = new Map(); // item → seq of the first blocking dead row
  for (const r of rows) if (blocksSuccessors(r) && !deadItems.has(orderedItem(r))) deadItems.set(orderedItem(r), r.seq);
  const blocked = rows.filter((r) => (r.status === 'pending' || r.status === 'in_flight') && deadItems.has(orderedItem(r)) && deadItems.get(orderedItem(r)) < r.seq);
  if (!blocked.length) return 0;
  const stamp = new Date().toISOString();
  await db.table('outbox').bulkPut(blocked.map((r) => ({ ...r, status: 'dead', last_error: 'blocked by an unreplayable earlier change to the same item', updated_at: stamp })));
  return blocked.length;
}

// Databases whose legacy copy stage is known to be complete (meta row present): final, memoized.
const copyKnownDone = new WeakSet();

/**
 * True while this user's legacy outbox still has to be copied into `db`: the
 * unsuffixed database exists, nobody else holds the claim, and the copy stage
 * has not been journaled. Ordinary replay must not send anything in that state:
 * the legacy rows are OLDER than whatever is queued here, and once a newer
 * mutation has reached the server no sequence number can put the older one back
 * in front of it. (Offline there is nothing to send anyway; on reconnect the
 * verified scope triggers the copy, whose own replay then flushes both in order.)
 */
export async function legacyCopyPending(db, userId, storage) {
  if (!db || !isUserId(userId) || copyKnownDone.has(db)) return false;
  storage = storeOf(storage);
  try {
    if (await db.table('meta').get(META_KEY)) { copyKnownDone.add(db); return false; }
    if (!(await legacyDbExists())) return false;
    let claim = null;
    try { claim = storage?.getItem(CLAIM_KEY) || null; } catch { claim = null; }
    if (claim) return claim === userId; // another account's legacy data is not ours to wait for
    // No localStorage claim: consult the legacy database's claim without creating one (the
    // migration claims). Unclaimed → wait (the migration runs right after verification);
    // another account's → not ours; no store at all → never wedge the queue.
    const inDb = await claimLegacySourceInDb(userId, { create: false });
    return inDb !== false;
  } catch { return false; } // an unreadable journal must not wedge the queue
}

/**
 * A tab still running the pre-upgrade bundle can write to the legacy database
 * after the copy snapshot (or even re-create it after deletion). Before the
 * legacy database is deleted, and whenever it is found again after `done`,
 * reconcile:
 *   - legacy rows not yet copied (unknown legacy_seq, not synced) are imported as
 *     late additions: newer than the first legacy batch, older than anything
 *     queued here → fractional seqs in (-1, 0);
 *   - legacy rows the old tab meanwhile marked synced make our copy synced too,
 *     so nothing is sent twice.
 * Returns the number of late rows imported; the caller then re-runs replay and
 * quarantine before deleting.
 */
async function reconcileLateLegacyWrites(db, userId) {
  if (!(await legacyDbExists())) return 0;
  const legacy = openLegacyDb();
  if (!legacy) return 0;
  let late = 0;
  let drained = [];
  try {
    await legacy.open();
    const generation = await legacyGeneration(legacy); // a re-created database gets a fresh one
    const legacyRows = (await legacy.table('outbox').toArray()).sort((a, b) => a.seq - b.seq);
    await db.transaction('rw', db.table('outbox'), db.table('quarantine'), db.table('meta'), async () => {
      const meta = (await db.table('meta').get(META_KEY)) || { key: META_KEY, stage: STAGES.copied, copied: 0 };
      const sameGeneration = meta.legacy_generation === generation;
      // Identity = (generation, legacy_seq). Rows of another generation are never "already copied".
      const ours = new Map();
      if (sameGeneration) {
        for (const r of await db.table('outbox').filter((x) => x.legacy_migrated && x.legacy_generation === generation).toArray()) ours.set(r.legacy_seq, { table: 'outbox', row: r });
        for (const r of await db.table('quarantine').filter((x) => x.legacy_migrated && x.legacy_generation === generation).toArray()) if (!ours.has(r.legacy_seq)) ours.set(r.legacy_seq, { table: 'quarantine', row: r });
      }
      const additions = [];
      const stamp = new Date().toISOString();
      for (const r of legacyRows) {
        const mine = ours.get(r.seq);
        if (!mine) { if (r.status !== 'synced') additions.push(r); continue; }
        if (r.status === 'synced') {
          // The old tab's receipt covers exactly the payload we copied; a row whose payload changed
          // since (never merged here by enqueue, but guard anyway) still has to be sent.
          if (mine.table === 'outbox' && mine.row.status !== 'synced' && bodyOf(mine.row) === mine.row.legacy_body) {
            await db.table('outbox').put({ ...mine.row, status: 'synced', last_error: null, updated_at: stamp, legacy_synced_elsewhere: true });
          }
          continue;
        }
        // Same row, newer payload (the old tab merged a later edit into it): its intent moved, so it is
        // re-placed by that intent like any addition — never updated in place at its old position.
        if (bodyOf(r) !== mine.row.legacy_body) {
          if (mine.table === 'outbox' && mine.row.status !== 'synced') await db.table('outbox').delete(mine.row.seq);
          additions.push(r); // (if ours already went out with the old payload, the newer edit still has to)
        }
      }
      if (additions.length) {
        // A late row (written by an old tab after our copy) is NOT necessarily older than what the new
        // bundle queued meanwhile: placed by intent (placeByIntent), so the actual edit order is
        // preserved across both queues.
        const existing = await db.table('outbox').toArray();
        const prepared = additions.map((row) => {
          const { seq, ...rest } = row;
          return { ...rest, user_id: userId, legacy_seq: seq, legacy_generation: generation, legacy_body: bodyOf(row), legacy_migrated: true, legacy_late: true, imported_at: stamp };
        });
        await db.table('outbox').bulkAdd(placeByIntent(existing, prepared));
        late = additions.length;
      }
      if (late || !sameGeneration) {
        await db.table('meta').put({ ...meta, key: META_KEY, stage: late ? STAGES.copied : meta.stage, legacy_generation: generation, copied: (meta.copied || 0) + late, late: (meta.late || 0) + late, late_at: late ? stamp : meta.late_at });
      }
      drained = legacyRows.filter((r) => additions.includes(r) || ours.has(r.seq)).map((r) => ({ seq: r.seq, body: bodyOf(r), status: r.status }));
    });
    await drainCopiedLegacyRows(legacy, drained);
  } finally { legacy.close(); }
  return late;
}

/**
 * The legacy shell stays writable for tabs still running the pre-upgrade bundle.
 * Before ordinary replay sends anything, rows found there are imported (they are
 * older than the user's queue) so a newer mutation can never overtake them.
 * Cheap when the shell does not exist or is empty; no-op for another account's
 * claim or before the first copy (the migration gate handles that case).
 * Returns the number of rows imported.
 */
export async function importLateLegacyRows(db, userId, storage) {
  if (!db || !isUserId(userId)) return 0;
  try {
    if (!(await legacyDbExists())) return 0;
    const meta = await db.table('meta').get(META_KEY);
    if (!meta) return 0; // never copied yet: legacyCopyPending gates replay until the migration ran
    storage = storeOf(storage);
    let claim = null;
    try { claim = storage?.getItem(CLAIM_KEY) || null; } catch { claim = null; }
    if (claim ? claim !== userId : (await claimLegacySourceInDb(userId, { create: false })) === false) return 0;
    const legacy = openLegacyDb();
    if (!legacy) return 0;
    let rows = 0;
    try { await legacy.open(); rows = await legacy.table('outbox').count(); } finally { legacy.close(); }
    if (!rows) return 0;
    return await reconcileLateLegacyWrites(db, userId);
  } catch { return 0; } // never wedge the queue on a broken shell
}

/**
 * The time of the last user intent on a queue row. The new bundle stamps
 * `intent_at` on every insert and merge. A row from the pre-upgrade bundle has
 * no such stamp: its enqueue merge sets updated_at and clears last_attempt_at,
 * while every retry refreshes updated_at and sets last_attempt_at — so with no
 * attempt since the last merge, updated_at IS the last intent; after an attempt
 * the last intent is somewhere in [created_at, last_attempt_at] and created_at
 * is taken (conservative: a scoped edit made since then wins).
 */
export function intentStampOf(row) {
  const parse = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null);
  if (!row) return null;
  const explicit = parse(row.intent_at);
  if (explicit !== null) return explicit;
  if (row.last_attempt_at == null) return parse(row.updated_at) ?? parse(row.created_at);
  return parse(row.created_at);
}

/** Rows in the user's quarantine store (never deleted automatically). */
export async function listQuarantine(userId) {
  const db = getDbForUser(userId);
  if (!db) return [];
  try { return await db.table('quarantine').toArray(); } catch { return []; }
}

/** JSON export of the quarantine store for the user to keep. */
export async function exportQuarantine(userId) {
  const rows = await listQuarantine(userId);
  return JSON.stringify({ exported_at: new Date().toISOString(), user_id: userId, count: rows.length, rows }, null, 2);
}

/** Test seam: the copy stage alone (used to exercise the lost-race path). */
export const _copyLegacyOutboxForTests = (db, userId) => copyLegacyOutbox(db, userId);
