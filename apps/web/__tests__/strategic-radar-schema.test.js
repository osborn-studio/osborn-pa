// __tests__/strategic-radar-schema.test.js
// Task 5 — pure domain validation for the strategic blindspot radar
// (design doc §2 data contracts + enums, §3 snapshot immutability, §4
// privacy excerpt cap). No DB dependency: schema.js is pure functions.

import { describe, it, expect } from "vitest";
import {
  SOURCE_TYPES,
  QUADRANTS,
  EPISTEMIC_STATUSES,
  CLASSIFICATIONS,
  DECISION_ACTIONS,
  RUN_STATUSES,
  EVIDENCE_EXCERPT_MAX,
  validateSignal,
  validateInsight,
  validateDecision,
  validateSnapshot,
  validateSnapshotImmutable,
  validateIngestPayload,
} from "../app/api/lib/strategic-radar/schema.js";

// ── Enum surfaces (design doc §2) ────────────────────────────────────────
describe("enum sets", () => {
  it("source_type has the 13 canonical values", () => {
    expect(SOURCE_TYPES).toEqual([
      "chatgpt_export",
      "codex_session",
      "codex_archived_session",
      "codex_memory",
      "claude_session",
      "claude_archived_session",
      "claude_memory",
      "github_repo",
      "codex_github_radar",
      "claude_github_radar",
      "project_file",
      "manual_fact",
      "user_decision",
    ]);
    expect(SOURCE_TYPES).toHaveLength(13);
    expect(new Set(SOURCE_TYPES).size).toBe(13);
  });

  it("quadrant has 4 values", () => {
    expect(QUADRANTS).toEqual([
      "known_known",
      "known_unknown",
      "unknown_known",
      "unknown_unknown",
    ]);
  });

  it("epistemic_status has 5 values", () => {
    expect(EPISTEMIC_STATUSES).toEqual([
      "fact",
      "user_confirmed",
      "inference",
      "hypothesis",
      "open_question",
    ]);
  });

  it("classification has 5 values", () => {
    expect(CLASSIFICATIONS).toEqual(["add", "maintain", "observe", "close", "drop"]);
  });

  it("decision action has 4 values", () => {
    expect(DECISION_ACTIONS).toEqual(["accept", "observe", "reject", "archive"]);
  });

  it("run status has 4 values", () => {
    expect(RUN_STATUSES).toEqual(["queued", "running", "succeeded", "failed"]);
  });
});

// ── Signal ───────────────────────────────────────────────────────────────
function validSignal(over = {}) {
  return {
    signal_id: "sig_a",
    fingerprint: "fp_a",
    source_type: "codex_session",
    source_ref: "abc:turn-1",
    observed_at: "2026-07-12T09:00:00Z",
    title: "占位标题",
    summary: "占位摘要，仅用于测试。",
    sensitivity: "private",
    confidence: 0.9,
    ...over,
  };
}

describe("validateSignal", () => {
  it("accepts a complete signal", () => {
    expect(validateSignal(validSignal()).ok).toBe(true);
  });

  it("rejects an unknown source_type", () => {
    const r = validateSignal(validSignal({ source_type: "telegram_msg" }));
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/source_type/);
  });

  it("requires confidence within [0,1]", () => {
    expect(validateSignal(validSignal({ confidence: 1.5 })).ok).toBe(false);
    expect(validateSignal(validSignal({ confidence: -0.1 })).ok).toBe(false);
    expect(validateSignal(validSignal({ confidence: 0 })).ok).toBe(true);
    expect(validateSignal(validSignal({ confidence: 1 })).ok).toBe(true);
  });

  it("caps evidence_excerpt at 500 unicode code points", () => {
    // 500 code points OK
    expect(validateSignal(validSignal({ evidence_excerpt: "字".repeat(500) })).ok).toBe(true);
    // 501 rejected
    const tooLong = validateSignal(validSignal({ evidence_excerpt: "字".repeat(501) }));
    expect(tooLong.ok).toBe(false);
    expect(tooLong.errors.join(" ")).toMatch(/evidence_excerpt/);
    // counts astral/emoji as single code points, not UTF-16 units
    expect(validateSignal(validSignal({ evidence_excerpt: "😀".repeat(500) })).ok).toBe(true);
    expect(validateSignal(validSignal({ evidence_excerpt: "😀".repeat(501) })).ok).toBe(false);
  });

  it("requires the core string fields", () => {
    expect(validateSignal(validSignal({ signal_id: "" })).ok).toBe(false);
    expect(validateSignal(validSignal({ title: "" })).ok).toBe(false);
    expect(validateSignal(validSignal({ source_ref: "" })).ok).toBe(false);
  });
});

