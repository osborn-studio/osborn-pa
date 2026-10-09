// apps/web/lib/local/repos/_helpers.js
// Shared helpers for L1 repositories.
// Repo design (Phase A — read-only cache):
//   - getCached*  — read IDB synchronously-ish, return [] when missing/SSR.
//                   Never throws.
//   - replace*    — write a fresh snapshot of rows from a network fetch.
//                   Never throws — repo failures must not break the UI.
//   - All writes guard against missing IndexedDB so SSR + first-render are safe.
//   - Every read/write first resolves the storage scope (lib/local/session-scope.js):
//     without a session user there is no database and nothing is read (I10).
//
// Phase B will add `enqueueOutbox` + replay; not implemented here.

import { getDb, getDbForUser } from '../db.js';
import { getScopeUserId } from '../scope.js';
import { ensureScope } from '../session-scope.js';

/**
 * Run an IDB read inside a try/catch. Always resolves to `fallback` when the
 * DB is unavailable or throws.
 */
export async function safeRead(fn, fallback) {
  if (!getScopeUserId()) await ensureScope(); // no session user → no database → fallback
  const db = getDb();
  if (!db) return fallback;
  try {
    return await fn(db);
  } catch (err) {
    if (typeof console !== 'undefined') {
      console.warn('[local/repo] read failed:', err?.message || err);
    }
    return fallback;
  }
}

/**
 * Same as safeRead/safeWrite but against an explicitly captured database:
 * a long-running operation (outbox replay) must keep writing to the database
 * it started with even if the session user changes underneath it.
 */
export async function readIn(db, fn, fallback) {
  if (!db) return fallback;
  try {
    return await fn(db);
  } catch (err) {
    if (typeof console !== 'undefined') console.warn('[local/repo] read failed:', err?.message || err);
    return fallback;
  }
}

export async function writeIn(db, fn) {
  if (!db) return false;
  try {
    await fn(db);
    return true;
  } catch (err) {
    if (typeof console !== 'undefined') console.warn('[local/repo] write failed:', err?.message || err);
    return false;
  }
}

/**
 * Run an IDB write inside a try/catch. Resolves regardless of failure.
 */
export async function safeWrite(fn, { userId } = {}) {
  // `userId`: write to that user's database regardless of the current scope
  // (a response captured for one account must never land in another's cache).
  if (userId) return writeIn(getDbForUser(userId), fn);
  if (!getScopeUserId()) await ensureScope();
  const db = getDb();
  if (!db) return false;
  try {
    await fn(db);
    return true;
  } catch (err) {
    if (typeof console !== 'undefined') {
      console.warn('[local/repo] write failed:', err?.message || err);
    }
    return false;
  }
}

/**
 * Stamp the entity's sync_state with the current timestamp. Used after a
 * successful network fetch so SyncStatus.jsx can show "上次同步 xx 秒前".
 */
export async function stampSync(entity, extra = {}, { userId } = {}) {
  await safeWrite(async (db) => {
    const prev = (await db.table('sync_state').get(entity)) || { entity };
    await db.table('sync_state').put({ ...prev, last_pulled_at: new Date().toISOString(), ...extra, entity });
  }, { userId });
}

/**
 * Replace all rows in a table whose primary key matches the incoming items.
 * Existing rows with non-matching keys are NOT deleted — that requires a
 * scoped clear which the per-repo replace functions handle when needed.
 */
export async function bulkUpsert(table, items, { stamp = true, userId } = {}) {
  return safeWrite(async (db) => {
    const now = stamp ? new Date().toISOString() : null;
    const rows = items.map((it) => (now ? { ...it, _cachedAt: now } : it));
    await db.table(table).bulkPut(rows);
  }, { userId });
}
