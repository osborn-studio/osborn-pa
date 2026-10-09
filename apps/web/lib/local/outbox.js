// apps/web/lib/local/outbox.js
// Phase B — offline write queue.
//
// Design:
//   - Mutations enqueued before the network attempt. UI never blocks on the
//     wire; optimistic IDB writes via the existing repos give 0ms feedback.
//   - Each entry carries its own request shape: { url, method, headers, body }.
//     The replay loop just executes that request — the queue does not know
//     about Notion vs Supabase, so the Phase C migration won't need to
//     rewrite outbox semantics.
//   - Dedupe key = `${entity}:${op}:${ref_id || ''}:${dedupeBucket || ''}`.
//     If a queued entry with the same dedupeKey is still pending, we MERGE
//     payloads (last-writer-wins on overlapping fields). This collapses
//     drag-then-drag-again and quick toggles into a single round-trip.
//   - Statuses: 'pending' (waiting for network), 'in_flight' (replay running),
//     'synced' (done — kept for a short audit tail then GC'd), 'dead' (gave
//     up after MAX_ATTEMPTS — surfaced in the dead-letter inspector).
//   - Backoff: linear initially (1s, 5s, 30s), then we mark dead. We keep it
//     simple — Phase E PowerSync will subsume this.
//   - Hooks: subscribers get notified on enqueue / status change so the
//     SyncStatus badge can update without polling.
//   - Per-user (design §3.7, I10): the queue lives in the signed-in user's
//     database (`osborn_pa_local_v1:<uid>`); every entry carries `user_id`, the
//     user who created it. Replay sends only entries whose `user_id` matches
//     the current session and stops when no user is known (sign-out), leaving
//     everything in place. Pending mutations are never deleted silently.

import { getDb } from './db.js';
import { getScopeUserId } from './scope.js';
import { ensureScope } from './session-scope.js';
import { legacyCopyPending, importLateLegacyRows } from './legacy-migration.js';
import { safeRead, safeWrite, readIn, writeIn } from './repos/_helpers.js';
import { createReaderEventUuid, readerStatusBucket } from './knowledge-reader-status.js';

export const OUTBOX_STATUS = Object.freeze({
  pending: 'pending',
  inFlight: 'in_flight',
  synced: 'synced',
  dead: 'dead',
});

export const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [1_000, 5_000, 30_000];
const SYNCED_TTL_MS = 30 * 60_000; // keep last 30min of synced rows for audit

const subscribers = new Set();

