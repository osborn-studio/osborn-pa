// app/api/lib/auth/feature-flag.js
// One `owner | allowlist` semantic for the per-user feature flags (second-user design §3.1/§3.2,
// plan P0-b1 §4), generalizing knowledge/reader-rollout.js:
//   value 'owner'     → only OWNER_USER_ID passes (today's production value for all eight flags);
//   value 'allowlist' → the user is in the `<FLAG>_ALLOWLIST` env UUID list OR holds the flag's
//                       feature grant (public.has_feature via feature-grant.js);
//   anything else     → nobody passes.
// has_feature is queried only in allowlist mode, so with production values the answers are exactly
// what the former `process.env.<FLAG> === 'owner'` checks gave for the owner.
// This module deliberately reads env directly and does not import resolve-user.js.
import { featureEnabled as hasFeatureGrant } from './feature-grant.js';

/** Flag → §3.1 feature name. `on` is the value that means owner-only when it is not 'owner'. */
export const FEATURE_FLAGS = Object.freeze({
  BRAIN_MACHINE_ENABLED: { feature: 'brain_machine' },
  BRAIN_READING_ENABLED: { feature: 'brain_reading' },
  BRAIN_DAILY_LOOP_ENABLED: { feature: 'brain_daily_loop' },
  BRAIN_DAILY_AUTOMATION: { feature: 'brain_daily_automation' },
  // Standing owner authorization (owner decision 2026-09-28): the value is 'ima' because it covers
  // only the IMA connector import path; it has always meant "the owner, on that path".
  BRAIN_AUTO_ANALYSIS: { feature: 'brain_auto_analysis', on: 'ima' },
  BRAIN_POLICY_CONTROL_ENABLED: { feature: 'brain_policy_control' },
  BRAIN_JEV_GRANTS_ENABLED: { feature: 'brain_jev_grants' },
  KNOWLEDGE_DIGEST_V2: { feature: 'knowledge_digest' },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const canonical = (value) => typeof value === 'string' && UUID.test(value.trim()) ? value.trim().toLowerCase() : null;

/** 'owner' | 'allowlist' | null for a known flag's current value. */
export function flagMode(flag, env = process.env) {
  const def = FEATURE_FLAGS[flag];
  if (!def) return null;
  const value = env?.[flag];
  if (value === (def.on ?? 'owner')) return 'owner';
  if (value === 'allowlist') return 'allowlist';
  return null;
}

async function defaultHasFeature(userId, feature, getDb) {
  const db = getDb ? getDb() : (await import('../knowledge/supabase.js')).getServiceSupabase();
  return hasFeatureGrant(db, userId, feature);
}

/**
 * May `userId` use the feature behind `flag`? Fails closed on every malformed input or lookup error.
 * @param {string} flag one of FEATURE_FLAGS
 * @param {string} userId auth.users id
 * @param {object} [env]
 * @param {{ hasFeature?: (userId: string, feature: string) => Promise<boolean>, getDb?: () => object }} [deps]
 */
export async function featureEnabled(flag, userId, env = process.env, deps = {}) {
  const def = FEATURE_FLAGS[flag];
  const id = canonical(userId);
  if (!def || !id) return false;
  const mode = flagMode(flag, env);
  if (mode === 'owner') return id === canonical(env?.OWNER_USER_ID);
  if (mode !== 'allowlist') return false;
  const listed = String(env?.[`${flag}_ALLOWLIST`] || '').split(',').map(canonical).filter(Boolean);
  if (listed.includes(id)) return true;
  try {
    const granted = deps.hasFeature ? await deps.hasFeature(id, def.feature) : await defaultHasFeature(id, def.feature, deps.getDb);
    return granted === true;
  } catch {
    return false;
  }
}
