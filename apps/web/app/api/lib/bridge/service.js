import { fail } from './json.js';
import { validate } from './contracts.js';
export const bridgeEnabled = () => process.env.PA_BRIDGE_ENABLED === 'on';
export async function requireBridge(sb) {
  if (!bridgeEnabled()) fail('bridge_disabled', 'Install migration 0026, verify it, then enable PA_BRIDGE_ENABLED.');
  const { data, error } = await sb.rpc('pa_bridge_ready');
  if (error || data?.version !== '1.0' || data?.ready !== true || data?.canonical_reader !== true) fail('bridge_not_ready', 'Apply/verify bridge and canonical reader integration migrations. No reliable handoff was recorded.');
}
export async function recordBridgeEvent(sb, { userId, id, event_id, event_type, expected_revision, occurred_at = null, config = null }) {
  await requireBridge(sb);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(event_id || '') || !Number.isSafeInteger(expected_revision) || expected_revision < 0) fail('invalid_schema');
  if (occurred_at !== null && (typeof occurred_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(occurred_at) || !Number.isFinite(Date.parse(occurred_at)))) fail('invalid_schema');
  if (config) { validate('RightsPolicy', config.rights); validate('ProcessingGrant', config.grant); }
  const { data, error } = await sb.rpc('pa_bridge_event', {
    p_user: userId, p_saved: id, p_event: event_id, p_type: event_type, p_expected: expected_revision, p_config: config, p_occurred_at: occurred_at,
  });
  if (error) {
    const canonicalErrors = { CANONICAL_IMPORT_REQUIRED: 'source_unavailable', LEGACY_READER_DRIFT: 'reader_drift', READER_MAPPING_CONFLICT: 'mapping_conflict', READER_NOT_FOUND: 'source_unavailable', IDEMPOTENCY_CONFLICT: 'idempotency_conflict', INVALID_READER_STATUS: 'invalid_schema' };
    if (canonicalErrors[error.message]) fail(canonicalErrors[error.message], 'Refresh the canonical Reader state and repair its mapping before repeating the operation.');
    const known = ['source_withdrawn','scope_revoked','policy_blocked','canonical_fence_required','ambiguous_identity','scope_denied','source_unavailable','revision_conflict','idempotency_conflict','invalid_schema'];
    fail(known.find(code => error.message?.includes(code)) || 'bridge_unavailable', 'Refresh state for revision conflicts; otherwise retry the same event ID after repairing migration/canonical snapshot.');
  }
  throwBridgeRejection(data, event_id);
  try { validate('FeedbackEnvelope', data?.event); } catch { fail('bridge_contract_mismatch', 'The database committed an event but its envelope failed validation. Inspect migration/schema; do not claim delivery or change the retry ID.'); }
  return { ok: true, delivery: 'outbox_pending', history_completeness: data.event.history_completeness, ...data };
}
export function throwBridgeRejection(data, eventId) {
  if (data?.status !== 'rejected') return;
  const aliases = { LEGACY_READER_DRIFT:'reader_drift', READER_MAPPING_CONFLICT:'mapping_conflict', CANONICAL_IMPORT_REQUIRED:'source_unavailable', READER_NOT_FOUND:'source_unavailable' };
  const code = aliases[data.error] || data.error;
  if (data.event_absent !== true || data.event_id !== eventId || !['revision_conflict','scope_denied','source_unavailable','source_withdrawn','reader_drift','mapping_conflict'].includes(code)) fail('bridge_contract_mismatch');
  throw Object.assign(new Error(code), { code, event_absent:true, event_id:eventId, recovery:'This event was durably rejected. Refresh state, then repeat the intended action with a new event ID.' });
}
export function bridgeError(error) {
  const code = error.code || 'bridge_unavailable';
  const status = ['revision_conflict','idempotency_conflict','mapping_conflict','reader_drift','ambiguous_identity','canonical_fence_required'].includes(code) ? 409 : ['scope_denied','policy_blocked','scope_revoked','source_withdrawn'].includes(code) ? 403 : ['invalid_schema','input_limit','invalid_receipt','unprepared_receipt','explicit_export_confirmation_required','hash_mismatch','unsupported_version','not_daily_baseline','version_mismatch','withdrawn','citation_invalid','fixture_not_operational'].includes(code) ? 400 : code === 'source_unavailable' ? 422 : 503;
  return { status, body: { ok: false, error: code, ...(error.event_absent === true ? { event_absent:true, event_id:error.event_id } : {}), recoverable: !['revision_conflict','idempotency_conflict','scope_denied','policy_blocked','source_withdrawn','scope_revoked','invalid_schema','bridge_contract_mismatch','version_mismatch','withdrawn','citation_invalid','hash_mismatch','invalid_receipt','unprepared_receipt','not_daily_baseline'].includes(code), recovery: error.recovery || 'Retry after checking bridge readiness.', delivery: 'not_confirmed' } };
}
