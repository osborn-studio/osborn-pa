// app/api/lib/auth/resolve-user.js
// Phase 3 foundation (design doc 37) — resolve the effective user for an
// API request so data routes can scope queries by `user_id`.
//
// Resolution order:
//   1. Supabase browser session  → the logged-in user (only when the
//      MULTI_TENANT_READS flag is on, to avoid an extra auth round-trip
//      on every request while multi-tenancy is still dark-launched).
//   2. Private INTEGRATION_TOKEN  → the OWNER account (server-side
//      integrations only; never shipped to the browser, so it can rotate
//      independently of the shared inbox token below).
//   3. Shared INBOX_TOKEN         → the OWNER account (Telegram bot,
//      Safari/Chrome clippers, the web NEXT_PUBLIC_INBOX_TOKEN).
//   4. CRON_SECRET                → the OWNER account (scheduled jobs).
//   5. none                       → { userId: null }.
//
// During the single-tenant transition every path resolves to the owner,
// so behaviour is identical to today. The read-scoping switch lives
// behind MULTI_TENANT_READS (default off), mirroring the existing
// LOCAL_FIRST_CANONICAL flag pattern — the machinery ships dark and the
// risky read filter is flipped on later, with the owner watching.

import { getServerSupabase } from "../../../../lib/supabase/server.js";

/** The owner account's auth.users id (set as a Vercel env). */
export function getOwnerUserId() {
  const v = process.env.OWNER_USER_ID;
  return v && typeof v === "string" ? v.trim() : null;
}

/** Read-scoping master switch. Off by default — see module header. */
export function multiTenantReadsEnabled() {
  return process.env.MULTI_TENANT_READS === "on";
}

function bearerToken(request) {
  const h = request?.headers?.get?.("authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/**
 * Resolve the effective user id for a request.
 *
 * @param {Request} request
 * @param {object} [deps] injectable for tests
 * Explicit deps.integrationToken: null disables private bearer authentication.
 * Omitted/undefined uses the environment default; do not replace explicit null
 * with a `??` default, which would silently re-enable the private bearer.
 * @returns {Promise<{ userId: string|null, source: string|null }>}
 */
export async function resolveUserId(request, deps = {}) {
  const {
    getServerSupabaseImpl = getServerSupabase,
    inboxToken = process.env.INBOX_TOKEN,
    integrationToken = process.env.INTEGRATION_TOKEN,
    cronSecret = process.env.CRON_SECRET,
    ownerUserId = getOwnerUserId(),
    // Only do the live session lookup when reads are scoped — otherwise
    // it adds a Supabase auth round-trip to every request for no benefit
    // (single tenant resolves to owner regardless).
    checkSession = multiTenantReadsEnabled(),
  } = deps;

  // 1. Browser session (flag-gated to avoid latency while dark).
  if (checkSession) {
    try {
      const sb = await getServerSupabaseImpl();
      const { data } = await sb.auth.getUser();
      if (data?.user?.id) return { userId: data.user.id, source: "session" };
    } catch {
      // Not in a request/cookie context, or no session — fall through.
    }
  }

  // 2. Private integration token → owner. Checked before the shared inbox
  //    token so the two credentials stay independent once their values
  //    diverge (the inbox token is public via NEXT_PUBLIC_INBOX_TOKEN).
  const tok = bearerToken(request);
  if (integrationToken && tok && tok === integrationToken && ownerUserId) {
    return { userId: ownerUserId, source: "integration_token" };
  }

  // 3. Shared inbox token → owner.
  if (inboxToken && tok && tok === inboxToken && ownerUserId) {
    return { userId: ownerUserId, source: "inbox_token" };
  }

  // 4. Cron secret (?secret= query param or x-cron-secret header) → owner.
  let secretParam = null;
  try {
    secretParam = new URL(request.url).searchParams.get("secret");
  } catch {
    secretParam = null;
  }
  const secretHeader = request?.headers?.get?.("x-cron-secret") || null;
  if (cronSecret && (secretParam === cronSecret || secretHeader === cronSecret) && ownerUserId) {
    return { userId: ownerUserId, source: "cron" };
  }

  return { userId: null, source: null };
}

/**
 * Never-null variant for the single-tenant transition: an unresolved
 * request maps to the owner account so production can't break if session
 * resolution hiccups. Returns { userId: null } only when OWNER_USER_ID is
 * unset (i.e. the env wasn't provisioned).
 */
export async function resolveUserIdOrOwner(request, deps = {}) {
  const res = await resolveUserId(request, deps);
  if (res.userId) return res;
  const ownerUserId = deps.ownerUserId ?? getOwnerUserId();
  return ownerUserId ? { userId: ownerUserId, source: "owner_fallback" } : res;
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
    checkSession: true,
    inboxToken: null,
    cronSecret: null,
  });
}

/**
 * Build the scope object the canonical data services accept.
 * `scopeReads` only filters reads when the master flag is on AND a user
 * was resolved — otherwise reads stay global (today's behaviour) while
 * writes still stamp user_id.
 */
export function buildScope({ userId }) {
  return { userId: userId || null, scopeReads: multiTenantReadsEnabled() && !!userId };
}
