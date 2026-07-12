// app/api/lib/strategic-radar/redesign-adapter.js — Task 12 (plan §Task 12;
// design doc §6). Pure, side-effect-free mapping layer that projects the
// production Strategic Blindspot Radar snapshot (quadrants + insights +
// decisions) onto the redesigned signal record shape:
//
//   { id, title, status, confidence, evidence, relations,
//     recommendedAction, updatedAt, decisionHistory, latestDecision,
//     rationale, hypothesis }
//
// The production ingest / repository / current pipeline is untouched — the
// canonical storage semantics are preserved. This adapter only reshapes the
// wire response used by the new /api/strategic-radar/signals route and the
// new SignalWorkspace UI (Task 12).
//
// Contracts (see redesign test):
//   • status ∈ { high_impact, needs_validation, watching }
//   • relations.kind ∈ { goal, project, investment }
//   • recommendedAction, when present, is exactly the Task 11 actions
//     payload shape so DecisionCard / SignalDetail can reuse the
//     /api/life-horizon/actions endpoint with { confirmed:true }.

const HIGH_IMPACT_CLASSIFICATIONS = new Set(["add", "maintain"]);
const HIGH_CONFIDENT_STATUSES = new Set(["fact", "user_confirmed"]);
const NEEDS_VALIDATION_STATUSES = new Set(["hypothesis", "open_question"]);

const IMPACT_ORDER = { high_impact: 0, needs_validation: 1, watching: 2 };

function normalizeString(v, fallback = "") {
  return typeof v === "string" && v.trim() ? v.trim() : fallback;
}

function nowIso(insight) {
  return (
    normalizeString(insight.last_seen_at) ||
    normalizeString(insight.first_seen_at) ||
    new Date(0).toISOString()
  );
}

/** Classify signal status from insight + optional latest decision. */
export function deriveStatus(insight, decision) {
  if (!insight) return "watching";
  // A negative user decision moves the signal into "watching" — we still
  // show it, but it stops surfacing as high-impact.
  if (decision && (decision.action === "reject" || decision.action === "archive")) {
    return "watching";
  }
  if (decision && decision.action === "accept") return "high_impact";

  if (
    insight.quadrant === "unknown_unknown" ||
    NEEDS_VALIDATION_STATUSES.has(insight.epistemic_status)
  ) {
    return "needs_validation";
  }

  const confident =
    typeof insight.confidence === "number" && insight.confidence >= 0.7;
  const evidencePairs = Array.isArray(insight.signal_ids)
    ? insight.signal_ids.length >= 2
    : false;
  if (
    HIGH_IMPACT_CLASSIFICATIONS.has(insight.classification) &&
    HIGH_CONFIDENT_STATUSES.has(insight.epistemic_status) &&
    confident &&
    evidencePairs
  ) {
    return "high_impact";
  }

  return "watching";
}

function buildEvidence(insight) {
  const ids = Array.isArray(insight.signal_ids) ? insight.signal_ids : [];
  // Production ingest today only exposes signal ids and rationale; without a
  // dedicated support/oppose field we treat rationale-backed refs as
  // supporting. The polarity vocabulary is fixed so the UI can render two
  // columns even when opposing evidence is empty.
  return ids.map((signalId) => ({
    signalId,
    polarity: "supporting",
    excerpt: null,
  }));
}

function buildRelations(insight) {
  const relations = [];
  const themes = Array.isArray(insight.themes) ? insight.themes : [];
  const businessLines = Array.isArray(insight.business_lines)
    ? insight.business_lines
    : [];
  const goalRefs = Array.isArray(insight.goal_refs) ? insight.goal_refs : [];

  for (const theme of themes) {
    if (!theme) continue;
    relations.push({
      kind: "project",
      id: `theme:${theme}`,
      label: String(theme),
    });
  }
  for (const line of businessLines) {
    if (!line) continue;
    relations.push({
      kind: "investment",
      id: `line:${line}`,
      label: String(line),
    });
  }
  for (const ref of goalRefs) {
    if (!ref || !ref.id) continue;
    relations.push({
      kind: "goal",
      id: String(ref.id),
      label: String(ref.label || ref.id),
    });
  }
  return relations;
}

function buildDecisionHistory(decision) {
  if (!decision) return [];
  return [
    {
      action: decision.action,
      reason: decision.reason ?? null,
      review_at: decision.review_at ?? null,
      decided_at: decision.decided_at ?? null,
    },
  ];
}

/**
 * Build the Task 11 actions payload for a signal, or return null when the
 * signal does not yet earn an explicit next step.
 */
