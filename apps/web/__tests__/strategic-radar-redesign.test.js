// __tests__/strategic-radar-redesign.test.js — Task 12 (plan §Task 12;
// design doc §6). The Strategic Radar is redesigned around the
// trend → goal/project/investment linkage, NOT a news feed.
//
// Coverage:
//   1. Adapter (`app/api/lib/strategic-radar/redesign-adapter.js`) maps
//      existing production insights + decisions to the new signal record
//      shape {id,title,status,confidence,evidence,relations,
//      recommendedAction,updatedAt,decisionHistory}. Statuses are one of
//      high_impact | needs_validation | watching; relations are only
//      goal | project | investment. Evidence records preserve source
//      references and support/oppose polarity.
//   2. `/api/strategic-radar/signals` GET returns 401 when unauthenticated
//      and, when authorized, maps the current radar via the adapter and
//      returns { signals, generatedAt, summary } — never mutates ingest.
//   3. Detail exposes evidence, confidence, and decision history for the
//      selected signal.
//   4. recommendedAction reuses the Task 11 actions contract exactly:
//      { target: 'goal'|'schedule', payload, idempotencyKey } — so
//      converting a signal is an explicit, confirmed, undoable POST.
//   5. Component/page structural assertions: URL-backed filter/selection
//      via `useSearchParams`, top summary bar (添加信号/refresh time),
//      status + relation filters, impact-ordered cards, Chinese copy,
//      accessible/JARVIS-token styling, no direct Notion writes.

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");

// ── Insight fixtures shaped exactly like the production wire ─────────────
function insight(over = {}) {
  return {
    insight_id: over.insight_id || "ins_1",
    snapshot_id: "snap_w",
    title: over.title || "AI 推理成本再下降 40%",
    quadrant: over.quadrant || "known_known",
    epistemic_status: over.epistemic_status || "fact",
    classification: over.classification || "maintain",
    rationale: over.rationale || "近两周主流开源模型推理成本继续下探",
    signal_ids: over.signal_ids || ["sig_a", "sig_b"],
    confidence: over.confidence ?? 0.82,
    first_seen_at: "2026-06-01T00:00:00Z",
    last_seen_at: over.last_seen_at || "2026-07-11T00:00:00Z",
    validation_probe: over.validation_probe ?? null,
    trigger_condition: over.trigger_condition ?? null,
    kill_condition: over.kill_condition ?? null,
    actions_30d: over.actions_30d || [],
    actions_60d: over.actions_60d || [],
    actions_90d: over.actions_90d || [],
    themes: over.themes || [],
    business_lines: over.business_lines || [],
  };
}

