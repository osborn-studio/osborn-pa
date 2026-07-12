// __tests__/strategic-radar-page.test.js
// Task 9 — the private /strategic-radar dashboard (design doc §5; gap report
// P5 no CSS modules, P7 i18n via next-intl). Matches the repo idiom: pure
// helper unit tests (components/strategic-radar/logic.js) plus structural
// assertions over the page/component sources and the i18n namespaces.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  QUADRANT_KEYS,
  QUADRANT_ORDER_DESKTOP,
  QUADRANT_ORDER_MOBILE,
  deriveViewState,
  canSubmitDecision,
  filterInsights,
  groupByQuadrant,
  isHypothesis,
  evidenceCount,
  latestDecision,
  decisionState,
  pendingInsights,
  summarizeCoverage,
  hasPartialSource,
  isStale,
  stalenessKey,
} from "../components/strategic-radar/logic.js";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");
const enMsgs = () => JSON.parse(read("messages/en.json"));
const zhMsgs = () => JSON.parse(read("messages/zh-CN.json"));

const ins = (over = {}) => ({
  insight_id: over.insight_id || "ins_1",
  snapshot_id: "snap_w",
  title: over.title || "标题",
  quadrant: over.quadrant || "known_known",
  epistemic_status: over.epistemic_status || "fact",
  classification: over.classification || "maintain",
  rationale: over.rationale || "理由",
  signal_ids: over.signal_ids || ["sig_a"],
  confidence: over.confidence ?? 0.8,
  first_seen_at: "2026-06-01T00:00:00Z",
  last_seen_at: "2026-07-12T00:00:00Z",
  validation_probe: over.validation_probe ?? null,
  trigger_condition: over.trigger_condition ?? null,
  kill_condition: over.kill_condition ?? null,
  actions_30d: [],
  actions_60d: [],
  actions_90d: [],
  themes: over.themes || [],
  business_lines: over.business_lines || [],
});

// ── Pure helpers ─────────────────────────────────────────────────────────
describe("quadrant orders", () => {
  it("desktop keeps canonical order, mobile prioritizes decisions/exploration", () => {
    expect(QUADRANT_KEYS).toEqual(["known_known", "known_unknown", "unknown_known", "unknown_unknown"]);
    expect(QUADRANT_ORDER_DESKTOP).toEqual(QUADRANT_KEYS);
    // design doc §5: KU → UU → UK → KK
    expect(QUADRANT_ORDER_MOBILE).toEqual(["known_unknown", "unknown_unknown", "unknown_known", "known_known"]);
    expect([...QUADRANT_ORDER_MOBILE].sort()).toEqual([...QUADRANT_KEYS].sort());
  });
});

describe("deriveViewState", () => {
  it("loading beats everything", () => {
    expect(deriveViewState({ loading: true, error: null, current: null })).toBe("loading");
  });
  it("error when a fetch error is present", () => {
    expect(deriveViewState({ loading: false, error: { status: 500 }, current: null })).toBe("error");
  });
  it("empty when there is no snapshot yet", () => {
    expect(deriveViewState({ loading: false, error: null, current: { snapshot: null } })).toBe("empty");
    expect(deriveViewState({ loading: false, error: null, current: null })).toBe("empty");
  });
  it("ready when a snapshot exists", () => {
    expect(deriveViewState({ loading: false, error: null, current: { snapshot: { snapshot_id: "s" } } })).toBe("ready");
  });
});

describe("canSubmitDecision — reject/observe validation (design doc §5)", () => {
  it("reject requires a non-empty reason", () => {
    expect(canSubmitDecision("reject", { reason: "" })).toBe(false);
    expect(canSubmitDecision("reject", { reason: "   " })).toBe(false);
    expect(canSubmitDecision("reject", {})).toBe(false);
    expect(canSubmitDecision("reject", { reason: "无采购价值" })).toBe(true);
  });
  it("observe requires a review_at date", () => {
    expect(canSubmitDecision("observe", { review_at: "" })).toBe(false);
    expect(canSubmitDecision("observe", {})).toBe(false);
    expect(canSubmitDecision("observe", { review_at: "2026-08-12" })).toBe(true);
  });
  it("accept and archive need no extra field", () => {
    expect(canSubmitDecision("accept", {})).toBe(true);
    expect(canSubmitDecision("archive", {})).toBe(true);
  });
  it("unknown action is not submittable", () => {
    expect(canSubmitDecision("nope", { reason: "x" })).toBe(false);
  });
});

