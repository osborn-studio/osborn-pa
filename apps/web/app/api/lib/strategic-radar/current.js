// app/api/lib/strategic-radar/current.js — read + decision services for the
// strategic radar (design doc §7). Pure orchestration over an injected repo
// (createRepository), so it is unit-testable with an in-memory Supabase.
//
//   getCurrentRadar   — latest snapshot, insights grouped by quadrant, the
//                       latest decision per insight, source coverage and
//                       staleness warnings.
//   getRadarHistory   — immutable snapshot summaries + quadrant migrations.
//   recordRadarDecision — append-only decision row (latest wins for display).

import { randomUUID } from "node:crypto";
import { validateDecision } from "./schema.js";
import { computeLatestOverview } from "./corpus.js";

export const QUADRANT_KEYS = ["known_known", "known_unknown", "unknown_known", "unknown_unknown"];

// Cadence → maximum age (days) before a snapshot is considered stale.
const STALENESS_WINDOW_DAYS = { daily: 2, weekly: 8, monthly: 32 };

function insightToWire(row) {
  return {
    insight_id: row.insight_id,
    snapshot_id: row.snapshot_id,
    title: row.title,
    quadrant: row.quadrant,
    epistemic_status: row.epistemic_status,
    classification: row.classification,
    rationale: row.rationale,
    signal_ids: row.signal_ids || [],
    confidence: row.confidence,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    validation_probe: row.validation_probe ?? null,
    trigger_condition: row.trigger_condition ?? null,
    kill_condition: row.kill_condition ?? null,
    actions_30d: row.actions_30d || [],
    actions_60d: row.actions_60d || [],
    actions_90d: row.actions_90d || [],
  };
}

function snapshotSummary(row) {
  const payload = row.payload || {};
  return {
    snapshot_id: row.snapshot_id,
    cadence: row.cadence,
    period_start: row.period_start,
    period_end: row.period_end,
    generated_at: row.generated_at,
    source_coverage: row.source_coverage || payload.source_coverage || {},
    insight_count: Array.isArray(payload.insights) ? payload.insights.length : undefined,
  };
}

function emptyQuadrants() {
  return QUADRANT_KEYS.reduce((acc, q) => ({ ...acc, [q]: [] }), {});
}

function groupByQuadrant(insights) {
  const grouped = emptyQuadrants();
  for (const ins of insights) {
    if (grouped[ins.quadrant]) grouped[ins.quadrant].push(insightToWire(ins));
  }
  return grouped;
}

// Decisions arrive newest-first; keep the first seen per insight (latest wins).
function latestDecisionPerInsight(decisions) {
  const byInsight = {};
  for (const d of decisions) {
    if (!byInsight[d.insight_id]) {
      byInsight[d.insight_id] = {
        decision_id: d.decision_id,
        insight_id: d.insight_id,
        action: d.action,
        reason: d.reason ?? null,
        review_at: d.review_at ?? null,
        decided_at: d.decided_at,
      };
    }
  }
  return byInsight;
}

function computeStaleness(snapshotRow, sourceCoverage, now) {
  const warnings = [];
  const window = STALENESS_WINDOW_DAYS[snapshotRow.cadence] ?? STALENESS_WINDOW_DAYS.weekly;
  const ageDays = (now.getTime() - new Date(snapshotRow.generated_at).getTime()) / 86400000;
  if (ageDays > window) {
    warnings.push({ type: "stale_snapshot", cadence: snapshotRow.cadence, age_days: Math.round(ageDays) });
  }
  for (const [source, info] of Object.entries(sourceCoverage || {})) {
    if (info && typeof info === "object" && (info.status === "failed" || info.partial === true || info.error)) {
      warnings.push({ type: "partial_source", source });
    }
  }
  return warnings;
}

// The corpus overview is an ADDITIVE enrichment (requirement §11/§14). It must
// never break the core radar read: if the corpus subsystem errors (e.g. the
// table is absent in a legacy fixture), fall back to a null overview.
async function safeOverview(ctx, repo) {
  try {
    return await computeLatestOverview(ctx, repo);
  } catch {
    return null;
  }
}

export async function getCurrentRadar(ctx, repo, deps = {}) {
  const { userId, workspaceId = "personal" } = ctx;
  const now = deps.now ? new Date(deps.now) : new Date();

  const overview = await safeOverview({ userId, workspaceId }, repo);

  const snapshotRow = await repo.latestSnapshot(userId, workspaceId);
  if (!snapshotRow) {
    return {
      snapshot: null,
      quadrants: emptyQuadrants(),
      decisions: {},
      source_coverage: {},
      staleness_warnings: [{ type: "no_snapshot" }],
      overview,
    };
  }

  const insights = await repo.listInsightsForSnapshot(userId, workspaceId, snapshotRow.snapshot_id);
  const allDecisions = await repo.listDecisions(userId, workspaceId);
  const sourceCoverage = snapshotRow.source_coverage || snapshotRow.payload?.source_coverage || {};

  return {
    snapshot: snapshotSummary(snapshotRow),
    quadrants: groupByQuadrant(insights),
    decisions: latestDecisionPerInsight(allDecisions),
    source_coverage: sourceCoverage,
    staleness_warnings: computeStaleness(snapshotRow, sourceCoverage, now),
    overview,
  };
}

function clampLimit(raw, fallback = 12) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, 100);
}

export async function getRadarHistory(ctx, repo, opts = {}) {
  const { userId, workspaceId = "personal" } = ctx;
  const limit = clampLimit(opts.limit, 12);
  const snaps = await repo.listSnapshots(userId, workspaceId, limit);
  const migrations = [];
  for (const s of snaps) {
    const ms = s.payload?.migrations || [];
    for (const m of ms) migrations.push({ snapshot_id: s.snapshot_id, ...m });
  }
  return { snapshots: snaps.map(snapshotSummary), migrations };
}

export async function recordRadarDecision(input, ctx, repo, deps = {}) {
  const { userId, workspaceId = "personal" } = ctx;
  const v = validateDecision(input);
  if (!v.ok) {
    const err = new Error(v.errors.join("; "));
    err.statusCode = 400;
    err.details = v.errors;
    throw err;
  }
  const genId = deps.genId || (() => `dec_${randomUUID()}`);
  const row = {
    user_id: userId,
    workspace_id: workspaceId,
    decision_id: input.decision_id || genId(),
    insight_id: input.insight_id,
    action: input.action,
    reason: input.reason ?? null,
    review_at: input.review_at ?? null,
  };
  const saved = await repo.insertDecision(row);
  return {
    decision_id: saved.decision_id,
    insight_id: saved.insight_id,
    action: saved.action,
    reason: saved.reason ?? null,
    review_at: saved.review_at ?? null,
    decided_at: saved.decided_at ?? null,
  };
}