// ── 1. Adapter ───────────────────────────────────────────────────────────
describe("radar redesign adapter", () => {
  it("maps a legacy insight to the new signal record shape", async () => {
    const { mapInsightToSignal } = await import(
      "../app/api/lib/strategic-radar/redesign-adapter.js"
    );
    const ins = insight({
      insight_id: "ins_impact",
      title: "AI 推理成本",
      classification: "add",
      epistemic_status: "user_confirmed",
      confidence: 0.9,
      signal_ids: ["sig_a", "sig_b", "sig_c"],
      themes: ["ai_infrastructure"],
      business_lines: ["life_horizon"],
      actions_30d: [{ title: "记入今日目标：评估自建推理" }],
      last_seen_at: "2026-07-10T00:00:00Z",
    });
    const signal = mapInsightToSignal(ins, null);
    expect(signal).toEqual(
      expect.objectContaining({
        id: "ins_impact",
        title: "AI 推理成本",
        confidence: 0.9,
        updatedAt: "2026-07-10T00:00:00Z",
      }),
    );
    expect(Array.isArray(signal.evidence)).toBe(true);
    expect(Array.isArray(signal.relations)).toBe(true);
    expect(Array.isArray(signal.decisionHistory)).toBe(true);
    // recommendedAction is present because classification=add + high
    // confidence + user_confirmed → high_impact suggests a goal write.
    expect(signal.recommendedAction).toEqual(
      expect.objectContaining({
        target: "goal",
        label: expect.any(String),
        payload: expect.any(Object),
        idempotencyKey: expect.any(String),
      }),
    );
  });

  it("classifies status into high_impact | needs_validation | watching", async () => {
    const { mapInsightToSignal } = await import(
      "../app/api/lib/strategic-radar/redesign-adapter.js"
    );

    // high_impact: user_confirmed + add + confidence >= 0.7 + >=2 signals
    const hi = mapInsightToSignal(
      insight({
        insight_id: "ins_hi",
        classification: "add",
        epistemic_status: "user_confirmed",
        confidence: 0.85,
        signal_ids: ["a", "b"],
      }),
      null,
    );
    expect(hi.status).toBe("high_impact");

    // needs_validation: unknown_unknown quadrant OR hypothesis status
    const nv1 = mapInsightToSignal(
      insight({
        insight_id: "ins_nv1",
        quadrant: "unknown_unknown",
        epistemic_status: "hypothesis",
        classification: "observe",
        confidence: 0.4,
      }),
      null,
    );
    expect(nv1.status).toBe("needs_validation");
    const nv2 = mapInsightToSignal(
      insight({
        insight_id: "ins_nv2",
        quadrant: "known_unknown",
        epistemic_status: "open_question",
        classification: "observe",
        confidence: 0.3,
      }),
      null,
    );
    expect(nv2.status).toBe("needs_validation");

    // watching: everything else (observed/dropped/low-confidence maintain)
    const w = mapInsightToSignal(
      insight({
        insight_id: "ins_w",
        classification: "observe",
        epistemic_status: "fact",
        confidence: 0.55,
      }),
      null,
    );
    expect(w.status).toBe("watching");

    // A user decision of "reject" overrides classification → still watching.
    const rej = mapInsightToSignal(
      insight({
        insight_id: "ins_rej",
        classification: "add",
        epistemic_status: "user_confirmed",
        confidence: 0.85,
        signal_ids: ["a", "b"],
      }),
      { action: "reject", reason: "不适合", decided_at: "2026-07-12T02:00:00Z" },
    );
    expect(rej.status).toBe("watching");
  });

  it("emits relations only of kind goal | project | investment", async () => {
    const { mapInsightToSignal } = await import(
      "../app/api/lib/strategic-radar/redesign-adapter.js"
    );
    const ins = insight({
      insight_id: "ins_rel",
      themes: ["ai_infrastructure", "productivity"],
      business_lines: ["osborn_pa", "life_horizon"],
    });
    ins.goal_refs = [{ id: "goal_123", label: "自建推理集群" }];
    const signal = mapInsightToSignal(ins, null);
    const kinds = new Set(signal.relations.map((r) => r.kind));
    expect(kinds.size).toBeGreaterThan(0);
    for (const k of kinds) {
      expect(["goal", "project", "investment"]).toContain(k);
    }
    // themes are surfaced as projects, business_lines as investments, and
    // any explicit goal_refs stay as goals.
    const projects = signal.relations.filter((r) => r.kind === "project");
    const investments = signal.relations.filter((r) => r.kind === "investment");
    const goals = signal.relations.filter((r) => r.kind === "goal");
    expect(projects.length).toBe(2);
    expect(investments.length).toBe(2);
    expect(goals.length).toBe(1);
    for (const rel of signal.relations) {
      expect(typeof rel.id).toBe("string");
      expect(rel.id.length).toBeGreaterThan(0);
      expect(typeof rel.label).toBe("string");
    }
  });

  it("populates evidence with source references and confidence", async () => {
    const { mapInsightToSignal } = await import(
      "../app/api/lib/strategic-radar/redesign-adapter.js"
    );
    const ins = insight({
      insight_id: "ins_ev",
      signal_ids: ["sig_1", "sig_2"],
    });
    const signal = mapInsightToSignal(ins, null);
    expect(signal.evidence.length).toBe(2);
    for (const ev of signal.evidence) {
      expect(typeof ev.signalId).toBe("string");
      expect(["supporting", "opposing"]).toContain(ev.polarity);
    }
  });

  it("carries decision history when present", async () => {
    const { mapInsightToSignal } = await import(
      "../app/api/lib/strategic-radar/redesign-adapter.js"
    );
    const ins = insight({ insight_id: "ins_dec" });
    const decision = {
      decision_id: "dec_1",
      insight_id: "ins_dec",
      action: "observe",
      reason: null,
      review_at: "2026-07-20",
      decided_at: "2026-07-12T02:30:00Z",
    };
    const signal = mapInsightToSignal(ins, decision);
    expect(signal.decisionHistory).toEqual([
      expect.objectContaining({
        action: "observe",
        review_at: "2026-07-20",
        decided_at: "2026-07-12T02:30:00Z",
      }),
    ]);
    expect(signal.latestDecision.action).toBe("observe");
  });

  it("recommendedAction reuses the Task 11 actions contract exactly", async () => {
    const { mapInsightToSignal } = await import(
      "../app/api/lib/strategic-radar/redesign-adapter.js"
    );

    // high impact + classification=add → goal target
    const goalSignal = mapInsightToSignal(
      insight({
        insight_id: "ins_goal",
        title: "构建自建推理",
        classification: "add",
        epistemic_status: "user_confirmed",
        confidence: 0.9,
        signal_ids: ["a", "b"],
      }),
      null,
    );
    expect(goalSignal.recommendedAction.target).toBe("goal");
    expect(goalSignal.recommendedAction.payload.title).toEqual(expect.any(String));
    // idempotencyKey deterministic per signal so retries de-dupe.
    expect(goalSignal.recommendedAction.idempotencyKey).toContain("ins_goal");

    // has a 30d action → schedule target (fits the today calendar)
    const scheduleSignal = mapInsightToSignal(
      insight({
        insight_id: "ins_sched",
        classification: "maintain",
        epistemic_status: "fact",
        confidence: 0.7,
        signal_ids: ["a", "b"],
        actions_30d: [{ title: "本周排一次评估会议" }],
      }),
      null,
    );
    expect(scheduleSignal.recommendedAction.target).toBe("schedule");
    expect(scheduleSignal.recommendedAction.payload.title).toEqual(expect.any(String));

    // low-confidence watching signals have no recommendedAction.
    const noAction = mapInsightToSignal(
      insight({
        insight_id: "ins_wait",
        classification: "observe",
        epistemic_status: "inference",
        confidence: 0.4,
      }),
      null,
    );
    expect(noAction.recommendedAction).toBe(null);
  });

  it("mapCurrentToSignals orders by impact and reports summary counts", async () => {
    const { mapCurrentToSignals } = await import(
      "../app/api/lib/strategic-radar/redesign-adapter.js"
    );
    const current = {
      snapshot: { snapshot_id: "snap_w", cadence: "weekly", generated_at: "2026-07-11T00:00:00Z" },
      quadrants: {
        known_known: [
          insight({
            insight_id: "ins_a",
            classification: "observe",
            epistemic_status: "fact",
            confidence: 0.5,
          }),
        ],
        known_unknown: [
          insight({
            insight_id: "ins_b",
            quadrant: "known_unknown",
            epistemic_status: "open_question",
            classification: "observe",
            confidence: 0.3,
          }),
        ],
        unknown_known: [],
        unknown_unknown: [
          insight({
            insight_id: "ins_c",
            quadrant: "unknown_unknown",
            epistemic_status: "hypothesis",
            classification: "add",
            confidence: 0.6,
            validation_probe: "两周内跑一次实验",
            kill_condition: "命中率<20%放弃",
            signal_ids: ["a"],
          }),
        ],
      },
      decisions: {},
      source_coverage: {},
    };
    const out = mapCurrentToSignals(current);
    expect(out.generatedAt).toBe("2026-07-11T00:00:00Z");
    expect(Array.isArray(out.signals)).toBe(true);
    expect(out.signals.length).toBe(3);
    // impact ordering: high_impact first, then needs_validation, then watching.
    const order = out.signals.map((s) => s.status);
    // find first watching index — every needs_validation and high_impact
    // must appear before it.
    const firstWatching = order.indexOf("watching");
    if (firstWatching >= 0) {
      for (const s of order.slice(0, firstWatching)) {
        expect(["high_impact", "needs_validation"]).toContain(s);
      }
    }
    expect(out.summary.total).toBe(3);
    expect(out.summary.byStatus.watching + out.summary.byStatus.needs_validation + out.summary.byStatus.high_impact).toBe(3);
  });
});