describe("filterInsights", () => {
  const list = [
    ins({ insight_id: "a", classification: "add", epistemic_status: "hypothesis", title: "Agent 控制层", themes: ["banyuan"] }),
    ins({ insight_id: "b", classification: "maintain", epistemic_status: "fact", title: "现金流", themes: ["ops"] }),
  ];
  it("all-pass with no filters", () => {
    expect(filterInsights(list, {}).map((x) => x.insight_id)).toEqual(["a", "b"]);
  });
  it("filters by classification and epistemic_status", () => {
    expect(filterInsights(list, { classification: "add" }).map((x) => x.insight_id)).toEqual(["a"]);
    expect(filterInsights(list, { epistemic_status: "fact" }).map((x) => x.insight_id)).toEqual(["b"]);
  });
  it("filters by theme and free-text query", () => {
    expect(filterInsights(list, { theme: "banyuan" }).map((x) => x.insight_id)).toEqual(["a"]);
    expect(filterInsights(list, { query: "现金" }).map((x) => x.insight_id)).toEqual(["b"]);
  });
  it("tolerates junk", () => {
    expect(filterInsights([null, undefined], {})).toEqual([]);
    expect(filterInsights(null, {})).toEqual([]);
  });
});

describe("groupByQuadrant", () => {
  it("buckets by quadrant, empty arrays for missing", () => {
    const g = groupByQuadrant([ins({ quadrant: "known_unknown" }), ins({ quadrant: "known_unknown", insight_id: "z" })]);
    expect(g.known_unknown).toHaveLength(2);
    expect(g.unknown_unknown).toEqual([]);
    expect(Object.keys(g)).toEqual(QUADRANT_KEYS);
  });
});

describe("insight helpers", () => {
  it("isHypothesis for hypothesis status or the unknown_unknown quadrant", () => {
    expect(isHypothesis(ins({ epistemic_status: "hypothesis" }))).toBe(true);
    expect(isHypothesis(ins({ quadrant: "unknown_unknown", epistemic_status: "hypothesis" }))).toBe(true);
    expect(isHypothesis(ins({ epistemic_status: "fact", quadrant: "known_known" }))).toBe(false);
  });
  it("evidenceCount counts signal_ids", () => {
    expect(evidenceCount(ins({ signal_ids: ["a", "b", "c"] }))).toBe(3);
    expect(evidenceCount({})).toBe(0);
  });
});

describe("decision resolution", () => {
  const decisions = {
    ins_1: { insight_id: "ins_1", action: "observe", review_at: "2026-08-12T00:00:00Z", decided_at: "2026-07-12T00:00:00Z" },
    ins_2: { insight_id: "ins_2", action: "accept", decided_at: "2026-07-12T00:00:00Z" },
  };
  it("latestDecision / decisionState read the map", () => {
    expect(latestDecision(decisions, "ins_1").action).toBe("observe");
    expect(decisionState(decisions, "ins_2")).toBe("accept");
    expect(decisionState(decisions, "missing")).toBeNull();
  });
  it("pendingInsights = undecided, or observe past its review date", () => {
    const quadrants = groupByQuadrant([
      ins({ insight_id: "ins_1", quadrant: "known_unknown" }), // observe, review in future → not pending
      ins({ insight_id: "ins_2", quadrant: "known_known" }), // accepted → not pending
      ins({ insight_id: "ins_3", quadrant: "unknown_unknown" }), // no decision → pending
    ]);
    const now = new Date("2026-07-20T00:00:00Z");
    expect(pendingInsights(quadrants, decisions, now).map((x) => x.insight_id)).toEqual(["ins_3"]);
    // once past the review_at, the observed one resurfaces
    const later = new Date("2026-09-01T00:00:00Z");
    expect(pendingInsights(quadrants, decisions, later).map((x) => x.insight_id).sort()).toEqual(["ins_1", "ins_3"]);
  });
});

