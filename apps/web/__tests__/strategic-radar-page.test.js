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
  quadrantStats,
  foldInsights,
  FOLD_CONFIDENCE_THRESHOLD,
  groupCorpusByType,
  CORPUS_DOC_TYPES,
  SECTION_IDS,
  overviewMotifs,
  overviewAllocation,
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
  first_seen_at: over.first_seen_at || "2026-06-01T00:00:00Z",
  last_seen_at: over.last_seen_at || "2026-07-12T00:00:00Z",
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

// ── Command center: quadrant stats, folding, corpus, sections ────────────
describe("quadrantStats (command-center header stats)", () => {
  const decisions = {
    ins_dec: { insight_id: "ins_dec", action: "accept", decided_at: "2026-07-12T00:00:00Z" },
    ins_obs: { insight_id: "ins_obs", action: "observe", review_at: "2026-09-01T00:00:00Z", decided_at: "2026-07-12T00:00:00Z" },
  };
  it("counts total, new (first_seen within period), and pending", () => {
    const list = [
      ins({ insight_id: "ins_new", first_seen_at: "2026-07-10T00:00:00Z" }), // new + undecided
      ins({ insight_id: "ins_old", first_seen_at: "2026-05-01T00:00:00Z" }), // old + undecided
      ins({ insight_id: "ins_dec", first_seen_at: "2026-05-01T00:00:00Z" }), // decided (accept) → not pending
      ins({ insight_id: "ins_obs", first_seen_at: "2026-05-01T00:00:00Z" }), // observe in future → not pending
    ];
    const s = quadrantStats(list, decisions, { periodStart: "2026-07-05T00:00:00Z", now: new Date("2026-07-20T00:00:00Z") });
    expect(s.total).toBe(4);
    expect(s.new).toBe(1);
    expect(s.pending).toBe(2); // ins_new + ins_old
  });
  it("derives migratedIn/migratedOut from migrations for the quadrant", () => {
    const migrations = [
      { insight_id: "a", from: "known_unknown", to: "known_known" },
      { insight_id: "b", from: "known_known", to: "unknown_known" },
      { insight_id: "c", from: "unknown_unknown", to: "known_known" },
    ];
    const s = quadrantStats([], {}, { migrations, quadrant: "known_known" });
    expect(s.migratedIn).toBe(2); // a, c → known_known
    expect(s.migratedOut).toBe(1); // b left known_known
  });
  it("tolerates missing args", () => {
    const s = quadrantStats(null, null, {});
    expect(s).toEqual({ total: 0, new: 0, pending: 0, migratedIn: 0, migratedOut: 0 });
  });
});

describe("foldInsights (§12.6 no-flooding: fold weak/low-confidence)", () => {
  it("splits at the confidence threshold and sorts visible desc", () => {
    const list = [
      ins({ insight_id: "lo", confidence: 0.3 }),
      ins({ insight_id: "hi", confidence: 0.9 }),
      ins({ insight_id: "mid", confidence: 0.6 }),
      ins({ insight_id: "edge", confidence: 0.5 }), // >= threshold stays visible
    ];
    const { visible, folded } = foldInsights(list);
    expect(FOLD_CONFIDENCE_THRESHOLD).toBe(0.5);
    expect(visible.map((x) => x.insight_id)).toEqual(["hi", "mid", "edge"]);
    expect(folded.map((x) => x.insight_id)).toEqual(["lo"]);
  });
  it("tolerates junk and missing confidence (treated as weak)", () => {
    expect(foldInsights(null)).toEqual({ visible: [], folded: [] });
    const { folded } = foldInsights([{ insight_id: "x" }]);
    expect(folded.map((x) => x.insight_id)).toEqual(["x"]);
  });
});

