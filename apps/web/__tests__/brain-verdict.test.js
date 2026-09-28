// __tests__/brain-verdict.test.js — one overall score and reading verdict from the machine analysis.
import { describe, expect, it } from "vitest";
import { analysisVerdict, machineBadge, overallScore } from "../app/api/lib/brain-cloud/verdict.js";

describe("overallScore", () => {
  it("averages the scored dimensions on a 0–3 scale into 0–100", () => {
    expect(overallScore([3, 2, 2, 3, 2, 1, 2, 3])).toBe(75);
    expect(overallScore([3, 3, 3, 3, 3, 3, 3, 3])).toBe(100);
    expect(overallScore([0, 0, 0, 0, 0, 0, 0, 0])).toBe(0);
  });

  it("ignores unscored dimensions and has no score without any", () => {
    expect(overallScore([3, null, null, null, null, null, null, 1])).toBe(67);
    expect(overallScore([null, null, null, null, null, null, null, null])).toBeNull();
    expect(overallScore(undefined)).toBeNull();
    expect(overallScore([4, -1, 2.5, "3"])).toBeNull();
  });
});

describe("analysisVerdict", () => {
  it("prefers the analysis's own conclusion", () => {
    expect(analysisVerdict({ conclusion: "read", values: [1, 1, 1, 1, 1, 1, 1, 1] })).toEqual({ score: 33, verdict: "read", label: "值得精读" });
    expect(analysisVerdict({ conclusion: "defer", values: [3, 3, 3, 3, 3, 3, 3, 3] })).toMatchObject({ verdict: "skim", label: "可略读" });
    expect(analysisVerdict({ conclusion: "investigate", values: [2, 2, 2, 2, 2, 2, 2, 2] })).toMatchObject({ verdict: "verify", label: "需核实" });
  });

  it("falls back to score thresholds when the conclusion is unknown", () => {
    expect(analysisVerdict({ conclusion: "unknown", values: [2, 2, 2, 2, 2, 2, 2, 2] })).toMatchObject({ score: 67, verdict: "read" });
    expect(analysisVerdict({ conclusion: null, values: [2, 1, 2, 1, 2, 1, 2, 1] })).toMatchObject({ score: 50, verdict: "skim" });
    expect(analysisVerdict({ values: [1, 1, 0, 1, 1, 0, 1, 1] })).toMatchObject({ score: 25, verdict: "skip", label: "可跳过" });
    expect(analysisVerdict({ conclusion: "unknown", values: [null, null, null, null, null, null, null, null] })).toEqual({ score: null, verdict: null, label: null });
  });
});

describe("machineBadge", () => {
  it("summarizes a list item's latest analysis", () => {
    expect(machineBadge({ state: "published", conclusion: "read", values: [3, 2, 2, 3, 2, 1, 2, 3] })).toEqual({ state: "published", score: 75, verdict: "read", label: "值得精读" });
    expect(machineBadge({ state: "pending" })).toEqual({ state: "pending", score: null, verdict: "pending", label: "分析中" });
    expect(machineBadge({ state: "claimed" })).toMatchObject({ verdict: "pending" });
    expect(machineBadge({ state: "held" })).toMatchObject({ verdict: "stopped", label: "分析已停止" });
    expect(machineBadge({ state: "failed" })).toMatchObject({ verdict: "stopped" });
  });

  it("shows nothing for revoked, stale or unknown states", () => {
    for (const state of ["revoked", "stale", "bogus", undefined]) expect(machineBadge({ state })).toBeNull();
    expect(machineBadge(null)).toBeNull();
  });
});
