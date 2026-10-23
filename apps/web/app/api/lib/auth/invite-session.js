// Server-side fallback for /auth/set-password (W2, 2026-10-23). The page normally reads the invite session from
// the browser client; when that comes back empty these handlers answer from the server's view of the cookies:
//   GET  /api/auth/session            {ok, user_id?}: is there a valid session on the server (getUser, revalidated)?
//   POST /api/auth/set-password       {password}: set it server-side (the browser client has no session to update with)
//   POST /api/auth/set-password/event {event, code?}: bounded page telemetry written to audit_log (user_id only).
// Same origin; answers are private/no-store; an auth/provider error text is never returned, only stable codes.
// A returned getUser() error is classified before it is read as "no session": a network or 5xx failure is a 503
// the page retries, only a definitive missing session / 4xx is a 401.
import { NextResponse } from 'next/server';
import { stableAuthErrorCode } from '../../../../lib/auth/errors.js';
import { recordAudit } from '../audit.js';
import { assertSameOrigin, fail, readJson } from '../invite/http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 72; // bcrypt input limit
export const PAGE_EVENTS = new Set(['session_browser', 'session_server_only', 'update_ok', 'update_failed']);
export const EVENT_CODES = new Set(['email_not_confirmed', 'invalid_credentials', 'rate_limited', 'invalid_email', 'network_error', 'auth_error']);

const NO_STORE = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const reply = (body, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });
const refusal = e => (e?.status ? reply({ ok: false, code: e.code }, e.status) : reply({ ok: false, code: 'AUTH_UNAVAILABLE' }, 503));

const isTransient = error => {
  const status = Number(error?.status);
  if (error?.name === 'AuthSessionMissingError') return false;
  if (error?.name === 'AuthRetryableFetchError') return true;
  if (status === 408 || status === 429) return true; // timeout / rate limit: the session may still be valid
  if (Number.isFinite(status) && status >= 400 && status < 500) return false;
  return true; // 5xx, status 0, unknown shapes: do not read as "no session"
};

/** {userId} | {userId: null} (definitive: no session) ; throws a 503 for a transient failure. */
async function currentUser(supabase) {
  let result;
  try { result = await supabase.auth.getUser(); } catch { throw fail('AUTH_UNAVAILABLE', 503); }
  const id = result?.data?.user?.id;
  if (UUID.test(id || '')) return { userId: id };
  if (result?.error && isTransient(result.error)) throw fail('AUTH_UNAVAILABLE', 503);
  return { userId: null };
}

/** `route` = () => ({ supabase, applyCookies }) per request (createRouteHandlerSupabase). */
const withRoute = (route, work) => async request => {
  let ctx;
  try { ctx = route(request); } catch { return reply({ ok: false, code: 'AUTH_UNAVAILABLE' }, 503); }
  let response;
  try { response = await work(request, ctx); } catch (e) { response = refusal(e); }
  return ctx.applyCookies(response);
};

export function createSessionHandler({ route }) {
  return withRoute(route, async (request, { supabase }) => {
    assertSameOrigin(request);
    const { userId } = await currentUser(supabase);
    return userId ? reply({ ok: true, user_id: userId }) : reply({ ok: false }, 401);
  });
}

export function createSetPasswordHandler({ route, audit = recordAudit }) {
  return withRoute(route, async (request, { supabase }) => {
    assertSameOrigin(request);
    const body = await readJson(request);
    const password = body?.password;
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) throw fail('INVALID_PASSWORD', 422);
    const { userId } = await currentUser(supabase);
    if (!userId) throw fail('SESSION_REQUIRED', 401);
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      const code = stableAuthErrorCode(error);
      await audit({ userId, event: 'invite.password_set_failed', payload: { code } });
      return reply({ ok: false, code }, 422);
    }
    await audit({ userId, event: 'invite.password_set', payload: { via: 'server' } });
    return reply({ ok: true });
  });
}

export function createPageEventHandler({ route, audit = recordAudit }) {
  return withRoute(route, async (request, { supabase }) => {
    assertSameOrigin(request);
    const body = await readJson(request, 1024);
    const event = body?.event;
    const code = body?.code;
    if (typeof event !== 'string' || !PAGE_EVENTS.has(event)) throw fail('INVALID_EVENT', 422);
    if (code !== undefined && !(event === 'update_failed' && typeof code === 'string' && EVENT_CODES.has(code))) throw fail('INVALID_EVENT', 422);
    const { userId } = await currentUser(supabase);
    if (!userId) throw fail('SESSION_REQUIRED', 401);
    await audit({ userId, event: `invite.page_${event}`, payload: code ? { code } : {} });
    return reply({ ok: true });
  });
}