export function deriveRecommendedAction(insight, status) {
  if (!insight) return null;
  const has30d = Array.isArray(insight.actions_30d) && insight.actions_30d.length > 0;
  const idempotencyKey = `strategic_radar::${insight.insight_id}`;

  // Classification=add always maps to a goal — that is the semantic
  // contract regardless of whether an analyst also staged a 30d action.
  if (status === "high_impact" && insight.classification === "add") {
    return {
      target: "goal",
      label: "加入今日目标",
      idempotencyKey,
      payload: {
        title: normalizeString(insight.title, "战略雷达目标"),
        description: normalizeString(insight.rationale, ""),
        source: {
          kind: "strategic_radar",
          insight_id: insight.insight_id,
        },
      },
    };
  }

  // Otherwise, if a 30d action already exists, route to schedule so the
  // signal turns into a time-bound calendar commitment.
  if (has30d) {
    const first = insight.actions_30d[0] || {};
    return {
      target: "schedule",
      label: "排入今日日程",
      idempotencyKey,
      payload: {
        title: normalizeString(first.title, insight.title || "战略雷达行动"),
        category: "strategic_radar",
        source: {
          kind: "strategic_radar",
          insight_id: insight.insight_id,
        },
      },
    };
  }
  return null;
}

/**
 * Map a single (insight, decision) pair to the new signal record shape.
 *
 * @param {object} insight - production wire insight (see current.js)
 * @param {object|null} decision - latest decision for this insight or null
 * @returns {object} new signal record
 */
export function mapInsightToSignal(insight, decision) {
  const status = deriveStatus(insight, decision);
  const evidence = buildEvidence(insight);
  const relations = buildRelations(insight);
  const decisionHistory = buildDecisionHistory(decision);
  const recommendedAction = deriveRecommendedAction(insight, status);
  const isHypothesis =
    insight?.epistemic_status === "hypothesis" ||
    insight?.quadrant === "unknown_unknown";

  return {
    id: insight?.insight_id,
    title: insight?.title,
    status,
    confidence: typeof insight?.confidence === "number" ? insight.confidence : null,
    evidence,
    relations,
    recommendedAction,
    updatedAt: nowIso(insight || {}),
    decisionHistory,
    latestDecision: decision
      ? {
          action: decision.action,
          reason: decision.reason ?? null,
          review_at: decision.review_at ?? null,
          decided_at: decision.decided_at ?? null,
        }
      : null,
    rationale: normalizeString(insight?.rationale),
    hypothesis: isHypothesis
      ? {
          validation_probe: insight?.validation_probe ?? null,
          trigger_condition: insight?.trigger_condition ?? null,
          kill_condition: insight?.kill_condition ?? null,
        }
      : null,
  };
}

function summarize(signals) {
  const byStatus = { high_impact: 0, needs_validation: 0, watching: 0 };
  const byRelation = { goal: 0, project: 0, investment: 0 };
  for (const s of signals) {
    if (byStatus[s.status] != null) byStatus[s.status] += 1;
    for (const rel of s.relations || []) {
      if (byRelation[rel.kind] != null) byRelation[rel.kind] += 1;
    }
  }
  return { total: signals.length, byStatus, byRelation };
}

/**
 * Map a production `getCurrentRadar` response to the new signal wire.
 * Signals are impact-ordered so the UI never has to re-sort at render time.
 *
 * @param {object} current - output of getCurrentRadar
 * @returns {{ signals: object[], generatedAt: string|null, summary: object }}
 */
export function mapCurrentToSignals(current) {
  const decisionMap = (current && current.decisions) || {};
  const quadrants = (current && current.quadrants) || {};
  const flat = [];
  for (const key of Object.keys(quadrants)) {
    const arr = Array.isArray(quadrants[key]) ? quadrants[key] : [];
    for (const ins of arr) flat.push(ins);
  }
  const signals = flat.map((ins) => mapInsightToSignal(ins, decisionMap[ins.insight_id] || null));
  signals.sort((a, b) => {
    const ao = IMPACT_ORDER[a.status] ?? 99;
    const bo = IMPACT_ORDER[b.status] ?? 99;
    if (ao !== bo) return ao - bo;
    // Tiebreak: higher confidence first, then most-recent update.
    if ((b.confidence ?? 0) !== (a.confidence ?? 0)) {
      return (b.confidence ?? 0) - (a.confidence ?? 0);
    }
    return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
  });
  return {
    signals,
    generatedAt: current?.snapshot?.generated_at || null,
    summary: summarize(signals),
  };
}

export const REDESIGN_STATUSES = ["high_impact", "needs_validation", "watching"];
export const REDESIGN_RELATION_KINDS = ["goal", "project", "investment"];