/** Subscribe to outbox state changes. Returns an unsubscribe function. */
export function subscribe(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

function notify() {
  for (const fn of subscribers) {
    try { fn(); } catch (e) { /* ignore subscriber errors */ }
  }
}

function makeDedupeKey({ entity, op, ref_id, dedupeBucket }) {
  return `${entity}:${op}:${ref_id || ''}:${dedupeBucket || ''}`;
}

function shallowMergePayload(prev, next) {
  if (!prev || typeof prev !== 'object') return next;
  if (!next || typeof next !== 'object') return prev;
  // For HTTP body merge — last-writer-wins per field, payloads are flat patches.
  const prevBody = parseBody(prev.body);
  const nextBody = parseBody(next.body);
  const merged = { ...prevBody, ...nextBody };
  return { ...prev, ...next, body: stringifyBody(merged) };
}

function parseBody(body) {
  if (body == null) return {};
  if (typeof body === 'object') return body;
  try { return JSON.parse(body); } catch { return {}; }
}

function stringifyBody(obj) {
  if (obj == null) return null;
  return typeof obj === 'string' ? obj : JSON.stringify(obj);
}

// Reader receipts make attempted requests immutable. Keep this specialization
// local to knowledge-read; other retained queues keep their existing semantics.
function isBridge(entry) {
  return entry?.entity === 'knowledge' && entry.dedupe_key?.startsWith('knowledge:event:');
}
function isReader(entry) {
  return entry?.request?.url === '/api/knowledge-read' && !isBridge(entry);
}
function isOrderedKnowledge(entry) { return isReader(entry) || isBridge(entry); }
function readerItem(entry) {
  const id = parseBody(entry.request.body).id;
  return typeof id === 'string' ? id.toLowerCase() : id;
}
function readerRejected(entry) { return entry.knowledge_rejected && !entry.knowledge_ambiguous; }
function readerAttempted(entry) {
  return !!(entry.knowledge_attempted || entry.attempts || entry.last_attempt_at
    || entry.status === OUTBOX_STATUS.inFlight || entry.status === OUTBOX_STATUS.dead);
}
async function enqueueReader(db, entry, userId) {
  const body = parseBody(entry.request.body);
  const request = { ...entry.request, body: stringifyBody({ ...body, event_uuid: body.event_uuid || createReaderEventUuid() }) };
  let seq = null;
  const written = await writeIn(db, async () => db.transaction('rw', db.table('outbox'), async () => {
    const rows = await db.table('outbox').filter(r => isReader(r) && readerItem(r) === readerItem(entry) && r.status !== OUTBOX_STATUS.synced).toArray();
    const last = rows.sort((a, b) => b.seq - a.seq)[0];
    const stamp = new Date().toISOString();
    for (const row of rows) {
      if (readerRejected(row)) await db.table('outbox').put({ ...row, knowledge_superseded: true, updated_at: stamp });
    }
    // Only the tail can coalesce: archive also changes read, so crossing a
    // different bucket would change the meaning/order of the user's intents.
    const lastBody = last && parseBody(last.request.body);
    const lastBucket = readerStatusBucket(lastBody?.status);
    if (last && last.status === OUTBOX_STATUS.pending && !readerAttempted(last) && !last.legacy_migrated
      && lastBody.event_uuid && lastBucket
      && last.dedupe_key === makeDedupeKey({ ...last, dedupeBucket: lastBucket })
      && last.dedupe_key === entry.dedupe_key) {
      seq = last.seq;
      await db.table('outbox').put({ ...last, request, updated_at: stamp, intent_at: stamp });
    } else {
      seq = await db.table('outbox').add({ ...entry, request, user_id: userId, status: OUTBOX_STATUS.pending,
        attempts: 0, created_at: stamp, updated_at: stamp, intent_at: stamp });
    }
  }));
  if (written !== true) return null;
  // The successful IDB transaction is the durable acknowledgement. A newer
  // concurrent intent may legitimately replace this tail before a readback;
  // that is coalescing, not a storage failure. prepareReader still reads back
  // the exact immutable UUID/body before sending to the network.
  notify();
  return seq;
}

// Upgrade legacy bodies and mark the attempt in one durable transaction BEFORE
// fetch. Read back because safeWrite absorbs failures. Re-read the current tail
// body rather than sending a stale replay snapshot after a concurrent enqueue.
async function prepareReader(db, seq, now) {
  let prepared = null;
  const written = await writeIn(db, async () => db.transaction('rw', db.table('outbox'), async () => {
    const current = await db.table('outbox').get(seq);
    if (!current || current.status !== OUTBOX_STATUS.pending || readerRejected(current) || current.knowledge_superseded) return;
    const earlier = await db.table('outbox').filter(r => isOrderedKnowledge(r) && readerItem(r) === readerItem(current)
      && r.seq < seq && r.status !== OUTBOX_STATUS.synced && !(isReader(r) && readerRejected(r))).first();
    if (earlier) return;
    const body = parseBody(current.request.body);
    prepared = { ...current, knowledge_attempted: true, status: OUTBOX_STATUS.inFlight,
      knowledge_ambiguous: !!current.knowledge_ambiguous || (!body.event_uuid && readerAttempted(current)),
      last_attempt_at: new Date(now).toISOString(),
      request: { ...current.request, body: stringifyBody({ ...body, event_uuid: body.event_uuid || createReaderEventUuid() }) } };
    await db.table('outbox').put(prepared);
  }));
  if (written !== true || !prepared) return null;
  const persisted = await readIn(db, () => db.table('outbox').get(seq), null);
  return persisted?.status === OUTBOX_STATUS.inFlight && persisted.knowledge_attempted
    && persisted.request.body === prepared.request.body ? persisted : null;
}

function isLegacyUnversionedGoalColumnPatch(entry) {
  if (entry?.entity !== 'goals' || entry?.op !== 'patch') return false;
  const method = String(entry.request?.method || '').toUpperCase();
  if (method !== 'PATCH') return false;
  const body = parseBody(entry.request?.body);
  return body.column !== undefined && !body.ifUnmodifiedSince;
}

/**
 * Enqueue a mutation. If an existing pending entry has the same dedupe key,
 * its payload is merged (last-writer-wins on overlapping body fields) and the
 * existing seq is reused. Returns the seq of the queued entry.
 *
 * Shape:
 *   {
 *     entity:        'schedule' | 'goals' | 'knowledge',
 *     op:            'patch' | 'create' | 'delete',
 *     ref_id:        canonical id (string | null for create),
 *     request:       { url, method, headers?, body? },
 *     dedupeBucket?: optional extra key (e.g. for content fields),
 *     onApplied?:    fn(response) — called when the entry transitions to synced
 *   }
 */
export async function enqueue({ entity, op, ref_id = null, request, dedupeBucket = null }) {
  if (!entity || !op || !request || !request.url || !request.method) {
    throw new Error('outbox.enqueue: entity, op, and request{url, method} are required');
  }
  if (!getScopeUserId()) await ensureScope();
  const db = getDb();
  if (!db) return null; // SSR / no IDB / no session user — caller should have already attempted optimistic UI
  // Owner and database are captured together: an account switch during the
  // dedupe query below must not stamp another user's id into this database.
  const userId = getScopeUserId();

  const dedupeKey = makeDedupeKey({ entity, op, ref_id, dedupeBucket });
  if (isReader({ request })) return enqueueReader(db, { entity, op, ref_id, request, dedupe_key: dedupeKey }, userId);
  const now = new Date().toISOString();

  let resultSeq = null;
  await writeIn(db, async (db2) => {
    // 2026-05-18 (design doc 35) — dedupe MUST include DEAD entries.
    //
    // The original code only matched status==='pending'. If a request
    // failed the 3-attempt budget it moved to status='dead'; the user's
    // next edit on the same record would then enqueue a NEW row instead
    // of merging into the existing dead one. Over weeks of flaky network
    // + repeated edits on the same record, dozens of dead entries pile
    // up for the same ref_id. When the user clicks 重试 or anything
    // bulk-replays, all those entries fire at once and Chrome exhausts
    // its socket pool (net::ERR_INSUFFICIENT_RESOURCES).
    //
    // Fix: also match status==='dead'. When merging, reset status to
    // pending + reset attempts to 0 (the user is, by definition,
    // signalling they want this to retry — they wouldn't be editing the
    // same record again otherwise; the previous failure budget is moot).
    // Merge into the NEWEST matching row (highest seq): an imported legacy row with the same key
    // sits at a negative seq ahead of the user's later edit, and the latest intent must stay last.
    // Imported legacy rows are excluded: a post-import edit stays a separate (later) entry, so an
    // old tab's receipt for the legacy request can never acknowledge an edit that was not sent.
    const matching = await db2
      .table('outbox')
      .filter((row) =>
        (row.status === OUTBOX_STATUS.pending || row.status === OUTBOX_STATUS.dead)
        && row.dedupe_key === dedupeKey && !row.legacy_migrated,
      )
      .toArray();
    let existing = matching.sort((a, b) => b.seq - a.seq)[0];
    // An imported legacy mutation of the same record placed AFTER the match (by intent) must stay
    // between it and this newer edit: merging would move this edit ahead of it, so append instead.
    if (existing) {
      const intervening = await db2.table('outbox').filter((row) => row.legacy_migrated && row.seq > existing.seq
        && (row.status === OUTBOX_STATUS.pending || row.status === OUTBOX_STATUS.inFlight)
        && row.entity === entity && row.ref_id != null && row.ref_id === ref_id).count();
      if (intervening) existing = null;
    }

    if (existing) {
      const wasDead = existing.status === OUTBOX_STATUS.dead;
      const merged = {
        ...existing,
        request: shallowMergePayload(existing.request, request),
        status: OUTBOX_STATUS.pending,
        attempts: wasDead ? 0 : existing.attempts,
        last_attempt_at: null,
        last_error: null,
        updated_at: now,
        intent_at: now, // the user's latest intent on this record (updated_at also moves on retries)
      };
      await db2.table('outbox').put(merged);
      resultSeq = existing.seq;
      return;
    }

    const inserted = {
      entity,
      op,
      ref_id,
      user_id: userId,
      dedupe_key: dedupeKey,
      request: { ...request, body: stringifyBody(request.body) },
      status: OUTBOX_STATUS.pending,
      attempts: 0,
      last_attempt_at: null,
      last_error: null,
      created_at: now,
      updated_at: now,
      intent_at: now,
    };
    resultSeq = await db2.table('outbox').add(inserted);
  });

  notify();
  return resultSeq;
}

async function listPendingIn(db) {
  return readIn(db, async () => {
    const rows = await db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.pending).toArray();
    rows.sort((a, b) => a.seq - b.seq);
    return rows;
  }, []);
}

