import { parseCapture } from './capture-contract.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (code, status, extra = {}) => { throw Object.assign(new Error(code), { code, status, ...extra }); };

function trustedOrigin(provenance, intent) {
  const { source, originKind } = provenance || {};
  if (source === 'session' && ['manual', 'discovery_adoption', 'import'].includes(originKind) && originKind === intent) return originKind;
  // Personal api_tokens (second-user design §3.1): the entry fixes the origin from the token's kind.
  if (source === 'api_token' && ['manual', 'import'].includes(originKind) && originKind === intent) return originKind;
  if (source === 'legacy_unknown' && originKind === 'legacy_unknown') return originKind;
  if (source === 'system' && ['import', 'automatic'].includes(originKind) && intent === 'import') return originKind;
  fail('INVALID_PROVENANCE', 400);
}

/**
 * Server-only persistence foundation, shared by trusted capture adapters.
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
  if (data?.ok !== true || !['queued', 'duplicate'].includes(data.status) || data.capture?.durable !== true ||
      !UUID.test(data.capture.receipt_id || '') || !UUID.test(data.canonical?.content_item_id || '') ||
      !UUID.test(data.canonical?.canonical_id || '') || !UUID.test(data.canonical?.id || '') ||
      !UUID.test(data.materialization?.pending_queue_id || '')) fail('CAPTURE_PERSISTENCE_FAILED', 500);
  // The canonical RPC commits or replays by (user_id, client_event_uuid), and
  // rejects a changed request hash. Echo only after its durable success, including
  // old stored receipts that predate this additive HTTP response field.
  return { ...data, capture: { ...data.capture, client_event_uuid: capture.client_event_uuid } };
}

/** Read-only metadata: a missing account has the schema default epoch, not a write. */
export async function readCaptureEpoch(db, userId) {
  if (typeof window !== 'undefined') fail('SERVER_ONLY', 500);
  if (typeof userId !== 'string' || !UUID.test(userId)) fail('UNAUTHENTICATED', 401);
  const result = await db.from('knowledge_capture_account').select('capture_epoch').eq('user_id', userId).maybeSingle();
  if (!result || result.error !== null || result.data === undefined) fail('CAPTURE_METADATA_FAILED', 503);
  if (result.data === null) return 1;
  const epoch = result.data.capture_epoch;
  if (!Number.isSafeInteger(epoch) || epoch < 0) fail('CAPTURE_METADATA_FAILED', 503);
  return epoch;
}
