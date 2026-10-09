// apps/web/lib/local/scope.js
// Browser-side storage scope (design 2026-10-09 §3.7, invariant I10).
//
// Every localStorage / sessionStorage key and every Dexie database name that
// holds account data carries the verified session user's id as a suffix:
//   osborn_pa_local_v1:<uid>, humaner_notion_goals_cache:<uid>, ...
// With no known user nothing is read from local storage and nothing cache-first
// is rendered. This module is pure state + key helpers: no React, no Supabase.
// `session-scope.js` resolves the user from the auth session and sets it here.
//
// Two classes of local data (§3.7):
//   caches            rebuildable from PA Cloud; cleared on sign-out.
//                     Key shape `${base}:${uid}`.
//   durable per-user  the only copy (device-only health slots, pending
//                     mutations). Never cleared automatically. localStorage keys
//                     use `${base}:keep:${uid}`; IndexedDB uses the `outbox`,
//                     `quarantine` and `meta` stores of the user's database.

export const DB_BASE_NAME = 'osborn_pa_local_v1';
const KEEP = ':keep:';
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUserId(value) {
  return typeof value === 'string' && USER_ID.test(value);
}

function requireUser(userId) {
  if (!isUserId(userId)) throw new Error('scope: a verified user id is required');
  return userId;
}

/** Cache key for `base` in `userId`'s namespace: `${base}:${uid}`. */
export function storageKey(base, userId) {
  if (typeof base !== 'string' || !base || base.includes(KEEP)) throw new Error('scope: invalid storage key base');
  return `${base}:${requireUser(userId)}`;
}

/** Durable (never auto-cleared) key for `base`: `${base}:keep:${uid}`. */
export function durableStorageKey(base, userId) {
  if (typeof base !== 'string' || !base || base.includes(KEEP)) throw new Error('scope: invalid storage key base');
  return `${base}${KEEP}${requireUser(userId)}`;
}

/** Dexie database name for the user: `osborn_pa_local_v1:<uid>`. */
export function dbName(userId) {
  return `${DB_BASE_NAME}:${requireUser(userId)}`;
}

/** True when `key` belongs to `userId`'s namespace and is a cache (not `:keep:`). */
export function isUserCacheKey(key, userId) {
  return typeof key === 'string' && isUserId(userId) && key.endsWith(`:${userId}`) && !key.includes(KEEP);
}

// ── current scope ────────────────────────────────────────────────────────────
// { userId, verified } — verified means the server (auth.getUser) confirmed the
// session; a provisional scope comes from the locally stored, unexpired session
// when the auth server is unreachable (offline PWA).
let current = { userId: null, verified: false };
const listeners = new Set();

export function getScopeUserId() { return current.userId; }
export function isScopeVerified() { return !!current.userId && current.verified; }
export function getScope() { return { ...current }; }

export function setScope({ userId, verified = false } = {}) {
  const next = isUserId(userId) ? { userId, verified: !!verified } : { userId: null, verified: false };
  if (next.userId === current.userId && next.verified === current.verified) return;
  current = next;
  for (const fn of listeners) { try { fn({ ...current }); } catch { /* listener errors never break scope changes */ } }
}

export function clearScope() { setScope({ userId: null }); }

/** Subscribe to scope changes; returns an unsubscribe function. */
export function onScopeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ── scoped storage helpers (sync; null / no-op without a known user) ─────────
function storageOf(kind) {
  try { return kind === 'session' ? globalThis.sessionStorage : globalThis.localStorage; }
  catch { return null; } // accessing the property itself can throw in privacy modes
}

export function scopedGetItem(base, { kind = 'local', durable = false } = {}) {
  const uid = current.userId;
  if (!uid) return null;
  try { return storageOf(kind)?.getItem(durable ? durableStorageKey(base, uid) : storageKey(base, uid)) ?? null; }
  catch { return null; }
}

export function scopedSetItem(base, value, { kind = 'local', durable = false } = {}) {
  const uid = current.userId;
  if (!uid) return false;
  try { storageOf(kind)?.setItem(durable ? durableStorageKey(base, uid) : storageKey(base, uid), value); return true; }
  catch { return false; }
}

export function scopedRemoveItem(base, { kind = 'local', durable = false } = {}) {
  const uid = current.userId;
  if (!uid) return false;
  try { storageOf(kind)?.removeItem(durable ? durableStorageKey(base, uid) : storageKey(base, uid)); return true; }
  catch { return false; }
}

/**
 * Remove every cache key of `userId` from localStorage and sessionStorage
 * (keys ending in `:<uid>` without the `:keep:` marker). Pending mutations and
 * durable per-user keys are untouched. Synchronous so it completes before a
 * sign-out navigation.
 */
export function clearUserCaches(userId, { storages } = {}) {
  if (!isUserId(userId)) return 0;
  const targets = storages || [storageOf('local'), storageOf('session')].filter(Boolean);
  let removed = 0;
  for (const storage of targets) {
    try {
      const keys = [];
      for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (isUserCacheKey(k, userId)) keys.push(k); }
      for (const k of keys) { storage.removeItem(k); removed += 1; }
    } catch { /* best effort; a throwing storage has nothing readable to leak */ }
  }
  return removed;
}

export function _resetScopeForTests() {
  current = { userId: null, verified: false };
  listeners.clear();
}
