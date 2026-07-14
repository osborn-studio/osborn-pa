// app/api/lib/user-settings.js — server-side reader for the user_settings
// table (migration 0015). Blueprint v2 PR6: routes resolve the user's
// timezone here instead of hardcoding Asia/Shanghai.
//
// user_settings rows are (user_id, key, value jsonb). The 'timezone' key
// holds a JSON string, e.g. '"Asia/Shanghai"'. Reads run on the
// service-role client (getSupabase), so RLS does not apply; scoping is
// explicit via .eq('user_id', …).

import { getSupabase } from "./knowledge/supabase.js";
import { getOwnerUserId } from "./auth/resolve-user.js";
import { DEFAULT_TIMEZONE, isValidTimezone } from "../../../lib/i18n/timezone.js";

// Serverless instances live for many requests — a short TTL cache keeps
// per-request settings lookups from hammering the table.
const TTL_MS = 60_000;
let _cache = new Map(); // userId → { value, at }

export function _resetSettingsCache() {
  _cache = new Map();
}

async function readSetting(userId, key) {
  const sb = getSupabase();
  const { data } = await sb
    .from("user_settings")
    .select("value")
    .eq("user_id", userId)
    .eq("key", key)
    .maybeSingle();
  return data ? data.value : undefined;
}

/**
 * The user's IANA timezone, falling back to DEFAULT_TIMEZONE when the
 * user is unknown, unset, or holds an invalid value. Never throws —
 * "what day is it" must not take a route down.
 */
export async function getUserTimezone(userId) {
  if (!userId) return DEFAULT_TIMEZONE;

  const hit = _cache.get(userId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

  let tz = DEFAULT_TIMEZONE;
  try {
    const raw = await readSetting(userId, "timezone");
    if (isValidTimezone(raw)) tz = raw;
  } catch {
    // table unreachable → fall back; do not cache failures long-term
    return DEFAULT_TIMEZONE;
  }
  _cache.set(userId, { value: tz, at: Date.now() });
  return tz;
}

/** Timezone for owner-context paths (cron, inbox token, iCal feeds). */
export async function getOwnerTimezone() {
  return getUserTimezone(getOwnerUserId());
}
