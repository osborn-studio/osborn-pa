// app/api/lib/auth/integration-auth.js
// Bearer gates for API routes, split by privilege tier.
//
// Capture tier (integrationBearerAuth): accepts the private
// INTEGRATION_TOKEN or the shared INBOX_TOKEN. The inbox token ships to
// browsers via NEXT_PUBLIC_INBOX_TOKEN and bookmarklets, so it is PUBLIC by
// definition — routes on this gate must stay unprivileged, revocable
// capture entry points (canonical ingest only).
//
// Owner-admin tier (ownerAdmin, second-user design §3.2 "保持 ownerAdmin"): the owner-only
// routes. Accepts the private INTEGRATION_TOKEN bearer, the registered
// `service_principal:owner_integration` bearer, or a browser session — and for both resolved
// principals the user must hold profiles.role = 'admin' (§3.1 "admin 引导": the role decides, not
// OWNER_USER_ID). Returns { ok, status, error } so routes answer 401 (no principal) or 403
// (a principal that is not an admin) without re-deriving either.
//
// Privileged tier (privilegedAuth, @deprecated): accepts only the private
// INTEGRATION_TOKEN, its registered successor (a `service_principal` of kind
// `owner_integration` whose tenant scope is the owner — second-user design
// §3.2 "legacy 凭据的处置", P0-c) or an authenticated Supabase session. The
// public inbox token is deliberately rejected here — anything readable from
// a browser bundle must never unlock reads of private knowledge or admin
// operations.

import { resolveAuthorizedUser } from "./resolve-user.js";

