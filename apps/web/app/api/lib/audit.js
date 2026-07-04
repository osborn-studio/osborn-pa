// app/api/lib/audit.js — append-only audit trail writer (blueprint v2
// §6/§14; table shipped in migration 0015). Mutating routes call
// recordAudit after a successful write. Failure-safe by design: an
// audit hiccup must never fail the user's request — errors are logged
// and swallowed.
//
// Writes run on the service-role client; RLS on audit_log only carries
// read-own / insert-own policies for end-user JWTs, the server writes
// on behalf of the resolved user.

import { getSupabase } from "./knowledge/supabase.js";

/**
 * @param {Object} e
 * @param {string} e.userId  resolved owner of the action (required)
 * @param {string} e.event   dotted verb, e.g. 'energy.upserted'
 * @param {Object} [e.payload] small JSON details (ids, keys — no bodies)
 */
export async function recordAudit({ userId, event, payload = {} }) {
  if (!userId || !event) return;
  try {
    const sb = getSupabase();
    await sb.from("audit_log").insert({ user_id: userId, event, payload });
  } catch (err) {
    console.warn("[audit] write failed:", err?.message || err);
  }
}
