// app/api/lib/auth/resolve-user.js
// Phase 3 foundation (design doc 37) — resolve the effective user for an
// API request so data routes can scope queries by `user_id`.
// Second-user design §3.2 / plan P0-b1: the result also carries a unified
// principal (principal.js); `{userId, source}` is unchanged and `source` is
// derived from the principal.
//
// Resolution order:
//   1. Supabase browser session  → the logged-in user (always looked up; the
//      former read-scoping env gate is retired, P0-b2).
//   2. Personal api_tokens row    → its user (principal_type api_token, kind
//      clipper|ima_connector|bot). Only a 43-character base64url bearer is
//      looked up.
//   3. service_principal row      → its single tenant (tenant_scope.users of
//      exactly one user). Multi-tenant principals do not resolve to a user
//      (P3-a).
//   Steps 2–3 run only for callers that declare the principal kinds they
//   accept (deps.principals = { api_token: [kinds], service_principal: [kinds] },
//   §3.2 "routes authorize on principal_type and kind"); a caller without an
//   allowlist never queries the credential tables and a resolved principal of
//   an unlisted kind is not a credential for it.
//   4. Private INTEGRATION_TOKEN  → the OWNER account (server-side
//      integrations only; never shipped to the browser, so it can rotate
//      independently of the shared inbox token below).
//   5. Shared INBOX_TOKEN         → the OWNER account (Telegram bot,
//      Safari/Chrome clippers).
//   6. CRON_SECRET                → the OWNER account (scheduled jobs: ?secret=,
//      x-cron-secret, or the Vercel cron form `Authorization: Bearer <secret>`).
//   7. none                       → { userId: null }.
//
// There is no owner fallback (second-user design §2 I1, P0-b2): resolveUserOrReject
// answers an unresolved request with an UNAUTHENTICATED (401) refusal.
//
// A session and a credential that resolve to DIFFERENT users is a
// PRINCIPAL_CONFLICT (invariant I9). Every resolver here reports it as a refusal
// result ({ userId: null, error: { code, statusCode: 409 } }) — never a throw;
// rejectResolution() turns either refusal into the HTTP response.
//
// resolveAuthorizedUser and resolveUserOrReject accept the registered successor of the private
// bearer (service_principal:owner_integration → the owner) by default; see OWNER_INTEGRATION_PRINCIPALS.
//
// Every legacy_* answer is observed asynchronously (principal-observation.js) so P0-c knows which
// routes still depend on the shared credentials.
//
// buildScope always scopes reads by a resolved user.

import { getServerSupabase } from "../../../../lib/supabase/server.js";
import { isTokenShape, resolveApiToken, resolveServicePrincipal } from "./api-token.js";
import {
  NO_PRINCIPAL, apiTokenPrincipal, legacyPrincipal, resolution, servicePrincipal, sessionPrincipal,
} from "./principal.js";
import { observePrincipal } from "./principal-observation.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value) => typeof value === "string" && UUID.test(value);

/** The owner account's auth.users id (set as a Vercel env). */
export function getOwnerUserId() {
  const v = process.env.OWNER_USER_ID;
  return v && typeof v === "string" ? v.trim() : null;
}

export const PRINCIPAL_CONFLICT = "PRINCIPAL_CONFLICT";
const CONFLICT_ERROR = Object.freeze({ code: PRINCIPAL_CONFLICT, statusCode: 409 });
/** The refusal returned when a session and a credential on one request name different users. */
export function principalConflict() {
  return { ...resolution(NO_PRINCIPAL), error: CONFLICT_ERROR };
}
export const UNAUTHENTICATED = "UNAUTHENTICATED";
const UNAUTHENTICATED_ERROR = Object.freeze({ code: UNAUTHENTICATED, statusCode: 401 });
/** The refusal returned by resolveUserOrReject when nothing on the request names a user. */
export function unauthenticated() {
  return { ...resolution(NO_PRINCIPAL), error: UNAUTHENTICATED_ERROR };
}

const defaultUnauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 });
/**
 * The HTTP refusal for a resolver error, or null when the request resolved. A conflict is always
 * 409 `{ error: 'Principal conflict', code: 'PRINCIPAL_CONFLICT' }`; an unresolved request uses the
 * route's own 401 envelope (`unauthorized`), `{ error: 'Unauthorized' }` by default.
 */
export function rejectResolution(resolved, unauthorized = defaultUnauthorized) {
  if (!resolved?.error) return null;
  if (resolved.error.statusCode === 409) {
    return Response.json({ error: "Principal conflict", code: PRINCIPAL_CONFLICT }, { status: 409 });
  }
  return unauthorized();
}