describe("coverage + staleness", () => {
  it("summarizeCoverage flags failed/partial sources", () => {
    const cov = { codex_session: { count: 12 }, claude_session: { count: 0, status: "failed" } };
    const s = summarizeCoverage(cov);
    expect(s.total).toBe(2);
    expect(s.failedCount).toBe(1);
    expect(s.failedSources).toEqual(["claude_session"]);
    expect(s.ok).toBe(false);
    expect(hasPartialSource(cov)).toBe(true);
    expect(hasPartialSource({ codex_session: { count: 1 } })).toBe(false);
  });
  it("isStale + stalenessKey map warnings to i18n keys", () => {
    expect(isStale([{ type: "stale_snapshot" }])).toBe(true);
    expect(isStale([{ type: "partial_source" }])).toBe(false);
    expect(stalenessKey({ type: "no_snapshot" })).toBe("state_empty");
    expect(stalenessKey({ type: "stale_snapshot" })).toBe("warn_stale");
    expect(stalenessKey({ type: "partial_source" })).toBe("warn_partial_source");
  });
});

// ── Route + composition (structural) ─────────────────────────────────────
describe("Strategic Radar route + composition", () => {
  it("page metadata title names the feature and renders the workspace", () => {
    const src = read("app/strategic-radar/page.js");
    expect(src).toMatch(/战略盲区雷达|Strategic Radar/);
    // Task 12 (2026-07-12): the page now renders the redesigned
    // SignalWorkspace, which projects the production radar snapshot
    // through the redesign-adapter. The legacy StrategicRadar container
    // remains on disk but is no longer the entry point.
    expect(src).toMatch(/components\/strategic-radar\/(StrategicRadar|SignalWorkspace)/);
    // shares the review page shell tokens
    expect(src).toMatch(/var\(--bg-0\)/);
    expect(src).toMatch(/var\(--font-body\)/);
  });

  it("container fetches current + history and wires filters, run and states", () => {
    const src = read("components/strategic-radar/StrategicRadar.jsx");
    expect(src).toMatch(/'use client'/);
    expect(src).toMatch(/useTranslations\(['"]strategicRadar['"]\)/);
    expect(src).toMatch(/\/api\/strategic-radar\/current/);
    expect(src).toMatch(/\/api\/strategic-radar\/history/);
    expect(src).toMatch(/\/api\/strategic-radar\/run/);
    expect(src).toMatch(/deriveViewState/);
    // header bits: cadence | coverage | last run | run button
    expect(src).toMatch(/QuadrantBoard/);
    expect(src).toMatch(/DecisionQueue/);
    expect(src).toMatch(/RadarHistory/);
    // filter controls (design doc §5)
    expect(src).toMatch(/filter/i);
  });

  it("all five states are rendered (loading/empty/stale/partial-source/error)", () => {
    const src = read("components/strategic-radar/StrategicRadar.jsx");
    expect(src).toMatch(/state_loading/);
    expect(src).toMatch(/state_empty/);
    expect(src).toMatch(/warn_stale/);
    expect(src).toMatch(/warn_partial_source/);
    expect(src).toMatch(/error_signin|error_generic/);
    // 401 → sign-in prompt, 500 → error box
    expect(src).toMatch(/401/);
  });

  it("QuadrantBoard references all four quadrant labels and both orders", () => {
    const src = read("components/strategic-radar/QuadrantBoard.jsx");
    for (const q of QUADRANT_KEYS) expect(src).toMatch(new RegExp(`quadrant_${q}`));
    expect(src).toMatch(/QUADRANT_ORDER_DESKTOP/);
    expect(src).toMatch(/QUADRANT_ORDER_MOBILE/);
  });

  it("InsightCard exposes the four actions, hypothesis fields, and gated submit", () => {
    const src = read("components/strategic-radar/InsightCard.jsx");
    for (const a of ["accept", "observe", "reject", "archive"]) {
      expect(src).toMatch(new RegExp(`action_${a}`));
    }
    // observe date input + reject reason, submit gated by canSubmitDecision
    expect(src).toMatch(/canSubmitDecision/);
    expect(src).toMatch(/type="date"/);
    expect(src).toMatch(/review_at/);
    expect(src).toMatch(/reason/);
    // hypothesis-only fields
    expect(src).toMatch(/validation_probe/);
    expect(src).toMatch(/kill_condition/);
    expect(src).toMatch(/trigger_condition/);
    // epistemic badge + evidence count
    expect(src).toMatch(/epistemic_status|badge/);
    expect(src).toMatch(/evidenceCount/);
    // accept → create-goal affordance, but no auto-create (TODO stub)
    expect(src).toMatch(/TODO/);
    // semantic buttons + 44px touch targets
    expect(src).toMatch(/<button/);
    expect(src).toMatch(/44/);
    // POST decision
    expect(src).toMatch(/\/api\/strategic-radar\/decisions/);
  });

  it("DecisionQueue renders pending insights from the pure helper", () => {
    const src = read("components/strategic-radar/DecisionQueue.jsx");
    expect(src).toMatch(/pendingInsights|pending/);
  });

  it("RadarHistory covers migrations, recurring themes, GitHub inspiration, rejected items", () => {
    const src = read("components/strategic-radar/RadarHistory.jsx");
    expect(src).toMatch(/migrations/);
    expect(src).toMatch(/recurringThemes|recurring/);
    expect(src).toMatch(/githubInspiration|github/i);
    expect(src).toMatch(/rejected/);
  });

  it("no CSS module is used anywhere (gap report P5)", () => {
    for (const f of [
      "components/strategic-radar/StrategicRadar.jsx",
      "components/strategic-radar/QuadrantBoard.jsx",
      "components/strategic-radar/InsightCard.jsx",
      "components/strategic-radar/DecisionQueue.jsx",
      "components/strategic-radar/RadarHistory.jsx",
    ]) {
      expect(read(f)).not.toMatch(/\.module\.css/);
    }
  });

  it("client components never touch NEXT_PUBLIC_INBOX_TOKEN (session cookies only)", () => {
    // Security ruling 2026-07-11: NEXT_PUBLIC_* values ship in the public
    // client bundle, so an Authorization header built from them is publicly
    // forgeable. The radar UI must fetch same-origin with session cookies
    // and no Authorization header.
    for (const f of [
      "components/strategic-radar/StrategicRadar.jsx",
      "components/strategic-radar/QuadrantBoard.jsx",
      "components/strategic-radar/InsightCard.jsx",
      "components/strategic-radar/DecisionQueue.jsx",
      "components/strategic-radar/RadarHistory.jsx",
      "components/strategic-radar/logic.js",
    ]) {
      const src = read(f);
      expect(src).not.toMatch(/NEXT_PUBLIC_INBOX_TOKEN/);
      expect(src).not.toMatch(/Authorization/);
    }
  });
});

// ── i18n namespace ───────────────────────────────────────────────────────
describe("strategicRadar i18n namespace", () => {
  const REQUIRED = [
    "title",
    "runNow",
    "cadence",
    "lastRun",
    "sourceCoverage",
    "state_loading",
    "state_empty",
    "state_empty_hint",
    "warn_stale",
    "warn_partial_source",
    "error_signin",
    "error_generic",
    "quadrant_known_known",
    "quadrant_known_unknown",
    "quadrant_unknown_known",
    "quadrant_unknown_unknown",
    "action_accept",
    "action_observe",
    "action_reject",
    "action_archive",
    "reason_label",
    "review_at_label",
    "createGoal",
    "decisionQueueTitle",
    "migrationsTitle",
    "recurringThemesTitle",
    "githubInspirationTitle",
    "rejectedTitle",
  ];
  it("exists in both locales with all required keys", () => {
    for (const msgs of [enMsgs(), zhMsgs()]) {
      expect(msgs.strategicRadar).toBeTruthy();
      for (const k of REQUIRED) {
        expect(msgs.strategicRadar[k], `missing key ${k}`).toBeTruthy();
      }
    }
  });
});
