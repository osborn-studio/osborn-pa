// lib/i18n/timezone.js — the single home for timezone logic (blueprint v2
// PR6). Pure functions, safe on both server and client. Storage stays
// UTC (timestamptz); "which day / what wall-clock" questions are answered
// here, parameterized by an IANA timezone.
//
// Do NOT add inline `toLocaleDateString(..., { timeZone: "Asia/Shanghai" })`
// calls elsewhere — no-hardcoded-timezone.test.js fails the build if you do.
// Server code resolves a user's timezone via api/lib/user-settings.js.

/**
 * Owner-continuity default. Every pre-multi-tenant row and the owner
 * account live on Beijing time; new users get their own value in
 * user_settings ('timezone' key).
 */
export const DEFAULT_TIMEZONE = "Asia/Shanghai";

/** True when `tz` is an IANA name Intl can resolve. */
export function isValidTimezone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Intl formatters are expensive to construct (hot paths format every
// event row) — cache one per (timezone, kind).
const _formatters = new Map();

function dateFormatter(tz) {
  const key = `date:${tz}`;
  let f = _formatters.get(key);
  if (!f) {
    // sv-SE renders as YYYY-MM-DD.
    f = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    _formatters.set(key, f);
  }
  return f;
}

function hhmmFormatter(tz) {
  const key = `hhmm:${tz}`;
  let f = _formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
    _formatters.set(key, f);
  }
  return f;
}

function weekdayFormatter(tz) {
  const key = `wd:${tz}`;
  let f = _formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" });
    _formatters.set(key, f);
  }
  return f;
}

/** Wall-clock date "YYYY-MM-DD" in `tz` at instant `date`. */
export function localDateISO(tz = DEFAULT_TIMEZONE, date = new Date()) {
  return dateFormatter(tz).format(date);
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock weekday in `tz` at instant `date`: 0=Sunday .. 6=Saturday. */
export function localWeekday(tz = DEFAULT_TIMEZONE, date = new Date()) {
  return WEEKDAYS[weekdayFormatter(tz).format(date)];
}

/** Wall-clock "HH:MM" in `tz` at instant `date`. */
export function localHHMM(tz = DEFAULT_TIMEZONE, date = new Date()) {
  // Some runtimes emit "24:xx" for midnight with hour12:false — normalize.
  const s = hhmmFormatter(tz).format(date);
  return s.startsWith("24") ? `00${s.slice(2)}` : s;
}

function offsetFormatter(tz) {
  const key = `off:${tz}`;
  let f = _formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" });
    _formatters.set(key, f);
  }
  return f;
}

/** UTC offset of `tz` at instant `date`, as "+08:00" / "-05:00" / "+00:00". */
export function zoneOffsetISO(tz = DEFAULT_TIMEZONE, date = new Date()) {
  const part = offsetFormatter(tz).formatToParts(date).find((p) => p.type === "timeZoneName");
  const m = /GMT([+-]\d{2}:\d{2})?/.exec(part?.value || "");
  return m?.[1] || "+00:00";
}

/**
 * Compose a full ISO timestamp from a wall-clock date + "HH:MM" in `tz`,
 * e.g. ("2026-03-22", "09:00", "Asia/Shanghai") → "2026-03-22T09:00:00+08:00".
 * The offset is evaluated at that date's UTC noon — exact everywhere
 * except within a few hours of a DST switch, which is the standard
 * approximation absent a full tz library.
 */
export function composeISO(dateIso, hhmm, tz = DEFAULT_TIMEZONE) {
  if (!dateIso || !hhmm) return null;
  const offset = zoneOffsetISO(tz, new Date(`${dateIso}T12:00:00Z`));
  return `${dateIso}T${hhmm}:00${offset}`;
}

/** Wall-clock date in `tz`, `days` from instant `from` ("today + N"). */
export function shiftedDateISO(tz = DEFAULT_TIMEZONE, days = 0, from = new Date()) {
  return localDateISO(tz, new Date(from.getTime() + days * 86400000));
}

/**
 * Pure calendar arithmetic on an ISO date string — "2026-03-21" + 1 →
 * "2026-03-22". Timezone-independent by construction (anchored at UTC
 * noon so DST can never move the date), which is why call sites that
 * previously anchored at `T00:00:00+08:00` can use this for any user.
 */
export function addDaysToISODate(dateIso, days) {
  if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return "";
  const d = new Date(`${dateIso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return "";
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