async function listDeadIn(db) {
  return readIn(db, async () => {
    const rows = await db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.dead).toArray();
    rows.sort((a, b) => b.seq - a.seq);
    return rows;
  }, []);
}

/** List pending entries (status='pending') sorted by seq ASC. */
export async function listPending() {
  return safeRead((db) => listPendingIn(db), []);
}

/** List dead-letter entries — caller drives the inspector UI from this. */
export async function listDead() {
  return safeRead((db) => listDeadIn(db), []);
}

/** Count of entries waiting on the wire. */
export async function pendingCount() {
  return safeRead(async (db) => db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.pending).count(), 0);
}

/** Count dead-letter entries — surfaced in SyncStatus badge. */
export async function deadCount() {
  return safeRead(async (db) => db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.dead).count(), 0);
}

async function markStatus(db, seq, patch, nowMs) {
  await writeIn(db, async () => db.transaction('rw', db.table('outbox'), async () => {
    const cur = await db.table('outbox').get(seq);
    if (!cur) return;
    if (isReader(cur) && patch.knowledge_rejected) {
      patch = { ...patch, knowledge_rejected: !cur.knowledge_ambiguous };
      if (patch.knowledge_rejected) {
        const newer = await db.table('outbox').filter(r => isReader(r)
          && readerItem(r) === readerItem(cur) && r.seq > seq).first();
        if (newer) patch.knowledge_superseded = true;
      }
    }
    const stamp = (typeof nowMs === 'number' ? new Date(nowMs) : new Date()).toISOString();
    await db.table('outbox').put({ ...cur, ...patch, updated_at: stamp });
  }));
}

