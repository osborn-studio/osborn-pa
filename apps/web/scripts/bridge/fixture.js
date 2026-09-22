import { sha256 } from '../../app/api/lib/bridge/json.js';
export function sample() {
  const user = '11111111-1111-4111-8111-111111111111', source = '22222222-2222-4222-8222-222222222222', version = '33333333-3333-4333-8333-333333333333';
  const scope = { user_id: user, workspace_id: null }, now = new Date('2026-09-22T08:00:00.000Z'), rawText = 'An immutable snapshot preserves captured text.\r\nA retry reuses the action UUID.\n';
  const rights = { policy_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', version: '1.0', owner_scope: scope, classification: 'public', external_processing: 'deny', allowed_processors: [], redistribution: 'allowed', basis_ref: 'fixture:authored-engineering-example', approved_by: user, approved_at: now.toISOString(), valid_until: '2027-09-22T08:00:00.000Z' };
  const grant = { grant_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', scope, input_selector: { source_ids: [source], domains: [] }, purpose: 'local_brain_processing', recipient_system: 'brain-local', valid_until: rights.valid_until, basis_ref: rights.basis_ref, confirmed_by: user, confirmed_at: now.toISOString() };
  const record = { source_ref: { owner_system: 'pa', owner_scope: scope, source_id: source, version_id: version, raw_sha256: sha256(rawText) },
    source_version: { source_id: source, version_id: version, supersedes_version_id: null, raw_sha256: sha256(rawText), normalized_text_sha256: sha256(rawText.replace(/\r\n/g,'\n')), normalization_version: 'pa-text/1.0', extraction_status: 'available', snapshot_ref: 'snapshots/raw.txt', media_type: 'text/plain; charset=utf-8', canonical_uri: 'https://example.org/bridge', first_observed_at: now.toISOString(), ingested_at: now.toISOString(), rights_policy_ref: rights.policy_id, published_at: null, event_time: null, public_available_at: null, public_time_basis: null, time_unknown_reason: 'Synthetic test only.', raw_basis: 'captured_text_utf8' },
    rights, grant, archived_at: null, withdrawn_at: null, history_completeness: 'unknown' };
  return { record, rawText, scope, now, trustedConfig: { rights, grant }, purpose: grant.purpose, recipient: grant.recipient_system, producerCommit: 'a'.repeat(40) };
}