function bearerToken(request) {
  const header = request?.headers?.get?.("authorization") || "";
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/** Capture gate: private INTEGRATION_TOKEN or public shared INBOX_TOKEN. */
export function integrationBearerAuth(request) {
  const tok = bearerToken(request);
  if (!tok) return false;
  const integrationToken = process.env.INTEGRATION_TOKEN;
  const inboxToken = process.env.INBOX_TOKEN;
  if (integrationToken && tok === integrationToken) return true;
  if (inboxToken && tok === inboxToken) return true;
  return false;
}

/**
 * IMA connector tier: IMA_CONNECTOR_TOKEN may only create or dedupe `channel: "ima"` items
 * identified by an IMA media id, as the owner (see imaConnectorScopeError). It is recognised only
 * when set and distinct from the other tokens, so a shared value never narrows or widens them.
 */
export function imaConnectorBearer(request) {
  const tok = bearerToken(request);
  const scoped = process.env.IMA_CONNECTOR_TOKEN;
  if (!tok || !scoped || tok !== scoped) return false;
  return scoped !== process.env.INTEGRATION_TOKEN && scoped !== process.env.INBOX_TOKEN;
}

const IMA_CONNECTOR_FIELDS = new Set(["type", "content", "channel", "extracted", "external", "strategy"]);
const IMA_MEDIA_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;

/** Why a body is outside the IMA connector's scope, or null when it is allowed. */
export function imaConnectorScopeError(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "body must be an object";
  const extra = Object.keys(body).filter((key) => !IMA_CONNECTOR_FIELDS.has(key));
  if (extra.length) return `unexpected fields: ${extra.sort().join(", ")}`;
  if (body.channel !== "ima") return "channel must be ima";
  if (body.type !== "url" && body.type !== "text") return "type must be url or text";
  const id = body.external?.id;
  if (typeof id !== "string" || !IMA_MEDIA_ID.test(id)) return "external.id must be an IMA media id";
  if (body.strategy !== undefined && body.strategy !== "auto" && body.strategy !== "skip") {
    return "strategy must be auto or skip";
  }
  return null;
}

/** Private-integration bearer only (sync). Never matches the inbox token. */
export function privilegedBearerAuth(request) {
  const tok = bearerToken(request);
  const integrationToken = process.env.INTEGRATION_TOKEN;
  return Boolean(integrationToken && tok && tok === integrationToken);
}

/** The native principal kinds the privileged gate accepts besides the owner session. */
export const PRIVILEGED_PRINCIPALS = Object.freeze({ service_principal: Object.freeze(["owner_integration"]) });

async function defaultServiceSupabase() {
  return (await import("../knowledge/supabase.js")).getServiceSupabase();
}

/** The native principal kinds ownerAdmin accepts besides the session. */
export const OWNER_ADMIN_PRINCIPALS = PRIVILEGED_PRINCIPALS;

const allow = (via, userId = null) => ({ ok: true, status: 200, via, userId });
const deny = (status) => ({ ok: false, status, error: status === 401 ? "Unauthorized" : "Forbidden" });

/** profiles.role = 'admin' for this user, read through the service client. Every failure is false. */
async function isAdminUser(userId, getServiceSupabaseImpl) {
  try {
    const db = await getServiceSupabaseImpl();
    const { data, error } = (await db.from("profiles").select("role").eq("id", userId).maybeSingle()) ?? {};
    return !error && data?.role === "admin";
  } catch {
    return false;
  }
}

/**
 * Owner-admin gate for the owner-only routes (inbox, Notion, vault, portal-*, voice-*, …).
 * - private INTEGRATION_TOKEN bearer → allowed (server-to-server, no user lookup);
 * - session or service_principal:owner_integration → allowed only when profiles.role = 'admin';
 * - no principal (anonymous, public inbox token, cron secret, unknown bearer) → 401;
 * - any other principal (non-admin, personal api_token, session/credential conflict) → 403.
 * The public inbox token and CRON_SECRET are disabled in resolution, so they never name a user here.
 * @returns {Promise<{ ok: true, status: 200, via: string, userId: string|null } | { ok: false, status: 401|403, error: string }>}
 */
export async function ownerAdmin(request, deps = {}) {
  if (privilegedBearerAuth(request)) return allow("integration_token");
  const {
    resolveAuthorizedUserImpl = resolveAuthorizedUser,
    getServiceSupabaseImpl = defaultServiceSupabase,
    ...resolverDeps
  } = deps;
  let resolved;
  try {
    resolved = await resolveAuthorizedUserImpl(request, {
      ...resolverDeps,
      getServiceSupabaseImpl,
      inboxToken: null,
      integrationToken: null,
      cronSecret: null,
      principals: OWNER_ADMIN_PRINCIPALS,
    });
  } catch {
    return deny(401);
  }
  if (resolved?.error) return deny(403);
  const { userId, source } = resolved ?? {};
  if (!userId) return deny(401);
  if (source !== "session" && source !== "service_principal") return deny(403);
  return (await isAdminUser(userId, getServiceSupabaseImpl)) ? allow(source, userId) : deny(403);
}

/**
 * @deprecated Use ownerAdmin (owner-only routes) or the grant-based route-auth helper (user routes).
 * Kept only while the grant-based user routes are converted (P0-b2-A).
 * Privileged gate: private INTEGRATION_TOKEN bearer, the registered
 * `service_principal:owner_integration` bearer (resolved through the
 * credential tables to the owner), or the configured owner Supabase session.
 * Resolution runs with every legacy token credential disabled so the public
 * inbox token can never satisfy this gate. Fails closed when OWNER_USER_ID is
 * missing, and a principal that resolves to anyone but the owner is refused.
 */
export async function privilegedAuth(request, deps = {}) {
  if (privilegedBearerAuth(request)) return true;
  const {
    resolveAuthorizedUserImpl = resolveAuthorizedUser,
    ownerUserId = process.env.OWNER_USER_ID,
  } = deps;
  if (!ownerUserId) return false;
  try {
    const { userId, source } = await resolveAuthorizedUserImpl(request, {
      inboxToken: null,
      integrationToken: null,
      cronSecret: null,
      principals: PRIVILEGED_PRINCIPALS,
    });
    return Boolean(userId === ownerUserId && (source === "session" || source === "service_principal"));
  } catch {
    return false;
  }
}
