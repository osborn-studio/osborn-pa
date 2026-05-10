// apps/web/lib/local/db.js
// L1 Local Operational Store — IndexedDB via Dexie.
// Phase A schema v1: read cache for knowledge / goals / schedule.
// outbox + sync_state are declared in v1 so Phase B can populate them
// without a schema migration.
//
// SSR safety: Dexie touches IndexedDB on construction. We lazy-resolve the
// db singleton so importing this module on the Next.js server (e.g. during
// route compilation) does not blow up. Browser-only consumers always get a
// real Dexie instance; non-browser callers receive `null` and must guard.
//
// Test safety: vitest runs in a Node environment. Tests should import
// `fake-indexeddb/auto` before the first repo call to install a global
// IndexedDB shim. `getDb()` will then create a real Dexie database against
// the shim.

import Dexie from 'dexie';

export const DB_NAME = 'osborn_pa_local_v1';
export const DB_VERSION = 1;

export const STORES = Object.freeze({
  knowledge: 'id, status, folder, created_at, updated_at, _dirty',
  goals: 'id, column, done, archived, updated_at, _dirty',
  schedule: 'id, date, timeStart, status, updated_at, _dirty',
  outbox: '++seq, entity, op, ref_id, status, attempts, last_attempt_at',
  sync_state: 'entity',
});

let _db = null;
let _failed = false;

function hasIndexedDB() {
  return typeof indexedDB !== 'undefined';
}

function buildDb() {
  const db = new Dexie(DB_NAME);
  db.version(DB_VERSION).stores(STORES);
  return db;
}

/**
 * Returns the singleton Dexie instance, or null if IndexedDB is not present
 * (e.g. SSR, or a previous open() crashed and we want to fail fast in repos).
 */
export function getDb() {
  if (_failed) return null;
  if (_db) return _db;
  if (!hasIndexedDB()) return null;
  try {
    _db = buildDb();
    return _db;
  } catch (err) {
    _failed = true;
    if (typeof console !== 'undefined') {
      console.warn('[local/db] failed to open IndexedDB:', err?.message || err);
    }
    return null;
  }
}

/**
 * Test helper: drop the singleton (does NOT delete IDB rows). Real test
 * isolation should also call `Dexie.delete(DB_NAME)` from the test setup.
 */
export function _resetDbSingletonForTests() {
  _db = null;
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
