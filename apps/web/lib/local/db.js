// apps/web/lib/local/db.js
// L1 Local Operational Store — IndexedDB via Dexie.
//
// Design 2026-10-09 §3.7 (I10): one database per verified user,
// `osborn_pa_local_v1:<uid>`. `getDb()` returns the database of the current
// scope (lib/local/scope.js) or null when no user is known — nothing is read
// from IndexedDB without a session. The unsuffixed `osborn_pa_local_v1` is the
// legacy single-owner database; `openLegacyDb()` opens it for migration only.
//
// Two classes of stores:
//   caches   knowledge / goals / schedule / sync_state — rebuildable from PA
//            Cloud, cleared on sign-out (`clearUserCacheTables`).
//   durable  outbox (pending mutations: the IDB write is the user's durable
//            acknowledgement and may be the only copy), quarantine (legacy
//            mutations that could not be replayed), meta (migration state).
//            Never cleared automatically.
//
// SSR safety: Dexie touches IndexedDB on construction. We lazy-resolve the
// instances so importing this module on the Next.js server does not blow up;
// non-browser callers receive `null` and must guard.
//
// Test safety: vitest runs in a Node environment. Tests import
// `fake-indexeddb/auto` and call `setScope({ userId })` before repo calls.

import Dexie from 'dexie';
import { DB_BASE_NAME, dbName, getScopeUserId, isUserId } from './scope.js';

export const DB_NAME = DB_BASE_NAME; // legacy (unsuffixed) database name
export const DB_VERSION = 1;

// Legacy single-owner schema (also the first five stores of every user database).
export const STORES = Object.freeze({
  knowledge: 'id, status, folder, created_at, updated_at, _dirty',
  goals: 'id, column, done, archived, updated_at, _dirty',
  schedule: 'id, date, timeStart, status, updated_at, _dirty',
  outbox: '++seq, entity, op, ref_id, status, attempts, last_attempt_at',
  sync_state: 'entity',
});

export const USER_STORES = Object.freeze({
  ...STORES,
  quarantine: '++id, legacy_seq, entity, status',
  meta: 'key',
});

export const CACHE_TABLES = Object.freeze(['knowledge', 'goals', 'schedule', 'sync_state']);
export const DURABLE_TABLES = Object.freeze(['outbox', 'quarantine', 'meta']);

const instances = new Map(); // uid → Dexie
let _failed = false;

function hasIndexedDB() {
  return typeof indexedDB !== 'undefined';
}

function buildUserDb(userId) {
  const db = new Dexie(dbName(userId));
  db.version(DB_VERSION).stores(USER_STORES);
  return db;
}

/**
 * Returns the Dexie instance of `userId` (default: the current scope user), or
 * null when IndexedDB is absent (SSR), no user is known, or a previous open
 * crashed (fail fast in repos).
 */
export function getDbForUser(userId) {
  if (_failed) return null;
  if (!isUserId(userId)) return null;
  if (!hasIndexedDB()) return null;
  let db = instances.get(userId);
  if (db) return db;
  try {
    db = buildUserDb(userId);
    instances.set(userId, db);
    return db;
  } catch (err) {
    _failed = true;
    if (typeof console !== 'undefined') {
      console.warn('[local/db] failed to open IndexedDB:', err?.message || err);
    }
    return null;
  }
}

export function getDb() {
  return getDbForUser(getScopeUserId());
}

/**
 * The legacy unsuffixed database, opened exactly as the pre-upgrade bundle
 * opens it (schema v1 → native version 10). Not cached: callers close it.
 * Used by legacy-migration.js; tests also use it to seed legacy data and to
 * stand in for an old tab. (Dexie 4 heals a missing table on reopen, so a
 * version or schema change cannot fence old bundles; the migration therefore
 * never deletes this database — it drains it, see legacy-migration.js.)
 */
export function openLegacyDb() {
  if (!hasIndexedDB()) return null;
  const db = new Dexie(DB_NAME);
  db.version(DB_VERSION).stores(STORES);
  return db;
}


/** Clear the user's cache tables; pending mutations, quarantine and meta stay. */
export async function clearUserCacheTables(userId) {
  const db = getDbForUser(userId);
  if (!db) return false;
  try {
    await db.transaction('rw', CACHE_TABLES.map((t) => db.table(t)), async () => {
      for (const t of CACHE_TABLES) await db.table(t).clear();
    });
    return true;
  } catch (err) {
    if (typeof console !== 'undefined') console.warn('[local/db] cache clear failed:', err?.message || err);
    return false;
  }
}

/**
 * Test helper: drop the instances (does NOT delete IDB rows). Real test
 * isolation should also call `Dexie.delete(dbName(uid))` from the test setup.
 */
export function _resetDbSingletonForTests() {
  for (const db of instances.values()) { try { db.close(); } catch { /* already closed */ } }
  instances.clear();
  _failed = false;
}

/**
 * Convenience: return a sync_state row for an entity.
 * Returns `{ entity, last_pulled_at: null, cursor: null }` when missing.
 */
export async function readSyncState(entity) {
  const db = getDb();
  if (!db) return { entity, last_pulled_at: null, cursor: null };
  const row = await db.table('sync_state').get(entity);
  return row || { entity, last_pulled_at: null, cursor: null };
}

/**
 * Convenience: persist a sync_state row.
 */
export async function writeSyncState(entity, patch) {
  const db = getDb();
  if (!db) return;
  const prev = (await db.table('sync_state').get(entity)) || { entity };
  await db.table('sync_state').put({ ...prev, ...patch, entity });
}