/**
 * A tab can be suspended or killed after an entry is marked in_flight but
 * before it is marked synced/pending/dead. Recover those interrupted rows on
 * every replay so reconnecting the iPhone does not leave mutations stranded.
 */
async function recoverInFlight(db, include) {
  await writeIn(db, async () => db.transaction('rw', db.table('outbox'), async () => {
    const rows = await db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.inFlight && include(r)).toArray();
    if (!rows.length) return;
    const now = new Date().toISOString();
    await db.table('outbox').bulkPut(rows.map((row) => ({
      ...row,
      status: OUTBOX_STATUS.pending,
      ...(isOrderedKnowledge(row) ? { knowledge_attempted: true, knowledge_ambiguous: true, knowledge_rejected: false } : {}),
      last_error: null,
      updated_at: now,
    })));
  }));
}

/**
 * Drop a dead-letter entry (user clicked discard).
 */
export function canDiscard(row) {
  return !((isReader(row) && readerAttempted(row) && !readerRejected(row) || isBridge(row) && (row.knowledge_ambiguous || row.knowledge_ambiguous === undefined && readerAttempted(row))) && row.status !== OUTBOX_STATUS.synced);
}

export function canRetry(row) { return (row?.retryable !== false || isBridge(row) && row.knowledge_ambiguous === undefined && readerAttempted(row)) && !(isReader(row) && row.knowledge_superseded); }

