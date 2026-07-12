// components/strategic-radar/logic.js — pure, unit-testable helpers for the
// strategic radar dashboard (Task 9; design doc §5). No React, no fetch, no
// DOM: grouping, filtering, decision-gate validation, coverage/staleness
// labels. Kept in its own file (same rationale as review/logic.js) so vitest
// can exercise it directly under the node environment.

export const QUADRANT_KEYS = ["known_known", "known_unknown", "unknown_known", "unknown_unknown"];

// Desktop keeps the canonical 2×2 reading order. Mobile stacks decisions and
// exploration first (design doc §5: Known Unknown → Unknown Unknown →
// Unknown Known → Known Known).
export const QUADRANT_ORDER_DESKTOP = [...QUADRANT_KEYS];
export const QUADRANT_ORDER_MOBILE = ["known_unknown", "unknown_unknown", "unknown_known", "known_known"];

export const DECISION_ACTIONS = ["accept", "observe", "reject", "archive"];

/** loading → error → empty → ready. */
export function deriveViewState({ loading, error, current } = {}) {
  if (loading) return "loading";
  if (error) return "error";
  if (!current || !current.snapshot) return "empty";
  return "ready";
}

/**
 * Mirror of the server validateDecision gate (current.js / schema.js):
 * reject needs a non-empty reason, observe needs a review_at date, accept and
 * archive need nothing extra. Used to disable the submit control until valid.
 */
export function canSubmitDecision(action, { reason, review_at } = {}) {
  if (action === "reject") return Boolean(reason && String(reason).trim());
  if (action === "observe") return Boolean(review_at && String(review_at).trim());
  return action === "accept" || action === "archive";
}

/** Filter insights by the fields available on the wire shape. */
export function filterInsights(insights, filters = {}) {
  const {
    classification = "all",
    epistemic_status = "all",
    theme = "all",
    business_line = "all",
    query = "",
  } = filters;
  const q = String(query || "").trim().toLowerCase();
  return (insights || []).filter((ins) => {
    if (!ins) return false;
    if (classification !== "all" && ins.classification !== classification) return false;
    if (epistemic_status !== "all" && ins.epistemic_status !== epistemic_status) return false;
    if (theme !== "all" && !(ins.themes || []).includes(theme)) return false;
    if (business_line !== "all" && !(ins.business_lines || []).includes(business_line)) return false;
    if (q) {
      const hay = `${ins.title || ""} ${ins.rationale || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Bucket a flat insight list into the four quadrants (empty arrays kept). */
export function groupByQuadrant(insights) {
  const grouped = QUADRANT_KEYS.reduce((acc, k) => ({ ...acc, [k]: [] }), {});
  for (const ins of insights || []) {
    if (ins && grouped[ins.quadrant]) grouped[ins.quadrant].push(ins);
  }
  return grouped;
}

/** Hypotheses (design doc §2: Unknown Unknown must be a hypothesis). */
export function isHypothesis(insight) {
  return insight?.epistemic_status === "hypothesis" || insight?.quadrant === "unknown_unknown";
}

export function evidenceCount(insight) {
  return Array.isArray(insight?.signal_ids) ? insight.signal_ids.length : 0;
}

export function latestDecision(decisions, insightId) {
  return (decisions && decisions[insightId]) || null;
}

export function decisionState(decisions, insightId) {
  const d = latestDecision(decisions, insightId);
  return d ? d.action : null;
}

/**
 * Insights that still need a decision: undecided, or observed but past their
 * review_at date (the observation window has elapsed).
 */
export function pendingInsights(quadrants, decisions, now = new Date()) {
  const nowMs = new Date(now).getTime();
  const all = [];
  for (const k of QUADRANT_KEYS) {
    for (const ins of quadrants?.[k] || []) all.push(ins);
  }
  return all.filter((ins) => {
    const d = latestDecision(decisions, ins.insight_id);
    if (!d) return true;
    if (d.action === "observe" && d.review_at) {
      return new Date(d.review_at).getTime() <= nowMs;
    }
    return false;
  });
}

function isFailedCoverage(v) {
  return v && typeof v === "object" && (v.status === "failed" || v.partial === true || Boolean(v.error));
}

export function summarizeCoverage(sourceCoverage) {
  const entries = Object.entries(sourceCoverage || {});
  const failed = entries.filter(([, v]) => isFailedCoverage(v));
  return {
    total: entries.length,
    failedCount: failed.length,
    failedSources: failed.map(([k]) => k),
    ok: failed.length === 0,
  };
}

export function hasPartialSource(sourceCoverage) {
  return summarizeCoverage(sourceCoverage).failedCount > 0;
}

export function isStale(warnings) {
  return (warnings || []).some((w) => w?.type === "stale_snapshot");
}

/** Map a staleness/coverage warning to its i18n key. */
export function stalenessKey(warning) {
  if (!warning) return null;
  if (warning.type === "no_snapshot") return "state_empty";
  if (warning.type === "stale_snapshot") return "warn_stale";
  if (warning.type === "partial_source") return "warn_partial_source";
  return null;
}
