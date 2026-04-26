import {
  extractGoalDueDate,
  formatGoalDueDate,
  upsertGoalDueDateNote,
} from "../components/goal-metadata.js";

describe("goal metadata", () => {
  it("stores and reads a goal due date from additive note metadata", () => {
    const note = upsertGoalDueDateNote("Original note", "2026-04-27");

    expect(note).toContain("Original note");
    expect(extractGoalDueDate({ note })).toBe("2026-04-27");
  });

  it("replaces the existing due date metadata without duplicating it", () => {
    const first = upsertGoalDueDateNote("", "2026-04-27");
    const second = upsertGoalDueDateNote(first, "2026-04-28");

    expect(extractGoalDueDate({ note: second })).toBe("2026-04-28");
    expect(second.match(/osborn:goal-calendar-link/g)).toHaveLength(1);
  });

  it("formats a due date as a compact card label without time", () => {
    expect(formatGoalDueDate("2026-04-27")).toBe("4/27");
  });
});