// ── Insight ──────────────────────────────────────────────────────────────
function validInsight(over = {}) {
  return {
    insight_id: "ins_a",
    snapshot_id: "snap_2026-07-12",
    title: "占位洞察",
    quadrant: "unknown_known",
    epistemic_status: "inference",
    classification: "add",
    rationale: "占位理由。",
    signal_ids: ["sig_a"],
    confidence: 0.8,
    first_seen_at: "2026-06-01T00:00:00Z",
    last_seen_at: "2026-07-12T00:00:00Z",
    ...over,
  };
}

describe("validateInsight", () => {
  it("accepts a complete insight", () => {
    expect(validateInsight(validInsight()).ok).toBe(true);
  });

  it("rejects unknown enum members", () => {
    expect(validateInsight(validInsight({ quadrant: "somewhere" })).ok).toBe(false);
    expect(validateInsight(validInsight({ epistemic_status: "vibes" })).ok).toBe(false);
    expect(validateInsight(validInsight({ classification: "delete" })).ok).toBe(false);
  });

  it("Unknown Unknown requires hypothesis + ≥1 signal + probe + kill", () => {
    // hypothesis + probe + kill + signal → ok
    expect(
      validateInsight(
        validInsight({
          quadrant: "unknown_unknown",
          epistemic_status: "hypothesis",
          signal_ids: ["sig_a"],
          validation_probe: "向三名负责人验证。",
          kill_condition: "三次验证均无价值。",
        }),
      ).ok,
    ).toBe(true);

    // not a hypothesis → reject
    expect(
      validateInsight(
        validInsight({
          quadrant: "unknown_unknown",
          epistemic_status: "inference",
          signal_ids: ["sig_a"],
          validation_probe: "x",
          kill_condition: "y",
        }),
      ).ok,
    ).toBe(false);

    // no signal ids → reject
    expect(
      validateInsight(
        validInsight({
          quadrant: "unknown_unknown",
          epistemic_status: "hypothesis",
          signal_ids: [],
          validation_probe: "x",
          kill_condition: "y",
        }),
      ).ok,
    ).toBe(false);

    // empty probe → reject
    expect(
      validateInsight(
        validInsight({
          quadrant: "unknown_unknown",
          epistemic_status: "hypothesis",
          signal_ids: ["sig_a"],
          validation_probe: "  ",
          kill_condition: "y",
        }),
      ).ok,
    ).toBe(false);

    // empty kill → reject
    expect(
      validateInsight(
        validInsight({
          quadrant: "unknown_unknown",
          epistemic_status: "hypothesis",
          signal_ids: ["sig_a"],
          validation_probe: "x",
          kill_condition: "",
        }),
      ).ok,
    ).toBe(false);
  });

  it("requires confidence within [0,1]", () => {
    expect(validateInsight(validInsight({ confidence: 2 })).ok).toBe(false);
  });
});

