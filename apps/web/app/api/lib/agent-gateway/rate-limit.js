// app/api/lib/agent-gateway/rate-limit.js
// Fixed-window quotas, per user (agent gateway spec §4.3). The database owns the counters (agent_rate_take); this module
// only aligns the window and maps the answer. A refused attempt still counts (the RPC increments first) and carries
// retry_after_s. Any RPC error, malformed answer or thrown exception fails closed as TEMPORARILY_UNAVAILABLE (G7).
import { GatewayError } from './errors.js';

/** Code constants: changing a quota is a PR, not a setting. */
export const RATE_LIMITS = Object.freeze({
  read: Object.freeze({ limit: 120, windowMs: 60_000 }),
  write: Object.freeze({ limit: 30, windowMs: 60_000 }),
  search_day: Object.freeze({ limit: 2000, windowMs: 86_400_000 }),
});

/** Start of the current fixed window for a class: aligned to the UTC minute (read / write) or the UTC day (search_day). */
export function windowStart(rateClass, now) {
  const spec = RATE_LIMITS[rateClass];
  if (!spec) throw new Error('RATE_CLASS');
  const at = now instanceof Date ? now.getTime() : Number(now);
  return new Date(Math.floor(at / spec.windowMs) * spec.windowMs);
}

/**
 * Take one unit of `rateClass` for the principal. Resolves on success; throws GatewayError(RATE_LIMITED, retry_after_s) when the
 * window is spent and GatewayError(TEMPORARILY_UNAVAILABLE) when the counter cannot be trusted.
 */
export async function takeRate(db, principal, rateClass, now) {
  const spec = RATE_LIMITS[rateClass];
  if (!spec) throw new GatewayError('TEMPORARILY_UNAVAILABLE', 'unknown rate class');
  let response;
  try {
    response = await db.rpc('agent_rate_take', {
      p_user: principal.userId,
      p_token: principal.tokenId,
      p_class: rateClass,
      p_window_start: windowStart(rateClass, now).toISOString(),
      p_limit: spec.limit,
    });
  } catch {
    throw new GatewayError('TEMPORARILY_UNAVAILABLE', 'rate limiter unavailable');
  }
  const { data, error } = response ?? {};
  if (error || !data || typeof data !== 'object') throw new GatewayError('TEMPORARILY_UNAVAILABLE', 'rate limiter unavailable');
  if (data.ok === true) return;
  if (data.ok === false && data.code === 'RATE_LIMITED' && Number.isInteger(data.retry_after_s) && data.retry_after_s >= 1) {
    throw new GatewayError('RATE_LIMITED', 'rate limit exceeded', { retry_after_s: Math.min(data.retry_after_s, 86_400) });
  }
  throw new GatewayError('TEMPORARILY_UNAVAILABLE', 'rate limiter unavailable');
}
