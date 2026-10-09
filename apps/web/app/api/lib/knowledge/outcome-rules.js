// Shared by the calibration report and the Reader label row (knowledge loop item 9 follow-up).
// An after-reading outcome given within a minute of the before label cannot reflect reading
// (2026-10-09: a 20-pair trial had a median of 2.5 s), so such pairs do not count. The database
// count (migration 20261009100000) applies the same 60-second rule.
export const MIN_READ_SECONDS = 60;
export function tooQuick(row) {
  if (!row?.before_label || !row?.after_label || !row.before_at || !row.after_at) return false;
  return Date.parse(row.after_at) - Date.parse(row.before_at) < MIN_READ_SECONDS * 1000;
}