// ── Decision ─────────────────────────────────────────────────────────────
describe("validateDecision", () => {
  it("accept needs neither reason nor review_at", () => {
    expect(validateDecision({ insight_id: "ins_a", action: "accept" }).ok).toBe(true);
  });

  it("archive needs neither reason nor review_at", () => {
    expect(validateDecision({ insight_id: "ins_a", action: "archive" }).ok).toBe(true);
  });

  it("reject requires a non-empty reason", () => {
    expect(validateDecision({ insight_id: "ins_a", action: "reject" }).ok).toBe(false);
    expect(validateDecision({ insight_id: "ins_a", action: "reject", reason: "  " }).ok).toBe(false);
    expect(validateDecision({ insight_id: "ins_a", action: "reject", reason: "无采购价值" }).ok).toBe(true);
  });

  it("observe requires a review_at", () => {
    expect(validateDecision({ insight_id: "ins_a", action: "observe" }).ok).toBe(false);
    expect(
      validateDecision({ insight_id: "ins_a", action: "observe", review_at: "2026-08-12T00:00:00Z" }).ok,
    ).toBe(true);
  });

  it("rejects unknown actions and missing insight_id", () => {
    expect(validateDecision({ insight_id: "ins_a", action: "snooze" }).ok).toBe(false);
    expect(validateDecision({ action: "accept" }).ok).toBe(false);
  });
});

// ── Snapshot ─────────────────────────────────────────────────────────────
function validSnapshot(over = {}) {
  return {
    snapshot_id: "snap_2026-07-12_weekly",
    cadence: "weekly",
    period_start: "2026-07-06T00:00:00Z",
    period_end: "2026-07-12T23:59:59Z",
    generated_at: "2026-07-12T10:00:00Z",
    source_coverage: {},
    insights: [],
    ...over,
  };
}

describe("validateSnapshot", () => {
  it("accepts a complete snapshot", () => {
    expect(validateSnapshot(validSnapshot()).ok).toBe(true);
  });

  it("requires snapshot_id and cadence", () => {
    expect(validateSnapshot(validSnapshot({ snapshot_id: "" })).ok).toBe(false);
    expect(validateSnapshot(validSnapshot({ cadence: "" })).ok).toBe(false);
  });
});

// ── Snapshot immutability (design doc §3) ────────────────────────────────
describe("validateSnapshotImmutable", () => {
  const existing = { snapshot_id: "snap_x", payload: { insights: [{ insight_id: "a" }], migrations: [] } };

  it("allows a byte-identical resend of the same snapshot_id", () => {
    const incoming = { snapshot_id: "snap_x", payload: { insights: [{ insight_id: "a" }], migrations: [] } };
    expect(validateSnapshotImmutable(existing, incoming).ok).toBe(true);
  });

  it("refuses a payload mutation of an existing snapshot_id", () => {
    const mutated = { snapshot_id: "snap_x", payload: { insights: [{ insight_id: "b" }], migrations: [] } };
    const r = validateSnapshotImmutable(existing, mutated);
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/immutab|snapshot/i);
  });

  it("treats a brand-new snapshot_id as writable (no prior)", () => {
    expect(validateSnapshotImmutable(null, { snapshot_id: "snap_y", payload: {} }).ok).toBe(true);
  });
});

// ── Whole ingest payload ─────────────────────────────────────────────────
describe("validateIngestPayload", () => {
  it("accepts a well-formed payload", () => {
    const r = validateIngestPayload({
      run: { run_id: "run_1", cadence: "weekly" },
      signals: [validSignal()],
      snapshot: validSnapshot(),
      insights: [validInsight({ snapshot_id: "snap_2026-07-12_weekly" })],
    });
    expect(r.ok).toBe(true);
  });

  it("aggregates errors from every section", () => {
    const r = validateIngestPayload({
      run: { run_id: "", cadence: "weekly" },
      signals: [validSignal({ confidence: 9 })],
      snapshot: validSnapshot({ snapshot_id: "" }),
      insights: [validInsight({ quadrant: "nope" })],
    });
    expect(r.ok).toBe(false);
    expect(r.errors.length).toBeGreaterThanOrEqual(3);
  });

  it("requires a run with run_id and cadence", () => {
    expect(validateIngestPayload({ run: {}, signals: [], snapshot: validSnapshot(), insights: [] }).ok).toBe(false);
  });
});
