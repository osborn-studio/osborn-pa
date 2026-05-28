import { describe, expect, it } from "vitest";
import {
  enrichGoalPriority,
  parseGoalPriorityNote,
  sortGoalsForBoard,
  stripGoalPriorityNote,
  upsertGoalPriorityNote,
} from "../components/goal-priority";

describe("goal priority matrix logic", () => {
  it("stores goal priority metadata additively inside note", () => {
    const note = upsertGoalPriorityNote("human note", { importanceManual: 86, urgencyManual: 71 });

    expect(note).toContain("human note");
    expect(parseGoalPriorityNote(note)).toEqual({ importanceManual: 86, urgencyManual: 71 });
    expect(stripGoalPriorityNote(note)).toBe("human note");
  });

  it("derives quadrant and priority for a goal", () => {
    const goal = enrichGoalPriority({
      id: "g1",
      text: "关键交付",
      column: "today",
      note: upsertGoalPriorityNote("", { importanceManual: 90, urgencyManual: 80 }),
    });

    expect(goal.quadrant).toBe("important_urgent");
    expect(goal.priorityTier).toBe("P0");
    expect(goal.timeBucket).toBe("today");
  });

  it("sorts goal board cards by priority before title", () => {
    const sorted = sortGoalsForBoard([
      { id: "low", text: "低价值噪音", column: "today", note: upsertGoalPriorityNote("", { importanceManual: 20, urgencyManual: 70 }) },
      { id: "core", text: "核心目标", column: "today", note: upsertGoalPriorityNote("", { importanceManual: 88, urgencyManual: 70 }) },
    ]);

    expect(sorted[0].id).toBe("core");
    expect(sorted[0].priorityTier).toBe("P0");
  });
});
