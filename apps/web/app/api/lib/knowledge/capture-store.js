import { parseCapture } from './capture-contract.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (code, status, extra = {}) => { throw Object.assign(new Error(code), { code, status, ...extra }); };

function trustedOrigin(provenance, intent) {
  const { source, originKind } = provenance || {};
  if (source === 'session' && ['manual', 'discovery_adoption', 'import'].includes(originKind) && originKind === intent) return originKind;
  if (source === 'legacy_unknown' && originKind === 'legacy_unknown') return originKind;
  if (source === 'system' && ['import', 'automatic'].includes(originKind) && intent === 'import') return originKind;
  fail('INVALID_PROVENANCE', 400);
}

/**
 * Server-only persistence foundation; no route imports this module.
 * The caller MUST authenticate userId and construct provenance from its trusted
 * adapter context (never spread request JSON into these arguments). The db must
 * be a server service-role client. No network extraction or materializer runs here.
 */
export async function persistCapture({ db, userId, input, provenance, parseOptions } = {}) {
  if (typeof window !== 'undefined') fail('SERVER_ONLY', 500);
  if (typeof userId !== 'string' || !UUID.test(userId)) fail('UNAUTHENTICATED', 401);
  const capture = parseCapture(input, parseOptions);
  const originKind = trustedOrigin(provenance, capture.intent);
  let response;
  try {
    response = await db.rpc('knowledge_capture', { p_user: userId, p_capture: capture, p_origin_kind: originKind });
  } catch {
    fail('CAPTURE_PERSISTENCE_FAILED', 500);
  }
  const { data, error } = response || {};
  if (error) fail('CAPTURE_PERSISTENCE_FAILED', 500);
  if (data?.ok === false && data.status === 409 && [
    'IDEMPOTENCY_CONFLICT', 'CAPTURE_EPOCH_CHANGED', 'LEGACY_CAPTURE_DISABLED', 'LEGACY_IDENTITY_BACKFILL_REQUIRED', 'LEGACY_PROJECTION_BACKFILL_REQUIRED',
    'IDENTITY_REVIEW_REQUIRED', 'ITEM_REMOVED',
  ].includes(data.code)) {
    fail(data.code, 409, UUID.test(data.receipt_id || '') ? { receipt_id: data.receipt_id } : {});
  }
  // A complete legacy item can retain its verified materialization without any
  // capture queue row. New/unverified captures still require a durable queue ID.
  const completeWithoutQueue = data?.status === 'duplicate' && data.processing?.extraction_state === 'complete' &&
    UUID.test(data.canonical?.revision_id || '') && data.materialization?.status === 'duplicate' &&
    data.materialization?.sync_status === 'already_exists' && data.materialization?.queue_state === null &&
    data.materialization?.queue_id === null && data.materialization?.pending_queue_id === null;
  if (data?.ok !== true || !['queued', 'duplicate'].includes(data.status) || data.capture?.durable !== true ||
      !UUID.test(data.capture.receipt_id || '') || !UUID.test(data.canonical?.content_item_id || '') ||
      !UUID.test(data.canonical?.canonical_id || '') || !UUID.test(data.canonical?.id || '') ||
      (!UUID.test(data.materialization?.pending_queue_id || '') && !completeWithoutQueue)) fail('CAPTURE_PERSISTENCE_FAILED', 500);
  return data;
}
