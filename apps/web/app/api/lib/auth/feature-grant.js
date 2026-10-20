// app/api/lib/auth/feature-grant.js
// Feature grants (second-user design §3.1, migration 20261010100000_access_model): the feature
// allow-list lives in public.feature_grant and is read through the service-only RPC has_feature.
//
// featureEnabled(db, userId, feature) answers "may this user use this feature?" with a 60-second
// in-process cache per user+feature. Every failure (bad input, RPC error, unexpected shape) is
// `false`: access fails closed, and failures are not cached so recovery is immediate.
//
// Consumed through auth/feature-flag.js (featureEnabled for flags in allowlist mode, featureGranted
// for grant-only features such as `translate` and `digest`).

export const FEATURE_CACHE_TTL_MS = 60_000;
const FEATURE_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cache = new Map();

/** Forget every cached answer (tests, or after an admin changes grants in-process). */
export function __resetFeatureCache() {
  cache.clear();
}

/**
 * @param {{ rpc: Function }} db Supabase client with service-role access to has_feature.
 * @param {string} userId auth.users id.
 * @param {string} feature feature name, `^[a-z][a-z0-9_]{1,39}$`.
 * @param {{ now?: () => number }} [deps] injectable clock for tests.
 * @returns {Promise<boolean>} true only when the database says the grant exists.
 */
export async function featureEnabled(db, userId, feature, { now = Date.now } = {}) {
  if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) return false;
  if (typeof feature !== 'string' || !FEATURE_PATTERN.test(feature)) return false;
  if (!db || typeof db.rpc !== 'function') return false;
  const key = `${userId.toLowerCase()}:${feature}`;
  const at = now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > at) return hit.value;
  let value;
  try {
    const { data, error } = (await db.rpc('has_feature', { p_user: userId, p_feature: feature })) ?? {};
    if (error || typeof data !== 'boolean') return false;
    value = data;
  } catch {
    return false;
  }
  cache.set(key, { value, expiresAt: at + FEATURE_CACHE_TTL_MS });
  return value;
}
