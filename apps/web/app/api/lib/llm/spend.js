// Per-user spend accounting client (second-user design §3.5, I8). Thin wrappers over the
// SECURITY DEFINER RPCs in 20261010110000_user_spend.sql plus the pure upper-bound helper. Wired
// into client.js / embed.js through admission.js (P0-d). Every provider attempt reserves an upper
// bound first; the call is refused when no safe bound can be computed or the user's limit is reached.
// Stable error codes: SPEND_LIMIT (429), SPEND_LIMIT_MISSING (403), SPEND_UNAVAILABLE (503),
// SPEND_INVALID_INPUT (500, caller bug), and the ledger conflicts the database reports (409).
export const SPEND_METERS = Object.freeze(['llm_text', 'embedding', 'brain_analysis']);
const STATUS = Object.freeze({
  SPEND_LIMIT: 429, SPEND_LIMIT_MISSING: 403, SPEND_UNAVAILABLE: 503, SPEND_INVALID_INPUT: 500,
  SPEND_REQUEST_CONFLICT: 409, SPEND_SETTLE_CONFLICT: 409, SPEND_RELEASE_CONFLICT: 409, NOT_FOUND: 404,
});
export class SpendError extends Error {
  constructor(code, extra = {}) {
    super(code);
    this.code = code; this.status = STATUS[code] || 500;
    Object.assign(this, extra);
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = v => typeof v === 'string' && UUID.test(v);
const isAmount = v => Number.isSafeInteger(v) && v >= 0;
const isMeter = v => SPEND_METERS.includes(v);
const invalid = () => new SpendError('SPEND_INVALID_INPUT');

// Upper bound in micro-CNY for one provider attempt: input tokens × input price plus the attempt's
// max_output_tokens × output price (prices are micro-CNY per million tokens, as in llm_private).
// Returns null when any input is missing: callers must then refuse to call the provider.
export function upperBoundMicroCny({ inputTokens, maxOutputTokens, priceInMicroPerMillion, priceOutMicroPerMillion } = {}) {
  const ok = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (!ok(inputTokens) || !ok(maxOutputTokens) || !ok(priceInMicroPerMillion) || !ok(priceOutMicroPerMillion)) return null;
  return Math.ceil((inputTokens * priceInMicroPerMillion + maxOutputTokens * priceOutMicroPerMillion) / 1_000_000);
}

async function rpc(db, name, params) {
  let result;
  try { result = await db.rpc(name, params); } catch { throw new SpendError('SPEND_UNAVAILABLE'); }
  if (!result || result.error) throw new SpendError('SPEND_UNAVAILABLE');
  const data = result.data;
  if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') throw new SpendError('SPEND_UNAVAILABLE');
  if (data.ok) return data;
  if (!(data.code in STATUS) || data.code === 'SPEND_UNAVAILABLE' || data.code === 'SPEND_INVALID_INPUT') throw new SpendError('SPEND_UNAVAILABLE');
  const { ok, code, ...extra } = data;
  throw new SpendError(code, extra);
}

export async function reserveSpend(db, { userId, meter, upperBoundMicroCny: bound, requestId, attemptNo } = {}) {
  if (!isUuid(userId) || !isMeter(meter) || !isAmount(bound) || !isUuid(requestId) || !Number.isSafeInteger(attemptNo) || attemptNo < 1) throw invalid();
  const data = await rpc(db, 'spend_reserve', {
    p_user: userId, p_meter: meter, p_upper_bound_micro_cny: bound, p_request_id: requestId, p_attempt_no: attemptNo,
  });
  if (typeof data.reservation_id !== 'string') throw new SpendError('SPEND_UNAVAILABLE');
  return { reservationId: data.reservation_id, remaining: data.remaining, state: data.state, replayed: data.replayed === true };
}

export async function settleSpend(db, reservationId, actualMicroCny) {
  if (!isUuid(reservationId) || !isAmount(actualMicroCny)) throw invalid();
  const data = await rpc(db, 'spend_settle', { p_reservation: reservationId, p_actual_micro_cny: actualMicroCny });
  return {
    reservationId: data.reservation_id, state: data.state, reservedMicroCny: data.reserved_micro_cny,
    settledMicroCny: data.settled_micro_cny, replayed: data.replayed === true,
  };
}

export async function releaseSpend(db, reservationId) {
  if (!isUuid(reservationId)) throw invalid();
  const data = await rpc(db, 'spend_release', { p_reservation: reservationId });
  return { reservationId: data.reservation_id, state: data.state, replayed: data.replayed === true };
}

export async function spendStatus(db, userId, meter) {
  if (!isUuid(userId) || !isMeter(meter)) throw invalid();
  const data = await rpc(db, 'spend_status', { p_user: userId, p_meter: meter });
  return {
    meter: data.meter, window: data.window, windowStart: data.window_start,
    limit: data.limit, used: data.used, reserved: data.reserved, remaining: data.remaining,
  };
}
