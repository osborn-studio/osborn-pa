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

// ── Command center (四象限指挥台) — requirement §12.3/§12.4/§12.6 ──────────

// The five anchored sections of the single-page IA, in reading order
// (requirement §12.4). Drives the sticky section nav and the section ids.
export const SECTION_IDS = ["overview", "quadrants", "decisions", "corpus", "history"];

// Cards below this confidence fold behind "展开 N 条低置信/弱信号" so the
// board never floods (requirement §12.6). Insights only carry a confidence
// scalar, so weak-signal folding uses it directly.
export const FOLD_CONFIDENCE_THRESHOLD = 0.5;

// Corpus document types, in the order the panel groups them (mirrors the
// server CORPUS_DOC_TYPES enum in api/lib/strategic-radar/schema.js).
export const CORPUS_DOC_TYPES = ["baseline", "overview", "correction", "strategy-doc"];

/**
 * Per-quadrant header stats (requirement §12.3): total, 新增 (first_seen_at
 * within the current snapshot period), 待决策 (undecided, or observed past
 * its review date — mirrors pendingInsights), and 本周迁入/迁出 (from
 * history.migrations for this quadrant, else 0).
 */
export function quadrantStats(insights, decisions, opts = {}) {
  const { periodStart = null, migrations = [], quadrant = null, now = new Date() } = opts;
  const list = (insights || []).filter(Boolean);
  const nowMs = new Date(now).getTime();
  const startMs = periodStart ? new Date(periodStart).getTime() : null;

  let isNew = 0;
  let pending = 0;
  for (const ins of list) {
    if (startMs != null && ins.first_seen_at && new Date(ins.first_seen_at).getTime() >= startMs) {
      isNew += 1;
    }
    const d = latestDecision(decisions, ins.insight_id);
    if (!d) {
      pending += 1;
    } else if (d.action === "observe" && d.review_at && new Date(d.review_at).getTime() <= nowMs) {
      pending += 1;
    }
  }

  let migratedIn = 0;
  let migratedOut = 0;
  if (quadrant) {
    for (const m of migrations || []) {
      if (m && m.to === quadrant) migratedIn += 1;
      if (m && m.from === quadrant) migratedOut += 1;
    }
  }

  return { total: list.length, new: isNew, pending, migratedIn, migratedOut };
}

/**
 * Split a quadrant's insights into high-value (visible) and weak (folded)
 * lists at FOLD_CONFIDENCE_THRESHOLD, each sorted by confidence descending
 * (requirement §12.3: default show high-value cards; fold the rest).
 */
export function foldInsights(list, threshold = FOLD_CONFIDENCE_THRESHOLD) {
  const arr = (list || [])
    .filter(Boolean)
    .slice()
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));
  const visible = arr.filter((i) => (i.confidence ?? 0) >= threshold);
  const folded = arr.filter((i) => (i.confidence ?? 0) < threshold);
  return { visible, folded };
}

/** Bucket corpus manifests by doc_type in CORPUS_DOC_TYPES order (§12.4). */
export function groupCorpusByType(documents) {
  const groups = CORPUS_DOC_TYPES.reduce((acc, k) => ({ ...acc, [k]: [] }), {});
  for (const d of documents || []) {
    if (d && groups[d.doc_type]) groups[d.doc_type].push(d);
  }
  return groups;
}

/** Up to three strategic motifs from the corpus overview (§12.2). */
export function overviewMotifs(overview) {
  const motifs = overview?.metadata?.motifs;
  return Array.isArray(motifs) ? motifs.slice(0, 3) : [];
}

/** Normalized 90-day allocation entries [{share, item}] from the overview. */
export function overviewAllocation(overview) {
  const alloc = overview?.metadata?.allocation;
  if (!Array.isArray(alloc)) return [];
  return alloc
    .filter((a) => a && (a.item != null || a.share != null))
    .map((a) => ({ share: Number(a.share) || 0, item: String(a.item ?? "") }));
}
