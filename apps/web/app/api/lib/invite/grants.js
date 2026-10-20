// Second-user design §3.1 feature catalogue and the §9 Phase-1 invite defaults. The database
// (admin_invite_create in supabase/migrations/20261020120000_user_invite.sql) enforces the same
// catalogue; this copy validates input before the RPC and drives the /settings/users checkboxes.
export const FEATURE_CATALOGUE = Object.freeze([
  'knowledge_reader', 'knowledge_capture', 'pa_shell_v3', 'knowledge_source_settings', 'life_completion',
  'brain_machine', 'brain_reading', 'brain_daily_loop', 'brain_daily_automation', 'brain_auto_analysis',
  'brain_policy_control', 'brain_jev_grants', 'knowledge_digest', 'semantic_search', 'workspaces',
  'article_quality', 'translate', 'digest',
]);

// §9 owner decision (2026-10-09): reader, manual capture, semantic search and the scoring worker.
// Not translate / digest / brain / IMA.
export const PHASE1_INVITE_GRANTS = Object.freeze(['knowledge_reader', 'knowledge_capture', 'semantic_search', 'article_quality']);

const CATALOGUE = new Set(FEATURE_CATALOGUE);

/** undefined → the Phase-1 defaults; an array of catalogue names → sorted, de-duplicated; anything else → null. */
export function normalizeInviteGrants(input) {
  if (input === undefined) return [...PHASE1_INVITE_GRANTS].sort();
  if (!Array.isArray(input) || input.length > FEATURE_CATALOGUE.length * 2) return null;
  if (!input.every(g => typeof g === 'string' && CATALOGUE.has(g))) return null;
  return [...new Set(input)].sort();
}
