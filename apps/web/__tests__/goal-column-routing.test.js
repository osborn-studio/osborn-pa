import { describe, expect, it } from "vitest";
import { buildGoalCreatePayload } from "../components/goal-create.js";
import { normalizeGoalCreatePayload } from "../app/api/lib/services/canonical-goals.js";

describe("goal create column routing", () => {
  it("preserves the tomorrow column selected on the goal board", () => {
    expect(buildGoalCreatePayload("  Ship the founder demo  ", { column: "tomorrow" })).toEqual({
      text: "Ship the founder demo",
      column: "tomorrow",
      clientColumnIntent: "tomorrow",
      source: "manual",
    });
  });

  it("preserves the next-week column selected on the goal board", () => {
    expect(buildGoalCreatePayload("Prepare next week's plan", { column: "next_week" })).toEqual({
      text: "Prepare next week's plan",
      column: "next_week",
      clientColumnIntent: "next_week",
      source: "manual",
    });
  });

  it("rejects a manual create when the board column is missing", () => {
    expect(() => buildGoalCreatePayload("Ship the founder demo")).toThrow("column is required");
    expect(() => normalizeGoalCreatePayload({ text: "Ship the founder demo", source: "manual" }))
      .toThrow("column is required");
  });

  it("rejects manual creates from stale clients without explicit column intent", () => {
    expect(() => normalizeGoalCreatePayload({ text: "Ship the founder demo", column: "tomorrow", source: "manual" }))
      .toThrow("column intent is required");
  });

  it("rejects manual creates when the selected column and client intent diverge", () => {
    expect(() => normalizeGoalCreatePayload({
      text: "Ship the founder demo",
      column: "today",
      clientColumnIntent: "tomorrow",
      source: "manual",
    })).toThrow("column intent mismatch");
  });

  it("rejects an unknown board column instead of silently using today", () => {
    expect(() => buildGoalCreatePayload("Ship the founder demo", { column: "later" }))
      .toThrow("invalid column");
    expect(() => normalizeGoalCreatePayload({ text: "Ship the founder demo", column: "later", source: "manual" }))
      .toThrow("invalid column");
  });
});