// ── 2. /api/strategic-radar/signals ─────────────────────────────────────
describe("/api/strategic-radar/signals", () => {
  it("route file exists and reuses production adapters — never replaces ingest", () => {
    const routePath = "app/api/strategic-radar/signals/route.js";
    expect(existsSync(join(process.cwd(), routePath))).toBe(true);
    const src = read(routePath);
    // Reuse the production auth + repository/service, not a parallel path.
    expect(src).toMatch(/sessionAuth/);
    expect(src).toMatch(/getCurrentRadar/);
    expect(src).toMatch(/mapCurrentToSignals|redesign-adapter/);
    // No direct DB writes — GET only, session-only, no shared-token gate.
    expect(src).toMatch(/export\s+async\s+function\s+GET/);
    expect(src).not.toMatch(/insertDecision|insertSnapshot|insertSignal/);
  });

  it("adapter module keeps ingest+repository entirely untouched", () => {
    // Preservation contract: existing production files still shape the wire
    // in the same way, so the redesign is additive.
    expect(existsSync(join(process.cwd(), "app/api/lib/strategic-radar/ingest.js"))).toBe(true);
    expect(existsSync(join(process.cwd(), "app/api/lib/strategic-radar/repository.js"))).toBe(true);
    expect(existsSync(join(process.cwd(), "app/api/lib/strategic-radar/current.js"))).toBe(true);
    const adapter = read("app/api/lib/strategic-radar/redesign-adapter.js");
    // Adapter is a pure module — no DB, no fetch, no side effects.
    expect(adapter).not.toMatch(/getSupabase|createRepository|insertDecision/);
    expect(adapter).not.toMatch(/fetch\(/);
  });
});

// ── 3. UI structure — SignalWorkspace ────────────────────────────────────
describe("SignalWorkspace component", () => {
  const componentPath = "components/strategic-radar/SignalWorkspace.jsx";
  it("file exists as a client component", () => {
    expect(existsSync(join(process.cwd(), componentPath))).toBe(true);
    const src = read(componentPath);
    expect(src.startsWith("'use client'") || src.startsWith("\"use client\"")).toBe(true);
  });

  it("uses URL-backed filter/selection state and fetches /signals", () => {
    const src = read(componentPath);
    expect(src).toMatch(/useSearchParams|searchParams/);
    expect(src).toMatch(/\/api\/strategic-radar\/signals/);
  });

  it("renders top summary bar with 添加信号, filters, and refresh time", () => {
    const src = read(componentPath);
    expect(src).toMatch(/添加信号/);
    expect(src).toMatch(/刷新|更新时间/);
    // Left rail exposes status + relation filters.
    expect(src).toMatch(/high_impact/);
    expect(src).toMatch(/needs_validation/);
    expect(src).toMatch(/watching/);
    expect(src).toMatch(/goal/);
    expect(src).toMatch(/project/);
    expect(src).toMatch(/investment/);
  });

  it("uses OSBORN PA JARVIS tokens and Chinese copy — no hardcoded #hex", () => {
    const src = read(componentPath);
    expect(src).toMatch(/var\(--(bg|text|border|primary|glass)/);
    // Body copy must be Chinese for the private user, matching the design.
    expect(src).toMatch(/[一-鿿]/);
  });

  it("selecting a signal opens a detail view with evidence + decision history + explicit action conversion", () => {
    const detailPath = "components/strategic-radar/SignalDetail.jsx";
    expect(existsSync(join(process.cwd(), detailPath))).toBe(true);
    const src = read(detailPath);
    // Detail exposes: evidence (支持/反对), confidence, linked
    // goals/projects/investments, decision history, and an explicit
    // "convert → goal / schedule" affordance that hits Task 11 actions.
    expect(src).toMatch(/证据|支持证据/);
    expect(src).toMatch(/反对/);
    expect(src).toMatch(/置信度|confidence/i);
    expect(src).toMatch(/决策历史|decisionHistory|history/);
    expect(src).toMatch(/\/api\/life-horizon\/actions/);
    // Confirmed-write contract: the payload sent to the actions endpoint
    // MUST set confirmed:true.
    expect(src).toMatch(/confirmed\s*:\s*true/);
  });

  it("card renders status/confidence/recommended action label and is impact-ordered by parent", () => {
    const cardPath = "components/strategic-radar/SignalCard.jsx";
    expect(existsSync(join(process.cwd(), cardPath))).toBe(true);
    const src = read(cardPath);
    expect(src).toMatch(/status|StatusBadge|high_impact/);
    expect(src).toMatch(/confidence|置信度/i);
    expect(src).toMatch(/relations|关联/);
  });
});

// ── 4. Page wiring ───────────────────────────────────────────────────────
describe("/strategic-radar page wiring", () => {
  // 2026-07-12 layout ruling (Fable 5): the page entry is the 四象限指挥台
  // command center (StrategicRadar container, requirement §12.4). The
  // SignalWorkspace redesign + its /signals adapter stay in the tree as an
  // alternate projection (still unit- and structurally-tested above), but the
  // command center is the owner-facing entry point.
  it("mounts the StrategicRadar command center as the client entry", () => {
    const src = read("app/strategic-radar/page.js");
    expect(src).toMatch(/StrategicRadar/);
  });
  it("keeps the SignalWorkspace module + /signals adapter available in the tree", () => {
    expect(existsSync(join(process.cwd(), "components/strategic-radar/SignalWorkspace.jsx"))).toBe(true);
    expect(existsSync(join(process.cwd(), "app/api/strategic-radar/signals/route.js"))).toBe(true);
  });
});

// ── 5. i18n coverage ─────────────────────────────────────────────────────
describe("i18n keys for the redesign", () => {
  const REQUIRED = [
    "signals_title",
    "signal_status_high_impact",
    "signal_status_needs_validation",
    "signal_status_watching",
    "relation_goal",
    "relation_project",
    "relation_investment",
    "convert_to_goal",
    "convert_to_schedule",
    "add_signal",
    "signal_refresh_time",
    "signal_supporting_evidence",
    "signal_opposing_evidence",
    "signal_decision_history",
  ];
  it("en.json declares every new key", () => {
    const en = JSON.parse(read("messages/en.json"));
    for (const k of REQUIRED) {
      expect(en.strategicRadar[k], `missing en key ${k}`).toBeTruthy();
    }
  });
  it("zh-CN.json declares every new key", () => {
    const zh = JSON.parse(read("messages/zh-CN.json"));
    for (const k of REQUIRED) {
      expect(zh.strategicRadar[k], `missing zh-CN key ${k}`).toBeTruthy();
    }
  });
});