describe("groupCorpusByType (§12.4 corpus panel grouping)", () => {
  it("buckets manifests by doc_type in the canonical order", () => {
    expect(CORPUS_DOC_TYPES).toEqual(["baseline", "overview", "correction", "strategy-doc"]);
    const docs = [
      { corpus_id: "c1", doc_type: "baseline" },
      { corpus_id: "c2", doc_type: "strategy-doc" },
      { corpus_id: "c3", doc_type: "overview" },
      { corpus_id: "c4", doc_type: "strategy-doc" },
      { corpus_id: "c5", doc_type: "correction" },
    ];
    const g = groupCorpusByType(docs);
    expect(Object.keys(g)).toEqual(CORPUS_DOC_TYPES);
    expect(g.baseline.map((d) => d.corpus_id)).toEqual(["c1"]);
    expect(g["strategy-doc"].map((d) => d.corpus_id)).toEqual(["c2", "c4"]);
    expect(g.overview.map((d) => d.corpus_id)).toEqual(["c3"]);
    expect(g.correction.map((d) => d.corpus_id)).toEqual(["c5"]);
  });
  it("tolerates junk and drops unknown doc_types", () => {
    const g = groupCorpusByType([null, { corpus_id: "x", doc_type: "mystery" }]);
    for (const k of CORPUS_DOC_TYPES) expect(g[k]).toEqual([]);
  });
});

describe("overview projection helpers", () => {
  const overview = {
    corpus_id: "cor_x",
    effective_at: "2026-07-12T00:00:00Z",
    metadata: {
      motifs: ["母题一", "母题二", "母题三"],
      verdict: "一句话总判断",
      allocation: [
        { share: 60, item: "伴元金融 AI" },
        { share: 15, item: "大道寰球" },
      ],
      paused: ["Vox/iHearU", "TalentSkills"],
      baseline_coverage: { chatgpt_conversations: 658, codex_sessions: 593 },
    },
  };
  it("overviewMotifs returns the (up to three) motifs", () => {
    expect(overviewMotifs(overview)).toEqual(["母题一", "母题二", "母题三"]);
    expect(overviewMotifs(null)).toEqual([]);
    expect(overviewMotifs({ metadata: {} })).toEqual([]);
  });
  it("overviewAllocation normalizes share/item entries", () => {
    const alloc = overviewAllocation(overview);
    expect(alloc).toEqual([
      { share: 60, item: "伴元金融 AI" },
      { share: 15, item: "大道寰球" },
    ]);
    expect(overviewAllocation(null)).toEqual([]);
  });
});

