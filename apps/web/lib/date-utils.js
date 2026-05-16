// lib/date-utils.js — small, JSX-free, vitest-importable date helpers.
//
// 2026-05-16 (design doc 31, bug-4) — extracted out of components/lib.js
// because that file mixes in JSX SVG icons, which vite's import-analysis
// plugin can't parse from a `.js` extension. Tests import this module
// directly; runtime code re-exports it from components/lib.js for
// backward compatibility.

const _YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalise a date-like input to a strict "YYYY-MM-DD" string.
 *
 * - "2026-05-16"                  → "2026-05-16"
 * - "2026-05-16T07:00:00.000Z"    → "2026-05-16"   ← the actual bug case
 * - null / undefined / ""         → null
 * - non-string                    → null
 * - "not a date" / "2026/05/16"   → null (strict shape match)
 *
 * Why the regex check after slicing: `"hello world".slice(0, 10)` is a
 * 10-character string but obviously not a date. Without the regex,
 * downstream `new Date(...)` would silently produce Invalid Date and
 * leak "Invalid Date" to the UI.
 *
 * @param {unknown} d
 * @returns {string|null}
 */
export function toLocalDateString(d) {
  if (!d || typeof d !== 'string') return null;
  const head = d.slice(0, 10);
  return _YMD_RE.test(head) ? head : null;
}
