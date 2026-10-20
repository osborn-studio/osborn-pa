// app/api/lib/auth/feature-flag.js
// One `owner | allowlist` semantic for the per-user feature flags (second-user design §3.1/§3.2,
// plan P0-b1 §4), and the single source of truth for which flag maps to which §3.1 feature:
//   value 'owner'     → only OWNER_USER_ID passes (today's production value);
//   value 'allowlist' → the user is in the flag's env UUID allowlist (`<FLAG>_ALLOWLIST`, or the
//                       legacy name in `allowlist`) OR holds the flag's feature grant
//                       (public.has_feature via feature-grant.js);
//   value 'on'        → only for flags with `devOn`, and only when NODE_ENV is development/test:
//                       every authenticated user passes (kept from knowledge/reader-rollout.js);
//   unset or empty    → nobody passes, unless the flag opts in with `grant_fallback: true`: then
//                       the grant decides, has_feature(userId, flag's feature) (§3.1: feature_grant
//                       is the source of truth). Only KNOWLEDGE_READER_V2 opts in (production sets
//                       no KNOWLEDGE_* variables and the owner must keep reading); KNOWLEDGE_DIGEST_V2
//                       unset stays "generation off" because it spends money, and BRAIN_* unset
//                       stays off (coordinator decision 2026-10-20);
//   anything else     → nobody passes ('off' and typos stay a kill switch).
// has_feature is queried only in allowlist mode and (grant_fallback flags) unset mode; with 'owner'
// the answers are exactly what the former `process.env.<FLAG> === 'owner'` checks gave for the owner.
// flagMode() returns null for an unset flag: deployment-wide "is this on?" checks are unchanged.
//
// Features with no flag (§3.1 `translate`, `digest`, ...) are checked with `featureGranted`: the
// grant is the only authority, so the owner passes because the owner holds the grant (P0-a
// bootstrap, migration 20261010100000_access_model), never because of OWNER_USER_ID.
// The six user routes that compared the caller with OWNER_USER_ID (§3.2 last bullet) use these two
// functions, except brain-policy-pause (Brain policy control stays owner-only, §3.2) and
// life-horizon/v2 (owner-only pending an owner decision; no §3.1 feature).
// This module deliberately reads env directly and does not import resolve-user.js.
import { featureEnabled as hasFeatureGrant } from './feature-grant.js';

/** The §3.1 feature catalogue (the owner's bootstrap grant set). */
export const FEATURES = Object.freeze([
  'knowledge_reader', 'knowledge_capture', 'pa_shell_v3', 'knowledge_source_settings', 'life_completion',
  'brain_machine', 'brain_reading', 'brain_daily_loop', 'brain_daily_automation', 'brain_auto_analysis',
  'brain_policy_control', 'brain_jev_grants', 'knowledge_digest', 'semantic_search', 'workspaces',
  'article_quality', 'translate', 'digest',
]);

/**
 * Flag → §3.1 feature name. `on` is the value that means owner-only when it is not 'owner';
 * `allowlist` names the env UUID list when it is not `<FLAG>_ALLOWLIST`; `devOn` accepts 'on' in
 * development/test only; `grant_fallback` lets an unset/empty value defer to the feature grant.
 */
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
  // Already owner|allowlist before P0-b (knowledge/reader-rollout.js reads the same definition).
  KNOWLEDGE_READER_V2: { feature: 'knowledge_reader', allowlist: 'KNOWLEDGE_READER_ALLOWLIST', devOn: true, grant_fallback: true },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const canonical = (value) => typeof value === 'string' && UUID.test(value.trim()) ? value.trim().toLowerCase() : null;

/** 'owner' | 'allowlist' | 'on' | null for a known flag's current value. */
export function flagMode(flag, env = process.env) {
  const def = FEATURE_FLAGS[flag];
  if (!def) return null;
  const value = env?.[flag];
  if (value === (def.on ?? 'owner')) return 'owner';
  if (value === 'allowlist') return 'allowlist';
  if (def.devOn && value === 'on' && ['development', 'test'].includes(env?.NODE_ENV)) return 'on';
  return null;
}

/** True when a known flag has no value (unset or empty). */
export function flagUnset(flag, env = process.env) {
  if (!FEATURE_FLAGS[flag]) return false;
  const value = env?.[flag];
  return value === undefined || value === null || value === '';
}

/** Canonical (lower-case) UUIDs in a known flag's env allowlist. */
export function flagAllowlist(flag, env = process.env) {
  const def = FEATURE_FLAGS[flag];
  if (!def) return [];
  return String(env?.[def.allowlist ?? `${flag}_ALLOWLIST`] || '').split(',').map(canonical).filter(Boolean);
}

async function defaultHasFeature(userId, feature, getDb) {
  const db = getDb ? getDb() : (await import('../knowledge/supabase.js')).getServiceSupabase();
  return hasFeatureGrant(db, userId, feature);
}

async function lookup(id, feature, deps) {
  try {
    const granted = deps.hasFeature ? await deps.hasFeature(id, feature) : await defaultHasFeature(id, feature, deps.getDb);
    return granted === true;
  } catch {
    return false;
  }
}

/**
 * Does `userId` hold the §3.1 grant `feature`? For features without a flag. Fails closed.
 * @param {string} feature one of FEATURES
 * @param {string} userId auth.users id
 * @param {{ hasFeature?: (userId: string, feature: string) => Promise<boolean>, getDb?: () => object }} [deps]
 */
export async function featureGranted(feature, userId, deps = {}) {
  const id = canonical(userId);
  if (!id || !FEATURES.includes(feature)) return false;
  return lookup(id, feature, deps);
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
  if (flagUnset(flag, env)) return def.grant_fallback === true ? lookup(id, def.feature, deps) : false;
  const mode = flagMode(flag, env);
  if (mode === 'on') return true;
  if (mode === 'owner') return id === canonical(env?.OWNER_USER_ID);
  if (mode !== 'allowlist') return false;
  if (flagAllowlist(flag, env).includes(id)) return true;
  return lookup(id, def.feature, deps);
}
