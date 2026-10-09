// Calibration report over before/after reading labels (knowledge loop item 9). Pure function; the
// SQL contract is proven by scripts/test-knowledge-reading-outcome-db.mjs.
import { describe, expect, it } from "vitest";
import { buildOutcomeReport, isPositiveOutcome, verdictClass, OUTCOME_TARGET, MIN_READ_SECONDS } from "../app/api/lib/knowledge/outcome-report.js";

const published = (conclusion, values = [3, 3, 2, 2, 2, 2, 2, 2]) => ({ state: "published", conclusion, values });
const row = (before, after, flags = [], verdict = published("read"), blind = true) => ({
  saved_id: Math.random().toString(16).slice(2), before_label: before, before_blind: before ? blind : null,
  before_verdict: verdict, after_label: after, after_flags: flags, after_verdict: verdict,
});

describe("outcome definition", () => {
  it("is positive for useful, or for a changed view / action, never for merely reading", () => {
    expect(isPositiveOutcome({ after_label: "useful", after_flags: [] })).toBe(true);
    expect(isPositiveOutcome({ after_label: "neutral", after_flags: ["action_taken"] })).toBe(true);
    expect(isPositiveOutcome({ after_label: "not_useful", after_flags: ["changed_view"] })).toBe(true);
    expect(isPositiveOutcome({ after_label: "neutral", after_flags: [] })).toBe(false);
    expect(isPositiveOutcome({ after_label: null, after_flags: [] })).toBe(null);
  });
  it("classifies the snapshotted Brain verdict with the Reader mapping", () => {
    expect(verdictClass(published("read"))).toBe("read");
    expect(verdictClass(published("defer"))).toBe("skim");
    expect(verdictClass(published("investigate"))).toBe("verify");
    expect(verdictClass(published("unknown", [0, 0, 1, 0, 0, 0, 0, 0]))).toBe("skip");
    expect(verdictClass({ state: "pending", conclusion: null, values: null })).toBe("none");
    expect(verdictClass(null)).toBe("none");
  });
});

describe("buildOutcomeReport", () => {
  const rows = [
    row("worth_reading", "useful", [], published("read")),
    row("worth_reading", "neutral", [], published("read")),
    row("skim", "useful", ["action_taken"], published("defer")),
    row("skip", "not_useful", [], published("unknown", [0, 1, 0, 0, 1, 0, 0, 0])),
    row("worth_reading", null, [], published("read")),
    row(null, "useful", [], null),
    row("skim", "neutral", [], published("investigate"), false),
  ];
  const report = buildOutcomeReport(rows);

  it("counts progress toward the blind paired target", () => {
    expect(OUTCOME_TARGET).toBe(20);
    expect(report.progress).toEqual({ before: 6, after: 6, paired: 5, too_quick: 0, paired_blind: 4, target: 20, sufficient: false });
  });

  it("builds the before-label × Brain-verdict agreement matrix from blind before labels", () => {
    expect(report.agreement.rows).toEqual(["worth_reading", "skim", "skip"]);
    expect(report.agreement.columns).toEqual(["read", "skim", "verify", "skip", "none"]);
    expect(report.agreement.cells.worth_reading.read).toBe(3);
    expect(report.agreement.cells.skim.skim).toBe(1);
    expect(report.agreement.cells.skip.skip).toBe(1);
    expect(report.agreement.cells.skim.verify).toBe(0); // not blind → excluded
    expect(report.agreement.n).toBe(5);
  });

  it("reports the positive-outcome rate per Brain verdict and per own before label, with sample sizes", () => {
    expect(report.byVerdict.read).toEqual({ n: 2, positive: 1, rate: 0.5 });
    expect(report.byVerdict.skim).toEqual({ n: 1, positive: 1, rate: 1 });
    expect(report.byVerdict.skip).toEqual({ n: 1, positive: 0, rate: 0 });
    expect(report.byVerdict.none).toEqual({ n: 1, positive: 1, rate: 1 });
    expect(report.byVerdict.verify).toEqual({ n: 1, positive: 0, rate: 0 });
    expect(report.byBefore.worth_reading).toEqual({ n: 2, positive: 1, rate: 0.5 });
    expect(report.byBefore.skip).toEqual({ n: 1, positive: 0, rate: 0 });
  });

  it("compares each dimension's mean between positive and other outcomes, ignoring unscored values", () => {
    const relevance = report.dimensions.find((d) => d.id === "relevance");
    expect(relevance.positive).toEqual({ n: 2, mean: 3 });
    expect(relevance.other).toEqual({ n: 3, mean: 2 });
    expect(report.dimensions).toHaveLength(8);
  });

  it("marks small samples as insufficient and makes no recommendation", () => {
    expect(report.note).toMatch(/样本不足/);
    expect(report).not.toHaveProperty("recommendation");
    const empty = buildOutcomeReport([]);
    expect(empty.progress.paired_blind).toBe(0);
    expect(empty.byVerdict.read).toEqual({ n: 0, positive: 0, rate: null });
  });

  it("is sufficient at 20 blind pairs", () => {
    const many = Array.from({ length: 20 }, () => row("worth_reading", "useful"));
    expect(buildOutcomeReport(many).progress.sufficient).toBe(true);
    expect(buildOutcomeReport(many).note).not.toMatch(/样本不足/);
  });

  it("attributes an outcome to the before-decision snapshot, even when that snapshot is empty", () => {
    const later = published("read");
    const r = buildOutcomeReport([{ before_label: "skim", before_blind: true, before_verdict: null, after_label: "useful", after_flags: [], after_verdict: later }]);
    expect(r.byVerdict.none).toEqual({ n: 1, positive: 1, rate: 1 });
    expect(r.byVerdict.read.n).toBe(0);
    const afterOnly = buildOutcomeReport([{ before_label: null, after_label: "useful", after_flags: [], after_verdict: later }]);
    expect(afterOnly.byVerdict.read.n).toBe(1);
  });
});

describe("minimum reading time", () => {
  const at = (sec) => new Date(Date.parse("2026-10-09T06:00:00Z") + sec * 1000).toISOString();
  const pair = (gap, after = "useful") => ({ before_label: "worth_reading", before_blind: true, before_verdict: published("read"), before_at: at(0),
    after_label: after, after_flags: [], after_verdict: published("read"), after_at: at(gap) });

  it("counts a pair only when the after label came at least a minute after the before label", () => {
    expect(MIN_READ_SECONDS).toBe(60);
    const r = buildOutcomeReport([pair(2.5), pair(59), pair(60), pair(600)]);
    expect(r.progress).toMatchObject({ paired: 4, paired_blind: 2, too_quick: 2, sufficient: false });
  });

  it("leaves too-quick outcomes out of the usefulness rates and dimensions, not out of the blind agreement", () => {
    const r = buildOutcomeReport([pair(2, "useful"), pair(120, "not_useful")]);
    expect(r.byVerdict.read).toEqual({ n: 1, positive: 0, rate: 0 });
    expect(r.byBefore.worth_reading).toEqual({ n: 1, positive: 0, rate: 0 });
    expect(r.agreement.n).toBe(2);
    expect(r.dimensions.find((d) => d.id === "relevance").positive.n).toBe(0);
  });

  it("keeps after-only outcomes, which have no before label to measure from", () => {
    const r = buildOutcomeReport([{ before_label: null, after_label: "useful", after_flags: [], after_verdict: published("read"), after_at: at(1) }]);
    expect(r.byVerdict.read.n).toBe(1);
    expect(r.progress.too_quick).toBe(0);
  });
});
