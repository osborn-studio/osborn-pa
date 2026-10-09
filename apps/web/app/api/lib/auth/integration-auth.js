// app/api/lib/auth/integration-auth.js
// Bearer gates for API routes, split by privilege tier.
//
// Capture tier (integrationBearerAuth): accepts the private
// INTEGRATION_TOKEN or the shared INBOX_TOKEN. The inbox token ships to
// browsers via NEXT_PUBLIC_INBOX_TOKEN and bookmarklets, so it is PUBLIC by
// definition — routes on this gate must stay unprivileged, revocable
// capture entry points (canonical ingest only).
//
// Privileged tier (privilegedAuth): accepts only the private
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

/**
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
