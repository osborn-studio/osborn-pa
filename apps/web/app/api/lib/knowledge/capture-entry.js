import { MAX_CAPTURE_BYTES, parseCapture } from './capture-contract.js';
import { persistCapture, readCaptureEpoch } from './capture-store.js';
import { capturePrincipal, knowledgeCaptureEnabled, privateCaptureCredential } from './capture-rollout.js';

export const CAPTURE_PROTOCOL = 'capture-v2';
const CONFLICTS = new Set(['IDEMPOTENCY_CONFLICT', 'CAPTURE_EPOCH_CHANGED', 'LEGACY_CAPTURE_DISABLED',
  'LEGACY_IDENTITY_BACKFILL_REQUIRED', 'LEGACY_PROJECTION_BACKFILL_REQUIRED', 'IDENTITY_REVIEW_REQUIRED', 'ITEM_REMOVED']);
function response(data, status = 200, principal) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', ...(principal ? { 'X-PA-Principal': principal } : {}) } });
}
export function captureError(code, status, extra = {}) {
  return response({ ok: false, status, code, ...extra }, status);
}
export function captureProtocolError(request) {
  const protocol = request.headers.get('X-PA-Capture-Protocol');
  if (protocol === null) return captureError('CAPTURE_PROTOCOL_REQUIRED', 400);
  if (protocol !== CAPTURE_PROTOCOL) return captureError('UNSUPPORTED_CAPTURE_PROTOCOL', 400);
  return null;
}

async function readCaptureJson(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw Object.assign(new Error(), { code: 'INVALID_JSON', status: 400 });
  }
  const reader = request.body?.getReader();
  if (!reader) throw Object.assign(new Error(), { code: 'INVALID_JSON', status: 400 });
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_CAPTURE_BYTES) {
        // Cancellation must not make the bounded response wait for a producer.
        void reader.cancel().catch(() => {});
        throw Object.assign(new Error(), { code: 'CAPTURE_TOO_LARGE', status: 413 });
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { reader.releaseLock(); }
}

// Lazy defaults keep the local HTTP harness independent of Next's cookie runtime.
// The production route uses these real session and service-role database paths.
const resolveUser = async (request, options) => (await import('../auth/resolve-user.js')).resolveAuthorizedUser(request, options);
const getDatabase = async () => (await import('./supabase.js')).getServiceSupabase();

export function createCaptureEntryHandler({ resolveIdentity = resolveUser, database = getDatabase, env = () => process.env } = {}) {
  return async request => {
    const protocolError = captureProtocolError(request);
    if (protocolError) return protocolError;
    const policy = env();
    if (!knowledgeCaptureEnabled(undefined, policy)) return captureError('CAPTURE_DISABLED', 503);
    let identity;
    try {
      identity = await resolveIdentity(request, { checkSession: true, inboxToken: null, cronSecret: null,
        integrationToken: privateCaptureCredential(policy), ownerUserId: policy.OWNER_USER_ID?.trim() || null });
    } catch { return captureError('UNAUTHORIZED', 401); }
    const userId = capturePrincipal(identity?.userId);
    if (!userId || !['session', 'integration_token'].includes(identity?.source)) return captureError('UNAUTHORIZED', 401);
    if (!knowledgeCaptureEnabled(userId, policy)) return captureError('CAPTURE_FORBIDDEN', 403);

    if (request.method === 'GET') {
      try {
        const capture_epoch = await readCaptureEpoch(await database(), userId);
        return response({ protocol: CAPTURE_PROTOCOL, contract_version: 2, capture_epoch,
          max_capture_bytes: MAX_CAPTURE_BYTES, expected_principal_required: true,
          accepted_intents: identity.source === 'session' ? ['manual'] : ['manual', 'import', 'discovery_adoption'],
          origin_kind: identity.source === 'session' ? 'manual' : 'legacy_unknown' }, 200, userId);
      } catch { return captureError('CAPTURE_UNAVAILABLE', 503); }
    }
    if (request.method !== 'POST') return captureError('METHOD_NOT_ALLOWED', 405);
    if (identity.source === 'session' && request.headers.get('Origin') !== new URL(request.url).origin) {
      return captureError('ORIGIN_REJECTED', 403);
    }
    const expected = capturePrincipal(request.headers.get('X-PA-Expected-Principal'));
    if (!expected) return captureError('EXPECTED_PRINCIPAL_REQUIRED', 400);
    if (expected !== userId) return captureError('PRINCIPAL_MISMATCH', 409);
    let input;
    try { input = await readCaptureJson(request); }
    catch (error) { return captureError(error?.code === 'CAPTURE_TOO_LARGE' ? 'CAPTURE_TOO_LARGE' : 'INVALID_JSON', error?.code === 'CAPTURE_TOO_LARGE' ? 413 : 400); }
    try {
      // Validate before acquiring a DB client; persistCapture remains the sole
      // normalizer/writer and owns the canonical receipt transaction.
      const capture = parseCapture(input);
      if (identity.source === 'session' && capture.intent !== 'manual') return captureError('CAPTURE_INTENT_FORBIDDEN', 403);
    } catch (error) { return captureError(error?.code === 'CAPTURE_TOO_LARGE' ? 'CAPTURE_TOO_LARGE' : 'INVALID_CAPTURE', error?.code === 'CAPTURE_TOO_LARGE' ? 413 : 400); }
    const provenance = identity.source === 'session'
      ? { source: 'session', originKind: 'manual' }
      : { source: 'legacy_unknown', originKind: 'legacy_unknown' };
    try {
      const receipt = await persistCapture({ db: await database(), userId, input, provenance });
      return response(receipt, 200, userId);
    } catch (error) {
      if (error?.status === 409 && CONFLICTS.has(error?.code)) {
        return captureError(error?.code, 409, capturePrincipal(error.receipt_id) ? { receipt_id: error.receipt_id } : {});
      }
      return captureError('CAPTURE_UNAVAILABLE', 503);
    }
  };
}
