// app/api/lib/knowledge/dedup.js
//
// Article-level duplicate detection (design doc 33, 2026-05-17).
//
// Detection criteria — per Osborn's spec:
//   - DIFFERENT title (normalized) → ALWAYS independent (not a duplicate),
//     even if URL/content match. The user wants title to be the primary
//     identity signal.
//   - SAME title (normalized) → look at URL + author + content hash.
//     At least 2 of those 3 signals must match for "duplicate" verdict.
//     1 signal = AMBIGUOUS (caller decides).
//
// URL normalization strips share/UTM tracking parameters so the same
// tweet shared via "copy link" vs "copy share link" (which adds ?s=52)
// collapses to one canonical form.
//
// This module has ZERO runtime dependencies — pure JS, vitest-importable
// from any path. Callers (knowledge-save service, dedup audit, future
// Telegram bot patch) all share the same definition of "duplicate".

import { createHash } from 'node:crypto';

// ── URL normalization ───────────────────────────────────────────────────────
// Strip the params known to be tracking-only. Conservative list — only
// remove params that are NEVER semantically meaningful for article identity.
const TRACKING_PARAMS = new Set([
  // Twitter / X share tracking
  's', 't',
  // Generic UTM
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  // Facebook / Meta
  'fbclid', 'igshid',
  // Google
  'gclid', 'gclsrc', 'dclid',
  // Reddit / Hacker News
  'ref', 'ref_src', 'ref_url',
  // WeChat / Mp
  'from', 'isappinstalled',
  // YouTube
  'feature', 'kw',
  // Generic
  'source', 'src', 'mc_cid', 'mc_eid', '_hsenc', '_hsmi',
]);

/**
 * Normalize a URL for identity comparison. Returns the input unchanged
 * if it can't be parsed.
 *
 *   normalizeUrl("https://x.com/foo/status/1?s=52&t=abc")
 *     → "https://x.com/foo/status/1"
 *
 *   normalizeUrl("https://example.com/article#section")
 *     → "https://example.com/article"   (hash stripped — fragments aren't
 *                                        sent to the server, can't change
 *                                        article identity)
 *
 *   normalizeUrl(null)  → null
 *   normalizeUrl("")    → ""
 *   normalizeUrl(42)    → 42
 */
export function normalizeUrl(u) {
  if (!u || typeof u !== 'string') return u;
  let parsed;
  try { parsed = new URL(u); } catch { return u; }
  // Strip known tracking params
  for (const p of [...parsed.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(p)) parsed.searchParams.delete(p);
  }
  // Strip fragment — never affects server-side content
  parsed.hash = '';
  // Lowercase host (URL constructor already does most of this but be explicit)
  parsed.hostname = parsed.hostname.toLowerCase();
  // Drop trailing slash from path (only if it's just "/" trailing, not the root)
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }
  return parsed.toString();
}

// ── Title normalization ─────────────────────────────────────────────────────
/**
 * Normalize a title for identity comparison: lowercase + collapse
 * whitespace + trim. Returns "" for falsy/non-string input so callers
 * can safely `===` compare without null-guarding.
 */
export function normalizeTitle(t) {
  if (!t || typeof t !== 'string') return '';
  return t.trim().toLowerCase().replace(/\s+/g, ' ');
}

// ── Author/source-name normalization ────────────────────────────────────────
export function normalizeAuthor(a) {
  if (!a || typeof a !== 'string') return '';
  // Strip leading @ (Twitter handles) and leading/trailing whitespace
  return a.trim().replace(/^@+/, '').toLowerCase();
}

// ── Content hash ────────────────────────────────────────────────────────────
/**
 * Stable short hash of an article body for "same content" detection.
 * Whitespace-collapsed before hashing so minor formatting drift doesn't
 * defeat the match.
 */
export function contentHash(content) {
  if (!content || typeof content !== 'string') return null;
  const collapsed = content.replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(collapsed, 'utf-8').digest('hex').slice(0, 16);
}

// ── The actual classifier ───────────────────────────────────────────────────
/**
 * @typedef {Object} ArticleLike
 * @property {string} [title]
 * @property {string} [url]
 * @property {string} [author]
 * @property {string} [source_name]
 * @property {string} [content]
 */

/**
 * @typedef {Object} DedupVerdict
 * @property {'duplicate'|'ambiguous'|'distinct'} verdict
 * @property {Object} signals  Per-signal boolean breakdown
 * @property {boolean} signals.sameTitle
 * @property {boolean} signals.sameNormalizedUrl
 * @property {boolean} signals.sameAuthor
 * @property {boolean} signals.sameContentHash
 * @property {string} [reason]  Human-readable explanation
 */

/**
 * Classify two articles' relationship. See module header for the rules.
 *
 * @param {ArticleLike} a
 * @param {ArticleLike} b
 * @returns {DedupVerdict}
 */
export function classifyPair(a = {}, b = {}) {
  const sameTitle = !!normalizeTitle(a.title) && normalizeTitle(a.title) === normalizeTitle(b.title);

  // Rule 1: different title → independent. Hard short-circuit.
  if (!sameTitle) {
    return {
      verdict: 'distinct',
      signals: { sameTitle: false, sameNormalizedUrl: false, sameAuthor: false, sameContentHash: false },
      reason: 'Different titles — treated as independent articles per the title-primary identity policy.',
    };
  }

  const aUrl = normalizeUrl(a.url);
  const bUrl = normalizeUrl(b.url);
  const sameNormalizedUrl = !!aUrl && aUrl === bUrl;

  const aAuthor = normalizeAuthor(a.author || a.source_name);
  const bAuthor = normalizeAuthor(b.author || b.source_name);
  const sameAuthor = !!aAuthor && aAuthor === bAuthor;

  const aHash = contentHash(a.content);
  const bHash = contentHash(b.content);
  const sameContentHash = !!aHash && aHash === bHash;

  const matchCount = [sameNormalizedUrl, sameAuthor, sameContentHash].filter(Boolean).length;
  const signals = { sameTitle, sameNormalizedUrl, sameAuthor, sameContentHash };

  if (matchCount >= 2) {
    return {
      verdict: 'duplicate',
      signals,
      reason: `Same title plus ${matchCount}/3 corroborating signals (url=${sameNormalizedUrl ? 'Y' : 'n'} author=${sameAuthor ? 'Y' : 'n'} content=${sameContentHash ? 'Y' : 'n'}).`,
    };
  }

  if (matchCount === 1) {
    return {
      verdict: 'ambiguous',
      signals,
      reason: `Same title but only 1/3 corroborating signals — caller should ask the user.`,
    };
  }

  return {
    verdict: 'distinct',
    signals,
    reason: 'Same title but no corroborating url / author / content match — treated as distinct.',
  };
}

/**
 * Higher-level convenience: given an incoming article and a list of
 * existing rows (e.g. from a `title-bucket` Supabase query), find the
 * BEST existing match. Returns null when nothing duplicates or is
 * ambiguous.
 *
 * @param {ArticleLike} incoming
 * @param {ArticleLike[]} existingList
 * @returns {{ existing: ArticleLike, verdict: DedupVerdict } | null}
 */
export function findBestMatch(incoming, existingList = []) {
  let best = null;
  for (const ex of existingList) {
    const v = classifyPair(incoming, ex);
    if (v.verdict === 'duplicate') {
      // First definite duplicate wins (callers should pre-sort by created_at)
      return { existing: ex, verdict: v };
    }
    if (v.verdict === 'ambiguous' && !best) {
      best = { existing: ex, verdict: v };
    }
  }
  return best;
}
