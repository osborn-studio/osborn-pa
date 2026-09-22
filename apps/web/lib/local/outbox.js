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

import { getDb } from './db.js';
import { safeRead, safeWrite } from './repos/_helpers.js';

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
  const db = getDb();
  if (!db) return null; // SSR / no IDB — caller should have already attempted optimistic UI

  const dedupeKey = makeDedupeKey({ entity, op, ref_id, dedupeBucket });
  const now = new Date().toISOString();

  let resultSeq = null;
  await safeWrite(async (db2) => {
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
    const existing = await db2
      .table('outbox')
      .filter((row) =>
        (row.status === OUTBOX_STATUS.pending || row.status === OUTBOX_STATUS.dead)
        && row.dedupe_key === dedupeKey,
      )
      .first();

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
      };
      await db2.table('outbox').put(merged);
      resultSeq = existing.seq;
      return;
    }

    const inserted = {
      entity,
      op,
      ref_id,
      dedupe_key: dedupeKey,
      request: { ...request, body: stringifyBody(request.body) },
      status: OUTBOX_STATUS.pending,
      attempts: 0,
      last_attempt_at: null,
      last_error: null,
      created_at: now,
      updated_at: now,
    };
    resultSeq = await db2.table('outbox').add(inserted);
  });

  notify();
  return resultSeq;
}

/** List pending entries (status='pending') sorted by seq ASC. */
export async function listPending() {
  return safeRead(async (db) => {
    const rows = await db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.pending).toArray();
    rows.sort((a, b) => a.seq - b.seq);
    return rows;
  }, []);
}

/** List dead-letter entries — caller drives the inspector UI from this. */
export async function listDead() {
  return safeRead(async (db) => {
    const rows = await db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.dead).toArray();
    rows.sort((a, b) => b.seq - a.seq);
    return rows;
  }, []);
}

/** Count of entries waiting on the wire. */
export async function pendingCount() {
  return safeRead(async (db) => db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.pending).count(), 0);
}

/** Count dead-letter entries — surfaced in SyncStatus badge. */
export async function deadCount() {
  return safeRead(async (db) => db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.dead).count(), 0);
}

async function markStatus(seq, patch, nowMs) {
  await safeWrite(async (db) => {
    const cur = await db.table('outbox').get(seq);
    if (!cur) return;
    const stamp = (typeof nowMs === 'number' ? new Date(nowMs) : new Date()).toISOString();
    await db.table('outbox').put({ ...cur, ...patch, updated_at: stamp });
  });
}

/**
 * A tab can be suspended or killed after an entry is marked in_flight but
 * before it is marked synced/pending/dead. Recover those interrupted rows on
 * every replay so reconnecting the iPhone does not leave mutations stranded.
 */
async function recoverInFlight() {
  await safeWrite(async (db) => {
    const rows = await db.table('outbox').filter((r) => r.status === OUTBOX_STATUS.inFlight).toArray();
    if (!rows.length) return;
    const now = new Date().toISOString();
    await db.table('outbox').bulkPut(rows.map((row) => ({
      ...row,
      status: OUTBOX_STATUS.pending,
      last_error: null,
      updated_at: now,
    })));
  });
}

/**
 * Drop a dead-letter entry (user clicked discard).
 */
export async function discard(seq) {
  await safeWrite(async (db) => {
    const row = await db.table('outbox').get(seq);
    if (row?.entity === 'knowledge' && row.status === OUTBOX_STATUS.dead && row.dedupe_key?.startsWith('knowledge:event:')) {
      const dependent = await db.table('outbox').filter(r => r.ref_id === row.ref_id && r.seq >= seq && r.dedupe_key?.startsWith('knowledge:event:') && ['pending','dead'].includes(r.status)).primaryKeys();
      await db.table('outbox').bulkDelete(dependent);
    } else await db.table('outbox').delete(seq);
  });
  notify();
}

/**
 * Move a dead-letter entry back to pending (user clicked retry).
 */
export async function retry(seq) {
  await safeWrite(async (db) => {
    const cur = await db.table('outbox').get(seq);
    if (!cur || cur.retryable === false) return;
    await db.table('outbox').put({
      ...cur,
      status: OUTBOX_STATUS.pending,
      attempts: 0,
      last_error: null,
      last_attempt_at: null,
      updated_at: new Date().toISOString(),
    });
  });
  notify();
}

/**
 * Garbage-collect 'synced' rows older than SYNCED_TTL_MS. Cheap; runs at the
 * end of every replay cycle.
 */