export async function discard(seq) {
  await safeWrite(async (db) => db.transaction('rw', db.table('outbox'), async () => {
    const row = await db.table('outbox').get(seq);
    // An ambiguous receipt cannot be discarded and then overtaken by successors.
    if (!canDiscard(row)) {
      await db.table('outbox').put({ ...row, last_error: 'Reader status is unresolved. Retry this request before later changes to this item can sync.' });
      return;
    }
    if (isBridge(row) && row.status === OUTBOX_STATUS.dead) {
      const dependent = await db.table('outbox').filter(r => isBridge(r) && r.ref_id === row.ref_id
        && r.seq >= seq && ['pending', 'dead'].includes(r.status)).primaryKeys();
      await db.table('outbox').bulkDelete(dependent);
    } else await db.table('outbox').delete(seq);
  }));
  notify();
}

/**
 * Move a dead-letter entry back to pending (user clicked retry).
 */
export async function retry(seq) {
  await safeWrite(async (db) => db.transaction('rw', db.table('outbox'), async () => {
    const cur = await db.table('outbox').get(seq);
    if (!cur || !canRetry(cur)) return;
    if (isReader(cur) && readerRejected(cur)) {
      const newer = await db.table('outbox').filter(r => isReader(r)
        && readerItem(r) === readerItem(cur) && r.seq > seq).first();
      if (newer) {
        await db.table('outbox').put({ ...cur, knowledge_superseded: true });
        return;
      }
    }
    await db.table('outbox').put({
      ...cur,
      ...(isReader(cur) && readerAttempted(cur) ? { knowledge_attempted: true } : {}),
      ...(isReader(cur) ? { knowledge_rejected: false } : {}),
      status: OUTBOX_STATUS.pending,
      attempts: 0,
      last_error: null,
      last_attempt_at: null,
      updated_at: new Date().toISOString(),
    });
  }));
  notify();
}

/**
 * Garbage-collect 'synced' rows older than SYNCED_TTL_MS. Cheap; runs at the
 * end of every replay cycle.
 */
export async function gcSynced(now = Date.now()) {
  await safeWrite((db) => gcSyncedIn(db, now));
}

async function gcSyncedIn(db, now) {
  await writeIn(db, async () => {
    const cutoff = new Date(now - SYNCED_TTL_MS).toISOString();
    // Imported legacy rows are the receipts the migration reconciles against the legacy database
    // (so a mutation the old tab still lists as unsent is not replayed again): keep them until the
    // migration is done and the legacy source deleted.
    let migrationDone = true;
    try { const meta = await db.table('meta').get('legacy_migration'); migrationDone = !meta || meta.stage === 'done'; } catch { migrationDone = true; }
    const stale = await db
      .table('outbox')
      .filter((r) => r.status === OUTBOX_STATUS.synced && (r.updated_at || '') < cutoff && (migrationDone || !r.legacy_migrated))
      .primaryKeys();
    if (stale.length) await db.table('outbox').bulkDelete(stale);
  });
}

/**
 * Decide if an entry is allowed to attempt right now. Honors backoff so a
 * just-failed entry doesn't get retried on the very next tick.
 */
function isReady(entry, now, { ignoreBackoff = false } = {}) {
  if (entry.status !== OUTBOX_STATUS.pending) return false;
  if (ignoreBackoff) return true;
  if (!entry.last_attempt_at) return true;
  const wait = BACKOFF_MS[Math.max(0, Math.min((entry.attempts || 0) - 1, BACKOFF_MS.length - 1))];
  return now - new Date(entry.last_attempt_at).getTime() >= wait;
}

/**
 * Replay all eligible pending entries serially. Caller injects a fetcher for
 * test isolation; default uses globalThis.fetch.
 *
 * Returns a summary `{ attempted, synced, failed, dead }`.
 */
// 2026-05-18 (design doc 35) — single-flight guard.
// Without this, multiple concurrent replay() callers (heartbeat +
// focus event + retry-burst) each iterate the pending list in
// parallel; even though each loop awaits its own fetch serially,
// the pool of in-flight fetches across replays could open dozens of
// sockets and trip Chrome's ERR_INSUFFICIENT_RESOURCES.
let _replayInFlight = null;

