import { MAX_CAPTURE_BYTES, parseCapture } from './capture-contract.js';
import { persistCapture, readCaptureEpoch } from './capture-store.js';
import { capturePrincipal, knowledgeCaptureEnabled, privateCaptureCredential } from './capture-rollout.js';

export const CAPTURE_PROTOCOL = 'capture-v2';
// Who may enter captures (second-user design §3.1/§3.2, plan P0-b1 §5), by resolver `source` and
// principal kind (null = any kind). provenance never takes part in this decision.
export const CAPTURE_PRINCIPALS = Object.freeze({
  session: null, integration_token: null, api_token: Object.freeze(['clipper', 'ima_connector', 'bot']), service_principal: Object.freeze(['owner_integration']),
});
const ANY_INTENT = Object.freeze(['manual', 'import', 'discovery_adoption']);
// The native principal kinds this entry asks the resolver to accept (resolve-user.js deps.principals).
const NATIVE_PRINCIPALS = Object.freeze({ api_token: CAPTURE_PRINCIPALS.api_token, service_principal: CAPTURE_PRINCIPALS.service_principal });
// How each admitted principal's captures are labelled: the browser session and personal tokens
// carry their trusted origin (a token's kind fixes its intent); the owner's private integration —
// the legacy INTEGRATION_TOKEN or its service_principal successor — stays legacy_unknown.
function capturePolicy(identity) {
  const source = identity?.source, kind = identity?.principal?.kind ?? null;
  const kinds = CAPTURE_PRINCIPALS[source];
  if (kinds === undefined || (kinds !== null && !kinds.includes(kind))) return null;
  if (source === 'session') return { intents: ['manual'], originKind: 'manual', provenance: { source: 'session', originKind: 'manual' } };
  if (source === 'api_token') {
    // §3.1: ima_connector may only import channel 'ima' items; clipper and bot capture manually.
    const intent = kind === 'ima_connector' ? 'import' : 'manual';
    return { intents: [intent], originKind: intent, provenance: { source: 'api_token', originKind: intent }, channel: kind === 'ima_connector' ? 'ima' : null };
  }
  return { intents: ANY_INTENT, originKind: 'legacy_unknown', provenance: { source: 'legacy_unknown', originKind: 'legacy_unknown' } };
}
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
        integrationToken: privateCaptureCredential(policy), ownerUserId: policy.OWNER_USER_ID?.trim() || null, principals: NATIVE_PRINCIPALS });
    } catch { return captureError('UNAUTHORIZED', 401); }
    // One request, one tenant (I9): a session and a bearer naming different users is a conflict, not a missing login.
    if (identity?.error?.code === 'PRINCIPAL_CONFLICT') return captureError('PRINCIPAL_CONFLICT', 409);
    const userId = capturePrincipal(identity?.userId);
    const entry = userId ? capturePolicy(identity) : null;
    if (!entry) return captureError('UNAUTHORIZED', 401);
    if (!knowledgeCaptureEnabled(userId, policy)) return captureError('CAPTURE_FORBIDDEN', 403);

    if (request.method === 'GET') {
      try {
        const capture_epoch = await readCaptureEpoch(await database(), userId);
        return response({ protocol: CAPTURE_PROTOCOL, contract_version: 2, capture_epoch,
          max_capture_bytes: MAX_CAPTURE_BYTES, expected_principal_required: true,
          accepted_intents: entry.intents, origin_kind: entry.originKind }, 200, userId);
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
      if (!entry.intents.includes(capture.intent)) return captureError('CAPTURE_INTENT_FORBIDDEN', 403);
      if (entry.channel && capture.channel !== entry.channel) return captureError('CAPTURE_CHANNEL_FORBIDDEN', 403);
    } catch (error) { return captureError(error?.code === 'CAPTURE_TOO_LARGE' ? 'CAPTURE_TOO_LARGE' : 'INVALID_CAPTURE', error?.code === 'CAPTURE_TOO_LARGE' ? 413 : 400); }
    try {
      const receipt = await persistCapture({ db: await database(), userId, input, provenance: entry.provenance });
      return response(receipt, 200, userId);
    } catch (error) {
      if (error?.status === 409 && CONFLICTS.has(error?.code)) {
        return captureError(error?.code, 409, capturePrincipal(error.receipt_id) ? { receipt_id: error.receipt_id } : {});
      }
      return captureError('CAPTURE_UNAVAILABLE', 503);
    }
  };
}
