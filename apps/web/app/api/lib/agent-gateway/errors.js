// app/api/lib/agent-gateway/errors.js
// Stable gateway error codes and their HTTP mapping (agent gateway spec §4, "Errors"). Both transports (MCP isError content
// block, REST status) are derived from this one table; a handler never invents a status.

export const ERROR_STATUS = Object.freeze({
  UNAUTHORIZED: 401,
  SCOPE_REQUIRED: 403,
  FEATURE_NOT_GRANTED: 403,
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  IDEMPOTENCY_MISMATCH: 409,
  IDEMPOTENCY_PENDING: 409,
  STALE_UPDATE: 409,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  TEMPORARILY_UNAVAILABLE: 503,
});

/** Canonical capture refusals (legacy-capture-adapter.js CONFLICTS): surfaced as CONFLICT with the canonical code as message. */
const CAPTURE_CONFLICTS = new Set(['CAPTURE_EPOCH_CHANGED', 'LEGACY_CAPTURE_DISABLED', 'IDEMPOTENCY_CONFLICT',
  'LEGACY_IDENTITY_BACKFILL_REQUIRED', 'LEGACY_PROJECTION_BACKFILL_REQUIRED', 'IDENTITY_REVIEW_REQUIRED', 'ITEM_REMOVED']);

export class GatewayError extends Error {
  /**
   * @param {keyof typeof ERROR_STATUS} code
   * @param {string} [message] short, content-free explanation (never caller data)
   * @param {{ retry_after_s?: number }} [extra]
   */
  constructor(code, message, extra = {}) {
    super(message || code);
    this.name = 'GatewayError';
    this.code = ERROR_STATUS[code] ? code : 'TEMPORARILY_UNAVAILABLE';
    this.status = ERROR_STATUS[this.code];
    if (Number.isInteger(extra.retry_after_s) && extra.retry_after_s > 0) this.retry_after_s = extra.retry_after_s;
  }
}

/** The failure shape invokeTool returns (and G-c serialises). */
export function failure(code, message, extra = {}) {
  const error = new GatewayError(code, message, extra);
  const out = { ok: false, code: error.code, status: error.status, message: message || error.code };
  if (error.retry_after_s) out.retry_after_s = error.retry_after_s;
  return out;
}

/** A PostgREST/Postgres error object from a gateway RPC -> GatewayError. Content-free: the database message is not forwarded. */
export function fromRpcError(error) {
  const code = String(error?.code ?? '');
  const message = String(error?.message ?? '');
  if (message === 'TOKEN_OWNER_MISMATCH' || message === 'ACCOUNT_DELETION_PENDING') return new GatewayError('UNAUTHORIZED', 'credential no longer valid');
  if (code === '40001' || message === 'IDEMPOTENCY_RETRY') return new GatewayError('IDEMPOTENCY_PENDING', 'a concurrent request with this idempotency_key is in flight; retry');
  // 22023 invalid_parameter_value, 22007 / 22008 invalid datetime format / field overflow, 22P02 invalid text representation:
  // permanent input errors, never a reason to retry.
  if (['22023', '22007', '22008', '22P02'].includes(code)) return new GatewayError('INVALID_INPUT', 'the request was refused as invalid');
  return new GatewayError('TEMPORARILY_UNAVAILABLE', 'temporarily unavailable');
}

/** A `{ok:false, code, message?}` answer from a gateway RPC -> GatewayError. Unknown codes fail closed as 503. */
export function fromRefusal(data) {
  const code = typeof data?.code === 'string' ? data.code : '';
  if (['INVALID_INPUT', 'NOT_FOUND', 'STALE_UPDATE', 'IDEMPOTENCY_MISMATCH'].includes(code)) {
    return new GatewayError(code, typeof data.message === 'string' ? data.message.slice(0, 200) : undefined);
  }
  if (CAPTURE_CONFLICTS.has(code)) return new GatewayError('CONFLICT', code);
  if (code === 'RATE_LIMITED') return new GatewayError('RATE_LIMITED', 'rate limit exceeded', { retry_after_s: Number.isInteger(data.retry_after_s) ? data.retry_after_s : 1 });
  return new GatewayError('TEMPORARILY_UNAVAILABLE', 'temporarily unavailable');
}