/**
 * Replay all eligible pending entries serially. Caller injects a fetcher for
 * test isolation; default uses globalThis.fetch.
 *
 * Returns a summary `{ attempted, synced, failed, dead }`. Concurrent
 * callers share the in-flight promise — the second caller awaits the
 * same summary the first one is computing.
 */
export async function replay(opts = {}) {
  // Single-flight: coalesce concurrent calls onto the same promise.
  if (_replayInFlight) return _replayInFlight;
  _replayInFlight = (async () => {
    // Unrelated traffic does not acquire the reader lock. Never wait for
    // another tab: its reader pass may be stalled or suspended.
    if (globalThis.navigator?.locks?.request) {
      const summary = await _replayImpl(opts, entry => !isOrderedKnowledge(entry));
      const readerSummary = await navigator.locks.request('osborn-knowledge-reader-outbox', { ifAvailable: true },
        lock => lock ? _replayImpl(opts, isOrderedKnowledge) : null);
      if (readerSummary) for (const key of Object.keys(readerSummary)) summary[key] = (summary[key] || 0) + readerSummary[key];
      return summary;
    }
    // Without Web Locks retain tab-local single flight and atomic IDB reader
    // preparation. Cross-tab behavior depends on browser lock support.
    return _replayImpl(opts);
  })().finally(() => { _replayInFlight = null; });
  return _replayInFlight;
}

