// app/api/lib/strategic-radar/auth.js — auth helpers for the strategic radar
// (design doc §4; gap report P4; security ruling 2026-07-11). Two distinct
// gates, deliberately NOT the shared resolveUserOrReject chain (which also
// accepts the inbox token and the cron secret) — and deliberately stricter
// than the rest of the app:
//
//   • sessionAuth() — for the browser routes (current/history/decisions and
//     the browser channel of run). SESSION-ONLY: it calls resolveUserId with
//     the shared-token and cron branches explicitly disabled (inboxToken and
//     cronSecret passed as null). Rationale: the web client ships the shared
//     inbox token in the public bundle as NEXT_PUBLIC_INBOX_TOKEN, so any
//     visitor can extract it — it can never authenticate this feature.
//
//   • machineAuth() — for the ingest/run routes the Mac mini worker calls.
//     Bearer token = STRATEGIC_RADAR_TOKEN ONLY. There is no fallback to the
//     shared token (same NEXT_PUBLIC bundle-exposure reason). If
//     STRATEGIC_RADAR_TOKEN is not provisioned, the machine path always
//     rejects. A valid token resolves the acting identity to OWNER_USER_ID —
//     a machine identity, not a browser fallback.

import { getOwnerUserId, resolveUserId } from "../auth/resolve-user.js";

function bearerToken(request) {
  const h = request?.headers?.get?.("authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/**
 * Resolve a browser identity from the Supabase session ONLY.
 * The shared-token and cron branches of resolveUserId are dead ends here
 * (passed as null), so a publicly-extractable token can never resolve.
 *
 * @param {Request} request
 * @param {object} [deps] injectable for tests (e.g. getServerSupabaseImpl)
 * @returns {Promise<string|null>} userId or null
 */
export async function sessionAuth(request, deps = {}) {
  const { userId } = await resolveUserId(request, {
    ...deps,
    checkSession: true,
    inboxToken: null,
    cronSecret: null,
  });
  return userId || null;
}

/**
 * Resolve the machine identity for ingest/run. Dedicated token only.
 * @returns {{ ok: true, userId: string } | { ok: false }}
 */
export function machineAuth(request, deps = {}) {
  const {
    strategicToken = process.env.STRATEGIC_RADAR_TOKEN,
    ownerUserId = getOwnerUserId(),
  } = deps;

  const tok = bearerToken(request);
  if (!strategicToken || !tok || tok !== strategicToken || !ownerUserId) {
    return { ok: false };
  }
  return { ok: true, userId: ownerUserId };
}