describe("SECTION_IDS (§12.4 five anchored sections)", () => {
  it("declares the five section anchors in IA order", () => {
    expect(SECTION_IDS).toEqual(["overview", "quadrants", "decisions", "corpus", "history"]);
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

// ── Command center composition (structural) ──────────────────────────────
describe("四象限指挥台 command-center composition", () => {
  it("container mounts the five anchored sections + a sticky section nav", () => {
    const src = read("components/strategic-radar/StrategicRadar.jsx");
    // sticky section nav with anchor links to each section id
    expect(src).toMatch(/SECTION_IDS/);
    expect(src).toMatch(/nav_overview/);
    expect(src).toMatch(/nav_quadrants/);
    expect(src).toMatch(/nav_decisions/);
    expect(src).toMatch(/nav_corpus/);
    expect(src).toMatch(/nav_history/);
    // each section is an anchor target: id="overview" … id="history"
    for (const id of ["overview", "quadrants", "decisions", "corpus", "history"]) {
      expect(src).toMatch(new RegExp(`id=["'\`]${id}["'\`]|id=\\{['"\`]${id}`));
    }
    // new sub-components are mounted
    expect(src).toMatch(/OverviewBand/);
    expect(src).toMatch(/CorpusPanel/);
    // sticky nav
    expect(src).toMatch(/sticky/);
  });

  it("OverviewBand renders motifs, verdict, allocation, paused, baseline+live coverage", () => {
    const src = read("components/strategic-radar/OverviewBand.jsx");
    expect(src.startsWith("'use client'") || src.startsWith('"use client"')).toBe(true);
    expect(src).toMatch(/useTranslations\(['"]strategicRadar['"]\)/);
    // pulls the projection helpers
    expect(src).toMatch(/overviewMotifs/);
    expect(src).toMatch(/overviewAllocation/);
    // verdict is prominent, motifs numbered, paused collapsed via <details>
    expect(src).toMatch(/verdict/);
    expect(src).toMatch(/motif/i);
    expect(src).toMatch(/paused/);
    expect(src).toMatch(/<details/);
    // baseline coverage (from overview.metadata) alongside LIVE source_coverage
    expect(src).toMatch(/baseline_coverage/);
    expect(src).toMatch(/source_coverage|sourceCoverage/);
    // null overview must not crash — an early return / guard exists
    expect(src).toMatch(/overview\s*(===|==)?\s*null|if\s*\(\s*!overview|!overview/);
    // JARVIS tokens only, no CSS module, no forgeable token/header
    expect(src).toMatch(/var\(--(bg|text|border|primary|glass|radius|font)/);
    expect(src).not.toMatch(/\.module\.css/);
    expect(src).not.toMatch(/NEXT_PUBLIC_INBOX_TOKEN/);
    expect(src).not.toMatch(/Authorization/);
  });

  it("CorpusPanel lists manifests, groups by type, and opens a content viewer", () => {
    const src = read("components/strategic-radar/CorpusPanel.jsx");
    expect(src.startsWith("'use client'") || src.startsWith('"use client"')).toBe(true);
    // session-only fetch of the corpus manifest list + single-doc content
    expect(src).toMatch(/\/api\/strategic-radar\/corpus/);
    expect(src).toMatch(/corpus_id=/);
    // grouping + manifest fields
    expect(src).toMatch(/groupCorpusByType/);
    expect(src).toMatch(/doc_type/);
    expect(src).toMatch(/captured_at/);
    expect(src).toMatch(/superseded/);
    expect(src).toMatch(/links/);
    // full-content viewer: preformatted (no new markdown dep), never inline in cards
    expect(src).toMatch(/whiteSpace|pre-wrap|<pre/);
    // no forgeable token/header, no CSS module
    expect(src).not.toMatch(/NEXT_PUBLIC_INBOX_TOKEN/);
    expect(src).not.toMatch(/Authorization/);
    expect(src).not.toMatch(/\.module\.css/);
  });

  it("QuadrantBoard shows per-quadrant stats and folds weak/low-confidence cards", () => {
    const src = read("components/strategic-radar/QuadrantBoard.jsx");
    // header stats
    expect(src).toMatch(/quadrantStats/);
    expect(src).toMatch(/stat_new|新增/);
    expect(src).toMatch(/stat_pending|待决策/);
    // fold behavior with a visible folded count ("展开 N 条…")
    expect(src).toMatch(/foldInsights/);
    expect(src).toMatch(/fold_show|展开/);
  });

  it("InsightCard labels 当前结论 and offers a corpus anchor affordance", () => {
    const src = read("components/strategic-radar/InsightCard.jsx");
    // current conclusion label on the rationale (§12.5)
    expect(src).toMatch(/currentConclusion|当前结论/);
    // static corpus affordance → #corpus section anchor (no per-insight link
    // resolution this phase)
    expect(src).toMatch(/#corpus/);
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
    // command-center IA (§12.4)
    "nav_overview",
    "nav_quadrants",
    "nav_decisions",
    "nav_corpus",
    "nav_history",
    "overviewTitle",
    "motifsTitle",
    "verdictTitle",
    "allocationTitle",
    "pausedTitle",
    "coverageBaseline",
    "coverageLive",
    "stat_new",
    "stat_pending",
    "stat_migrated_in",
    "stat_migrated_out",
    "fold_show",
    "fold_hide",
    "corpusTitle",
    "corpus_doc_type_baseline",
    "corpus_doc_type_overview",
    "corpus_doc_type_correction",
    "corpus_doc_type_strategy-doc",
    "corpus_superseded",
    "corpus_links_count",
    "corpus_view",
    "corpus_empty",
    "currentConclusion",
    "corpusAnchor",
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