export async function gcSynced(now = Date.now()) {
  await safeWrite(async (db) => {
    const cutoff = new Date(now - SYNCED_TTL_MS).toISOString();
    const stale = await db
      .table('outbox')
      .filter((r) => r.status === OUTBOX_STATUS.synced && (r.updated_at || '') < cutoff)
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
  const wait = BACKOFF_MS[Math.min(entry.attempts - 1, BACKOFF_MS.length - 1)] || BACKOFF_MS[BACKOFF_MS.length - 1];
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
  _replayInFlight = _replayImpl(opts).finally(() => { _replayInFlight = null; });
  return _replayInFlight;
}

async function _replayImpl({
  fetcher = (typeof fetch !== 'undefined' ? fetch : null),
  now = Date.now(),
  ignoreBackoff = false,
} = {}) {
  if (!fetcher) return { attempted: 0, synced: 0, failed: 0, dead: 0 };
  const db = getDb();
  if (!db) return { attempted: 0, synced: 0, failed: 0, dead: 0 };

  await recoverInFlight();
  const pending = await listPending();
  const summary = { attempted: 0, synced: 0, failed: 0, dead: 0 };

  const blockedKnowledge = new Set((await listDead()).filter(r => r.entity === 'knowledge' && r.dedupe_key?.startsWith('knowledge:event:')).map(r => r.ref_id));
  for (const entry of pending) {
    const reliableKnowledge = entry.entity === 'knowledge' && entry.dedupe_key?.startsWith('knowledge:event:');
    if (reliableKnowledge && blockedKnowledge.has(entry.ref_id)) { summary.blocked = (summary.blocked || 0) + 1; continue; }
    if (reliableKnowledge && !isReady(entry, now, { ignoreBackoff })) blockedKnowledge.add(entry.ref_id);
    if (!isReady(entry, now, { ignoreBackoff })) continue;
    summary.attempted += 1;

    await markStatus(entry.seq, { status: OUTBOX_STATUS.inFlight }, now);
    notify();

    let ok = false;
    let error = null;
    let res = null;
    let errorCode = null, recovery = null;
    try {
      const { url, method, headers, body } = entry.request;
      res = await fetcher(url, { method, headers, body: body ?? undefined });
      ok = res && res.ok;
      if (ok && reliableKnowledge) {
        const receipt = await res.json();
        const requestBody = JSON.parse(body);
        if (receipt?.event?.event_id !== requestBody.event_id || !Number.isSafeInteger(receipt.event.state_revision)) throw new Error('Invalid reliable receipt');
        await db.transaction('rw', db.table('sync_state'), db.table('knowledge'), async () => {
          const key = `knowledge-revision:${entry.ref_id}`;
          const previous = await db.table('sync_state').get(key);
          const revision = Math.max(previous?.state_revision || 0, receipt.event.state_revision);
          await db.table('sync_state').put({ entity: key, state_revision: revision });
          await db.table('knowledge').update(entry.ref_id, { bridge_revision: revision });
        });
      }
      if (!ok) {
        error = `HTTP ${res?.status ?? 'unknown'}`;
        if (reliableKnowledge && res?.json) {
          try {
            const problem = await res.json();
            if (/^[a-z_]{1,64}$/.test(problem.error || '')) errorCode = problem.error;
            recovery = typeof problem.recovery === 'string' ? problem.recovery.slice(0,256) : null;
            if (errorCode) error = `${errorCode}${recovery ? ': '+recovery : ''}`;
          } catch { /* retain status for malformed server responses */ }
        }
      }
    } catch (e) {
      ok = false;
      error = e?.message || 'fetch failed';
    }

    const stamp = new Date(now).toISOString();
    if (ok) {
      await markStatus(entry.seq, {
        status: OUTBOX_STATUS.synced,
        last_attempt_at: stamp,
        last_error: null,
      }, now);
      summary.synced += 1;
      // Notify any per-entry callback the caller registered out-of-band.
    } else {
      if (reliableKnowledge) blockedKnowledge.add(entry.ref_id);
      const nextAttempts = (entry.attempts || 0) + 1;
      const terminal = reliableKnowledge && [400,401,403,409,422].includes(res?.status);
      const next = terminal || nextAttempts >= MAX_ATTEMPTS
        ? { status: OUTBOX_STATUS.dead, attempts: nextAttempts, last_attempt_at: stamp, last_error: error }
        : { status: OUTBOX_STATUS.pending, attempts: nextAttempts, last_attempt_at: stamp, last_error: error };
      await markStatus(entry.seq, { ...next, ...(reliableKnowledge ? { last_error_code: errorCode, recovery, retryable: !terminal } : {}) }, now);
      if (next.status === OUTBOX_STATUS.dead) summary.dead += 1;
      else summary.failed += 1;
    }
    notify();
  }

  await gcSynced(now);
  notify();
  return summary;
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
  replay,
  subscribe,
  gcSynced,
  OUTBOX_STATUS,
  MAX_ATTEMPTS,
};

export default outbox;
