// app/api/lib/auth/owner-integration.js
// Second-user design §3.2 "legacy 凭据的处置" / §3.3, plan P0-c.
//
// Two questions every owner-only side effect and every server-to-server "act as the owner" call
// has to answer, in one place:
//
//   isOwnerUser(userId)        — is this resolved user the owner account (OWNER_USER_ID)?
//   isNonOwnerUser(userId)     — a resolved user that is NOT the owner. `null` (nothing resolved,
//                                or OWNER_USER_ID not provisioned) is not "non-owner": it keeps the
//                                single-tenant legacy behaviour unchanged for the owner's deployment.
//   ownerIntegrationBearer()   — the bearer PA's own server-side calls send when they act as the
//                                owner (Telegram webhook → /api/understand, Discord/Feishu adapters,
//                                the legacy vault writer). OWNER_INTEGRATION_TOKEN when set — the
//                                plaintext whose sha256 the operator registered through
//                                admin_register_service_principal('owner_integration', …,
//                                tenant_scope={users:[OWNER]}) — otherwise the legacy
//                                INTEGRATION_TOKEN, so production keeps working before the
//                                principal is registered. Never the public INBOX_TOKEN.
//
// Reads env directly; no imports from resolve-user.js so it is safe in every module.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const canonical = (value) => (typeof value === "string" && UUID.test(value.trim()) ? value.trim().toLowerCase() : null);

/** True only when `userId` is the configured owner account. */
export function isOwnerUser(userId, env = process.env) {
  const owner = canonical(env?.OWNER_USER_ID);
  const id = canonical(userId);
  return Boolean(owner && id && id === owner);
}

/**
 * True for a resolved user who is not the owner: the §3.3 gate for the owner-only side effects
 * (direct vault write, articles_queue, synchronous classification). Fails closed: a resolved user
 * is non-owner unless OWNER_USER_ID is configured AND matches, so an unprovisioned or malformed
 * owner id never lets a personal-token or session user onto the owner's path. Only an unresolved
 * user (null) is not non-owner — that is the legacy single-tenant path, which P0-b2 retires
 * separately (I1); this gate never widens it.
 */
export function isNonOwnerUser(userId, env = process.env) {
  if (canonical(userId) === null) return false;
  return !isOwnerUser(userId, env);
}

/**
 * The bearer PA's internal calls present when they act as the owner, or null when none is usable.
 * OWNER_INTEGRATION_TOKEN wins; INTEGRATION_TOKEN is the fallback. A value equal to the public
 * INBOX_TOKEN / NEXT_PUBLIC_INBOX_TOKEN is refused: the public credential must never carry an
 * internal privileged call.
 */
export function ownerIntegrationBearer(env = process.env) {
  const candidate = [env?.OWNER_INTEGRATION_TOKEN, env?.INTEGRATION_TOKEN]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .find(Boolean);
  if (!candidate) return null;
  const publicTokens = [env?.INBOX_TOKEN, env?.NEXT_PUBLIC_INBOX_TOKEN]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter(Boolean);
  return publicTokens.includes(candidate) ? null : candidate;
}

/** `Authorization` header for an internal owner call; throws when no private bearer is configured. */
export function ownerIntegrationAuthorization(env = process.env) {
  const bearer = ownerIntegrationBearer(env);
  if (!bearer) throw new Error("OWNER_INTEGRATION_TOKEN (or INTEGRATION_TOKEN) 未配置");
  return `Bearer ${bearer}`;
}