async function _replayImpl({
  fetcher = (typeof fetch !== 'undefined' ? fetch : null),
  now = Date.now(),
  ignoreBackoff = false,
  readerTimeoutMs = 30_000,
  filter = null, // optional predicate: only matching entries are considered (e.g. the legacy migration's imported rows)
} = {}, includePass = () => true) {
  const include = typeof filter === 'function' ? (entry) => includePass(entry) && filter(entry) : includePass;
  if (!fetcher) return { attempted: 0, synced: 0, failed: 0, dead: 0 };
  if (!getScopeUserId()) await ensureScope();
  const userId = getScopeUserId();
  const db = getDb();
  if (!db || !userId) return { attempted: 0, synced: 0, failed: 0, dead: 0 }; // signed out: replay stops, entries stay
  // Upgrade in progress: older legacy mutations are not in this queue yet; sending newer ones first
  // could overwrite them on the server. The migration's own replay flushes everything once copied.
  if (await legacyCopyPending(db, userId)) return { attempted: 0, synced: 0, failed: 0, dead: 0, deferred_legacy: 1 }; // numeric: summaries of the two replay passes are added
  // The legacy shell stays writable for pre-upgrade tabs: anything they queued since is older than
  // this queue and is imported (negative seq) before anything here is sent.
  await importLateLegacyRows(db, userId);

  // Every status write below is bound to `db`, the database of the user this
  // replay started for: an account switch while a request is in flight must not
  // touch the next user's queue (sequence numbers restart per database).
  await recoverInFlight(db, include);
  const allPending = await listPendingIn(db);
  const pending = allPending.filter(include);
  const summary = { attempted: 0, synced: 0, failed: 0, dead: 0 };

  const blockedKnowledge = new Set((await listDeadIn(db)).filter(isBridge).map(r => r.ref_id));
  // Per-record order holds across the WHOLE queue, whatever this pass may send: a mutation waits
  // while an earlier pending mutation of the same record (imported legacy row placed by intent,
  // a row in backoff, or one outside this pass's filter) is still unsent. Sending the newer one
  // first and the older one later would overwrite the user's latest change. The set of resolved
  // predecessors grows within the pass, so a successor follows its predecessor in the same replay.
  // Ordered knowledge rows (Reader / bridge) enforce their own per-item order below and are not
  // counted here; `waiting` is a benign wait, distinct from `blocked` (a dead predecessor).
  const resolved = new Set();
  const earlierUnsent = (entry) => !isOrderedKnowledge(entry) && allPending.some((r) => r.seq < entry.seq && !resolved.has(r.seq)
    && r.entity === entry.entity && r.ref_id != null && r.ref_id === entry.ref_id);
  for (let entry of pending) {
    if (earlierUnsent(entry)) {
      summary.waiting = (summary.waiting || 0) + 1;
      continue;
    }
    // The scope changed under us (sign-out / account switch): stop; nothing is sent under another session.
    if (getScopeUserId() !== userId) break;
    // An entry created by another user is never sent under this session; it stays in its own namespace.
    if (entry.user_id && entry.user_id !== userId) { summary.refused = (summary.refused || 0) + 1; continue; }
    const reliableKnowledge = isBridge(entry);
    if (reliableKnowledge && blockedKnowledge.has(entry.ref_id)) { summary.blocked = (summary.blocked || 0) + 1; continue; }
    if (reliableKnowledge && !isReady(entry, now, { ignoreBackoff })) blockedKnowledge.add(entry.ref_id);
    if (!isReady(entry, now, { ignoreBackoff })) continue;
    if (reliableKnowledge) {
      const earlier = await db.table('outbox').filter(r => isOrderedKnowledge(r) && readerItem(r) === readerItem(entry)
        && r.seq < entry.seq && r.status !== OUTBOX_STATUS.synced && !(isReader(r) && readerRejected(r))).first();
      if (earlier) { blockedKnowledge.add(entry.ref_id); summary.blocked = (summary.blocked || 0) + 1; continue; }
    }
    if (isReader(entry)) {
      entry = await prepareReader(db, entry.seq, now);
      if (!entry) continue;
    }
    summary.attempted += 1;

    if (isLegacyUnversionedGoalColumnPatch(entry)) {
      await markStatus(db, entry.seq, {
        status: OUTBOX_STATUS.dead,
        attempts: MAX_ATTEMPTS,
        last_attempt_at: new Date(now).toISOString(),
        last_error: 'unversioned goal column patch blocked as stale',
      }, now);
      summary.dead += 1;
      notify();
      continue;
    }

    if (!isReader(entry)) await markStatus(db, entry.seq, { status: OUTBOX_STATUS.inFlight, ...(reliableKnowledge ? { knowledge_attempted: true } : {}) }, now);
    notify();
    // Last check before the wire: a sign-out during the preparation above leaves the entry queued.
    if (getScopeUserId() !== userId) {
      await markStatus(db, entry.seq, { status: OUTBOX_STATUS.pending, ...(isReader(entry) ? { knowledge_ambiguous: !!entry.knowledge_ambiguous } : {}) }, now);
      summary.attempted -= 1;
      break;
    }

    let ok = false;
    let error = null;
    let res = null;
    let terminal = false;
    let errorCode = null, recovery = null, durablyRejected = false;
    try {
      const send = async (signal) => {
        const { url, method, headers, body } = entry.request;
        const response = await fetcher(url, { method, headers, body: body ?? undefined, ...(signal ? { signal } : {}) });
        const result = { res: response, ok: !!response?.ok, error: null, terminal: false };
        if (!result.ok) {
          result.error = `HTTP ${response?.status ?? 'unknown'}`;
          if (isReader(entry) && response?.status >= 400 && response.status < 500 && ![408,429].includes(response.status)) {
            result.terminal = true;
            try {
              const detail = await response.json();
              if (typeof detail?.error === 'string' && /^[A-Z_]{1,80}$/.test(detail.error)) result.error = detail.error;
            } catch { /* keep bounded HTTP status when the response is not our API */ }
          }
        }
        return result;
      };
      ({ res, ok, error, terminal } = await (isOrderedKnowledge(entry) ? readerWithTimeout(send, readerTimeoutMs) : send()));
      if (ok && isReader(entry) && typeof res.json === 'function') {
        const receipt = await readerWithTimeout(() => res.json(), readerTimeoutMs);
        if (receipt?.bridge_revision !== undefined) {
          if (receipt.event_uuid !== parseBody(entry.request.body).event_uuid || !Number.isSafeInteger(receipt.bridge_revision) || receipt.bridge_revision < 0) throw new Error('Invalid reader receipt');
          await rememberRevision(db, entry.ref_id, receipt.bridge_revision);
        }
      }
      if (ok && reliableKnowledge) {
        const receipt = await readerWithTimeout(() => res.json(), readerTimeoutMs);
        const requestBody = parseBody(entry.request.body);
        if (receipt?.event?.event_id !== requestBody.event_id || !Number.isSafeInteger(receipt.event.state_revision)
          || receipt.event.state_revision !== requestBody.expected_revision + 1) throw new Error('Invalid reliable receipt');
        await rememberRevision(db, entry.ref_id, receipt.event.state_revision);
      }
      if (!ok && reliableKnowledge) {
        terminal = [400,403,409,422].includes(res?.status);
        try {
          const problem = await res.json();
          if (/^[a-z_]{1,64}$/.test(problem.error || '')) errorCode = problem.error;
          durablyRejected = terminal && problem.event_absent === true && problem.event_id === parseBody(entry.request.body).event_id;
          recovery = typeof problem.recovery === 'string' ? problem.recovery.slice(0,256) : null;
          if (errorCode) error = `${errorCode}${recovery ? ': ' + recovery : ''}`;
        } catch { /* retain HTTP status for malformed errors */ }
      }
    } catch (e) {
      ok = false;
      error = e?.message || 'fetch failed';
    }

    const stamp = new Date(now).toISOString();
    if (ok) {
      await markStatus(db, entry.seq, {
        status: OUTBOX_STATUS.synced,
        last_attempt_at: stamp,
        last_error: null,
      }, now);
      summary.synced += 1;
      resolved.add(entry.seq);
      // Notify any per-entry callback the caller registered out-of-band.
    } else {
      const nextAttempts = terminal ? MAX_ATTEMPTS : (entry.attempts || 0) + 1;
      const next = nextAttempts >= MAX_ATTEMPTS
        ? { status: OUTBOX_STATUS.dead, attempts: nextAttempts, last_attempt_at: stamp, last_error: error }
        : { status: OUTBOX_STATUS.pending, attempts: nextAttempts, last_attempt_at: stamp, last_error: error };
      if (isReader(entry)) {
        next.knowledge_rejected = terminal && !entry.knowledge_ambiguous;
        if (!terminal) next.knowledge_ambiguous = true;
      }
      if (reliableKnowledge) {
        blockedKnowledge.add(entry.ref_id);
        Object.assign(next, { last_error_code: errorCode, recovery,
          knowledge_ambiguous: !durablyRejected && (!!entry.knowledge_ambiguous || (!terminal && res?.status !== 401)),
          retryable: !durablyRejected && (!terminal || !!entry.knowledge_ambiguous) });
      }
      await markStatus(db, entry.seq, next, now);
      if (next.status === OUTBOX_STATUS.dead) { summary.dead += 1; resolved.add(entry.seq); }
      else summary.failed += 1;
    }
    notify();
  }

  await gcSyncedIn(db, now);
  notify();
  return summary;
}

async function rememberRevision(db, id, confirmed) {
  await db.transaction('rw', db.table('sync_state'), db.table('knowledge'), async () => {
    const key = `knowledge-revision:${id}`;
    const previous = await db.table('sync_state').get(key);
    const revision = Math.max(previous?.state_revision || 0, confirmed);
    await db.table('sync_state').put({ entity: key, state_revision: revision });
    await db.table('knowledge').update(id, { bridge_revision: revision });
  });
}

async function readerWithTimeout(send, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Reader status request timed out; delivery is unresolved'));
      controller.abort();
    }, timeoutMs);
  });
  try { return await Promise.race([send(controller.signal), timeout]); }
  finally { clearTimeout(timer); }
}

/** Test helper: drop everything. */
export async function _resetForTests() {
  await safeWrite(async (db) => { await db.table('outbox').clear(); });
}

const outbox = {
  enqueue,
  listPending,
  listDead,
  pendingCount,
  deadCount,
  retry,
  discard,
  canDiscard,
  canRetry,
  replay,
  subscribe,
  gcSynced,
  OUTBOX_STATUS,
  MAX_ATTEMPTS,
};

export default outbox;
