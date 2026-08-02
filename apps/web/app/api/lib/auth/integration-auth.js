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
// INTEGRATION_TOKEN or an authenticated Supabase session. The public inbox
// token is deliberately rejected here — anything readable from a browser
// bundle must never unlock reads of private knowledge or admin operations.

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

/** Private-integration bearer only (sync). Never matches the inbox token. */
export function privilegedBearerAuth(request) {
  const tok = bearerToken(request);
  const integrationToken = process.env.INTEGRATION_TOKEN;
  return Boolean(integrationToken && tok && tok === integrationToken);
}

/**
 * Privileged gate: private INTEGRATION_TOKEN bearer, or the configured owner
 * Supabase session. Session resolution runs with every token credential
 * disabled so the public inbox token can never satisfy this gate. Session
 * access fails closed when OWNER_USER_ID is missing.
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
    });
    return Boolean(userId === ownerUserId && source === "session");
  } catch {
    return false;
  }
}
