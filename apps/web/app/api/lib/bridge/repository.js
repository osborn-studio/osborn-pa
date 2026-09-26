import { fail, sha256 } from './json.js';
import { validate } from './contracts.js';
import { requireBridge } from './service.js';
import { buildSourcePack, authorize } from './pack.js';
const instant = value => value ? new Date(value).toISOString() : null;
export async function ownedSource(sb, userId, savedId, versionId = null) {
  if (!userId) fail('scope_denied');
  const s = await sb.from('saved_urls').select('id,user_id,content,source_type,read_at,starred_at,archived_at,bridge_revision,bridge_withdrawn_at').eq('id', savedId).eq('user_id', userId).maybeSingle();
  if (s.error) fail('bridge_unavailable');
  if (!s.data) fail('scope_denied'); // no distinction between absent and other-owned IDs
  const link = await sb.from('pa_source_link').select('content_item_id,version_id').eq('saved_url_id', savedId).eq('user_id', userId).maybeSingle();
  if (link.error || !link.data) fail('source_unavailable', 'Run explicit snapshot repair to persist an unambiguous canonical mapping.');
  const c = await sb.from('content_item').select('id,canonical_id,workspace_id,bridge_withdrawn_at').eq('id', link.data.content_item_id).eq('user_id', userId).maybeSingle();
  if (c.error || !c.data) fail('source_unavailable', 'Run the explicit snapshot repair on this owned saved item; resolve ambiguous canonical mappings first.');
  let q = sb.from('pa_source_version').select('*').eq('content_item_id', c.data.id).eq('user_id', userId);
  const selectedVersion = versionId || link.data.version_id;
  if (!selectedVersion) fail('source_unavailable', 'Run explicit snapshot repair for this saved alias.');
  q = q.eq('version_id', selectedVersion);
  const v = await q.order('ingested_at', { ascending: false }).order('version_id', { ascending: false }).limit(1).maybeSingle();
  if (v.error || !v.data) fail('source_unavailable', 'Install migration 0026 and re-capture or explicitly snapshot the owned item. Legacy save success is insufficient.');
  if (!versionId && v.data.extraction_status === 'available') {
    // The current body is the canonical revision when it exists, else the legacy column (server-side rule).
    const current = await sb.rpc('pa_bridge_current_body_sha256', { p_user: userId, p_saved: savedId });
    if (current.error || typeof current.data !== 'string') fail('bridge_unavailable');
    if (current.data !== v.data.raw_sha256) fail('source_unavailable', 'Current saved text has no matching snapshot. Run explicit snapshot repair.');
  }
  if (v.data.workspace_id !== c.data.workspace_id) fail('scope_denied', 'The workspace changed; re-snapshot and explicitly authorize the new scope.');
  const scope = { user_id: userId, workspace_id: c.data.workspace_id || null };
  const state = await sb.from('pa_bridge_scope').select('revoked_at,sequence').eq('scope_key', `${userId}:${scope.workspace_id || 'personal'}`).maybeSingle();
  if (state.error) fail('bridge_unavailable');
  return { saved: s.data, canonical: c.data, version: v.data, scope, scopeRevoked: !!state.data?.revoked_at, sequence: state.data?.sequence || 0 };
}
export function sourceVersion(v, policyId) {
  return {
    source_id: v.source_id, version_id: v.version_id, supersedes_version_id: v.supersedes_version_id || null,
    raw_sha256: v.raw_sha256, normalized_text_sha256: v.normalized_text_sha256, normalization_version: v.normalization_version,
    extraction_status: v.extraction_status, snapshot_ref: v.extraction_status === 'available' ? 'snapshots/raw.txt' : null,
    media_type: 'text/plain; charset=utf-8', canonical_uri: v.canonical_uri, first_observed_at: instant(v.first_observed_at), ingested_at: instant(v.ingested_at),
    rights_policy_ref: policyId, published_at: null, event_time: null, public_available_at: null, public_time_basis: null,
    time_unknown_reason: 'Capture supplied no verified publication/event/public-availability receipt.', raw_basis: 'captured_text_utf8', extensions: { 'pa.observation_basis': 'snapshot_persisted_at_not_historical_capture' },
  };
}
export async function exportOwnedSource(sb, { userId, savedId, versionId, grantId, purpose, recipient, producerCommit, buildClean = false, preview = false }) {
  await requireBridge(sb);
  const result = await sb.rpc('pa_bridge_export_snapshot', { p_user: userId, p_saved: savedId, p_version: versionId || null, p_grant: grantId });
  if (result.error) {
    const codes = ['scope_denied','source_unavailable','scope_revoked','source_withdrawn','policy_blocked'];
    fail(codes.find(c => result.error.message?.includes(c)) || 'bridge_unavailable', 'Check owned canonical mapping, snapshot repair, current grant and source/scope controls.');
  }
  const owned = result.data;
  if (!owned?.version || !owned?.config) fail('bridge_unavailable');
  const config = owned.config;
  const version = sourceVersion(owned.version, config.rights.policy_id);
  authorize({ ...config, source: version, scope: owned.scope, purpose, recipient });
  if (preview) return { status: 'allowed', source_id: version.source_id, version_id: version.version_id, scope: owned.scope, purpose, recipient, content_status: version.extraction_status, external_processing: config.rights.external_processing };
  if (!/^[0-9a-f]{40}$/.test(producerCommit || '')) fail('build_provenance_required', 'Set PA_BRIDGE_PRODUCER_COMMIT to the exact source SHA; PA_BRIDGE_BUILD_CLEAN only for verified builds.');
  const record = {
    source_ref: { owner_system: 'pa', owner_scope: owned.scope, source_id: version.source_id, version_id: version.version_id, raw_sha256: version.raw_sha256 },
    source_version: version, rights: config.rights, grant: config.grant,
    archived_at: instant(owned.saved.archived_at), withdrawn_at: null, history_completeness: 'unknown',
  };
  return buildSourcePack({ record, rawText: owned.version.raw_text, producerCommit, buildClean, trustedConfig: config, scope: owned.scope, purpose, recipient });
}
export async function readOutbox(sb, { userId, workspaceId = null, after = 0 }) {
  await requireBridge(sb);
  if (!userId || !Number.isSafeInteger(after) || after < 0) fail('invalid_schema');
  const key = `${userId}:${workspaceId || 'personal'}`;
  const { data, error } = await sb.from('pa_bridge_outbox').select('envelope,producer_sequence').eq('user_id', userId).eq('scope_key', key).gt('producer_sequence', after).order('producer_sequence').limit(100);
  if (error) fail('bridge_unavailable');
  const events = (data || []).map(row => validate('FeedbackEnvelope', row.envelope));
  return { events, next_cursor: events.at(-1)?.producer_sequence ?? after, history_completeness: 'partial', ack_required_after_consumer_commit: true };
}
