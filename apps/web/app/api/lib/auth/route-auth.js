// app/api/lib/auth/route-auth.js
// Grant-based user routes (second-user design §3.2 "改为 authenticatedUser + feature_grant", P0-b2).
//
// authenticatedUser(request, { feature, deps }) resolves the caller through resolveAuthorizedUser:
// the Supabase session, the private INTEGRATION_TOKEN and service_principal:owner_integration (both
// the owner). The public inbox token and the cron secret are never credentials here, and there is no
// owner fallback. When `feature` is named the resolved user must hold that feature grant
// (public.has_feature through feature-grant.js); a missing grant, an erroring lookup or an
// unavailable service client fails closed with 403, before the route touches any data.
//
//   { ok: true, userId, principal }
//   { ok: false, status: 401, body: { error: 'Unauthorized' } }
//   { ok: false, status: 409, body: { error: 'Principal conflict', code: 'PRINCIPAL_CONFLICT' } }
//   { ok: false, status: 403, body: { error: 'Forbidden', code: 'FEATURE_NOT_GRANTED' } }
//
// The owner holds the grants of the reviewed production list (P0-a); owner-only (ownerAdmin) routes
// keep using privilegedAuth in integration-auth.js.

import { PRINCIPAL_CONFLICT, resolveAuthorizedUser } from "./resolve-user.js";
import { featureEnabled } from "./feature-grant.js";

export const FEATURE_NOT_GRANTED = "FEATURE_NOT_GRANTED";

const UNAUTHORIZED = Object.freeze({ ok: false, status: 401, body: Object.freeze({ error: "Unauthorized" }) });
const CONFLICT = Object.freeze({ ok: false, status: 409, body: Object.freeze({ error: "Principal conflict", code: PRINCIPAL_CONFLICT }) });
const FORBIDDEN = Object.freeze({ ok: false, status: 403, body: Object.freeze({ error: "Forbidden", code: FEATURE_NOT_GRANTED }) });

async function defaultDb() {
  return (await import("../knowledge/supabase.js")).getServiceSupabase();
}

/**
 * May this user use `feature`? Fails closed on every error.
 * @param {string} userId
 * @param {string} feature §3.1 feature name
 * @param {{ getDb?: () => object }} [deps]
 */
export async function userHasFeature(userId, feature, deps = {}) {
  try {
    const db = deps.getDb ? await deps.getDb() : await defaultDb();
    return (await featureEnabled(db, userId, feature)) === true;
  } catch {
    return false;
  }
}

/**
 * @param {Request} request
 * @param {{ feature?: string, deps?: { resolveImpl?: Function, getDb?: Function } & object }} [options]
 *   deps other than resolveImpl/getDb are passed to the resolver (tests inject the session there).
 */
export async function authenticatedUser(request, { feature, deps = {} } = {}) {
  const { resolveImpl = resolveAuthorizedUser, getDb, ...resolverDeps } = deps;
  let resolved;
  try {
    resolved = await resolveImpl(request, resolverDeps);
  } catch {
    return UNAUTHORIZED;
  }
  if (resolved?.error?.statusCode === 409) return CONFLICT;
  if (!resolved?.userId) return UNAUTHORIZED;
  if (feature && !(await userHasFeature(resolved.userId, feature, { getDb }))) return FORBIDDEN;
  return { ok: true, userId: resolved.userId, principal: resolved.principal };
}

/** The JSON response for a refused authenticatedUser result. */
export function authFailure(result) {
  return Response.json(result.body, { status: result.status });
}