function bearerToken(request) {
  const h = request?.headers?.get?.("authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

async function sessionUserId(getServerSupabaseImpl) {
  try {
    const sb = await getServerSupabaseImpl();
    const { data } = await sb.auth.getUser();
    return data?.user?.id || null;
  } catch {
    // Not in a request/cookie context, or no session — fall through.
    return null;
  }
}

// The service client is resolved only when a bearer has the native token shape, so routes whose
// callers never present one (every production caller today) do not touch it at all.
async function defaultServiceSupabase() {
  return (await import("../knowledge/supabase.js")).getServiceSupabase();
}

const acceptedKinds = (principals, type) => (Array.isArray(principals?.[type]) ? principals[type] : []);

/**
 * The registered successor of INTEGRATION_TOKEN (second-user design §3.2 "INTEGRATION_TOKEN 不降级",
 * P0-c): a `service_principal` of kind `owner_integration` whose tenant scope is the owner. The two
 * owner-resolving helpers below accept it by default wherever they accept the private bearer, so
 * every privilegedAuth consumer (knowledge-sync, obsidian-write, /api/understand, …) resolves the
 * same owner from either credential. `integrationToken: null` disables both; an explicit
 * `deps.principals` always wins.
 */
export const OWNER_INTEGRATION_PRINCIPALS = Object.freeze({ service_principal: Object.freeze(["owner_integration"]) });
const defaultPrincipals = (deps) => (deps.principals !== undefined ? deps.principals : deps.integrationToken === null ? null : OWNER_INTEGRATION_PRINCIPALS);

/**
 * Steps 2–3: the native credential tables, for the kinds the caller accepts. Only well-formed
 * tokens are hashed, only the tables with an accepted kind are queried; never throws.
 */
async function nativePrincipal(tok, getServiceSupabaseImpl, principals) {
  const tokenKinds = acceptedKinds(principals, "api_token"), principalKinds = acceptedKinds(principals, "service_principal");
  if ((!tokenKinds.length && !principalKinds.length) || !isTokenShape(tok)) return null;
  let db;
  try { db = await getServiceSupabaseImpl(); } catch { return null; }
  if (tokenKinds.length) {
    const token = await resolveApiToken(db, tok);
    if (token.ok) return tokenKinds.includes(token.kind) ? apiTokenPrincipal(token.userId, token.kind) : null;
  }
  if (principalKinds.length) {
    const principal = await resolveServicePrincipal(db, tok);
    if (!principal.ok || !principalKinds.includes(principal.kind)) return null;
    const users = principal.tenantScope?.users;
    if (!Array.isArray(users) || users.length !== 1 || !isUuid(users[0])) return null; // multi-tenant: P3-a
    return servicePrincipal(users[0], principal.kind);
  }
  return null;
}

/** Steps 4–5: the shared environment bearers, each mapped to the owner. */
function legacyBearerPrincipal(tok, { integrationToken, inboxToken, ownerUserId }) {
  if (!ownerUserId) return null;
  // Private integration token first so the two credentials stay independent once their values
  // diverge (the inbox token is public via NEXT_PUBLIC_INBOX_TOKEN).
  if (integrationToken && tok === integrationToken) return legacyPrincipal(ownerUserId, "integration");
  if (inboxToken && tok === inboxToken) return legacyPrincipal(ownerUserId, "inbox");
  return null;
}

/**
 * Step 6: CRON_SECRET as ?secret= query param, x-cron-secret header or the bearer Vercel cron sends,
 * mapped to the owner.
 */
function cronPrincipal(request, tok, cronSecret, ownerUserId) {
  if (!cronSecret || !ownerUserId) return null;
  let secretParam = null;
  try {
    secretParam = new URL(request.url).searchParams.get("secret");
  } catch {
    secretParam = null;
  }
  const secretHeader = request?.headers?.get?.("x-cron-secret") || null;
  return secretParam === cronSecret || secretHeader === cronSecret || tok === cronSecret ? legacyPrincipal(ownerUserId, "cron") : null;
}

function observe(observeImpl, request, provenance) {
  try { observeImpl(request, provenance); } catch { /* observation is best effort */ }
}

/**
 * Resolve the effective user id for a request.
 *
 * @param {Request} request
 * @param {object} [deps] injectable for tests
 * Explicit deps.integrationToken: null disables private bearer authentication.
 * Omitted/undefined uses the environment default; do not replace explicit null
 * with a `??` default, which would silently re-enable the private bearer.
 * deps.principals: the native principal kinds this caller accepts, e.g.
 * { api_token: ['clipper'], service_principal: ['owner_integration'] }. Omitted
 * means none: the credential tables are not consulted.
 * deps.checkSession: false skips the session lookup (default true).
 * @returns {Promise<{ userId: string|null, source: string|null, principal: object, error?: { code: 'PRINCIPAL_CONFLICT', statusCode: 409 } }>}
 *   `error` is present only when the session and a credential name different users (userId is then null).
 */
export async function resolveUserId(request, deps = {}) {
  const {
    getServerSupabaseImpl = getServerSupabase,
    getServiceSupabaseImpl = defaultServiceSupabase,
    inboxToken = process.env.INBOX_TOKEN,
    integrationToken = process.env.INTEGRATION_TOKEN,
    cronSecret = process.env.CRON_SECRET,
    ownerUserId = getOwnerUserId(),
    checkSession = true,
    principals = null,
    observe: observeImpl = observePrincipal,
  } = deps;

  // 1. Browser session.
  const sessionId = checkSession ? await sessionUserId(getServerSupabaseImpl) : null;

  // 2–6. One credential: native tables, then the legacy bearers, then the cron secret.
  const tok = bearerToken(request);
  const credential = (tok && ((await nativePrincipal(tok, getServiceSupabaseImpl, principals))
    ?? legacyBearerPrincipal(tok, { integrationToken, inboxToken, ownerUserId })))
    || cronPrincipal(request, tok, cronSecret, ownerUserId);

  // I9: one request belongs to one tenant.
  if (sessionId && credential && credential.user_id.toLowerCase() !== sessionId.toLowerCase()) return principalConflict();
  if (sessionId) return resolution(sessionPrincipal(sessionId));
  if (!credential) return resolution(NO_PRINCIPAL);
  if (credential.principal_type === "legacy") observe(observeImpl, request, credential.provenance);
  return resolution(credential);
}

/**
 * Resolve the user a request acts for, or refuse it (second-user design §2 I1, P0-b2). The chain is
 * resolveUserId's — session, the native principals the caller accepts (by default
 * service_principal:owner_integration), INTEGRATION_TOKEN, INBOX_TOKEN, CRON_SECRET — and there is
 * no owner fallback: an unresolved request is `{ userId: null, error: { code: 'UNAUTHENTICATED',
 * statusCode: 401 } }`, a session/credential conflict `{ userId: null, error: { code:
 * 'PRINCIPAL_CONFLICT', statusCode: 409 } }`. Never throws; rejectResolution() renders the refusal.
 */
export async function resolveUserOrReject(request, deps = {}) {
  const res = await resolveUserId(request, { ...deps, principals: defaultPrincipals(deps) });
  if (res.error || res.userId) return res;
  return unauthenticated();
}

/**
 * Authenticate a user-facing PA Cloud request without owner fallback.
 * Browser calls use the Supabase session; trusted server-side integrations
 * may use the private INTEGRATION_TOKEN and map to OWNER_USER_ID. The
 * shared INBOX_TOKEN and CRON_SECRET are deliberately rejected here: the
 * inbox token ships in browser bundles (public by definition) and must not
 * unlock authenticated PA Cloud reads or decisions.
 * Pass integrationToken: null to disable private bearer fallback explicitly;
 * it must not be `??` defaulted back to the environment secret.
 */
export async function resolveAuthorizedUser(request, deps = {}) {
  return resolveUserId(request, {
    ...deps,
    principals: defaultPrincipals(deps),
    checkSession: true,
    inboxToken: null,
    cronSecret: null,
  });
}

/**
 * The Brain worker's principal (second-user Phase 3 §3.1): a registered `brain_worker` service
 * principal whose tenant scope names one or more users. Only brain-cloud uses this; every user
 * route keeps resolveUserId, where a principal with other than exactly one tenant never resolves
 * to a user. Never throws.
 * @returns {Promise<{ok:true,principalId:string,users:string[]}|{ok:false,code:string}>}
 *   `NOT_FOUND` means no live brain_worker principal has this token (unregistered or revoked); any
 *   other code is a failure or a refusal, never a reason to fall back to another credential.
 */
export async function resolveWorkerPrincipal(request, deps = {}) {
  const { getServiceSupabaseImpl = defaultServiceSupabase } = deps;
  const tok = bearerToken(request);
  if (!isTokenShape(tok)) return { ok: false, code: "TOKEN_SHAPE" };
  let db;
  try { db = await getServiceSupabaseImpl(); } catch { return { ok: false, code: "TOKEN_RESOLVE_FAILED" }; }
  const principal = await resolveServicePrincipal(db, tok);
  if (!principal.ok) return { ok: false, code: principal.code };
  if (principal.kind !== "brain_worker") return { ok: false, code: "WRONG_KIND" };
  const users = principal.tenantScope?.users;
  if (!Array.isArray(users) || users.length < 1 || !users.every(isUuid)) return { ok: false, code: "SCOPE_INVALID" };
  return { ok: true, principalId: principal.id, users: [...new Set(users.map((u) => u.toLowerCase()))] };
}

/**
 * Build the scope object the canonical data services accept: reads are filtered by `user_id`
 * whenever a user was resolved.
 */
export function buildScope({ userId } = {}) {
  return { userId: userId || null, scopeReads: !!userId };
}
