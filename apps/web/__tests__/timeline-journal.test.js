import { describe, expect, it, vi } from "vitest";
import { buildJournalNarrative, generateJournalEntry, listTimelineDay, shanghaiDayBounds } from "../app/api/lib/services/timeline-journal.js";

describe("timeline and journal", () => {
  it("returns ordered events for one Shanghai day", async () => {
    const repo = { listRange: vi.fn(async () => [
      { id: 2, event_type: "goal.completed", occurred_at: "2026-07-14T10:00:00Z" },
      { id: 1, event_type: "knowledge.captured", occurred_at: "2026-07-13T16:01:00Z" },
    ]) };
    const result = await listTimelineDay("2026-07-14", { repo, userId: "u1" });
    expect(repo.listRange).toHaveBeenCalledWith({ userId: "u1", from: "2026-07-13T16:00:00.000Z", to: "2026-07-14T16:00:00.000Z" });
    expect(result.events.map((event) => event.event_type)).toEqual(["knowledge.captured", "goal.completed"]);
  });

  it("builds a deterministic narrative and persists it if refinement fails", async () => {
    const journalRepo = { getByDate: vi.fn(async () => null), upsert: vi.fn(async (value) => value) };
    const result = await generateJournalEntry({ date: "2026-07-14", userId: "u1" }, {
      journalRepo,
      activityRepo: { listRange: vi.fn(async () => [{ id: 7, event_type: "knowledge.read", occurred_at: "2026-07-14T01:00:00Z" }]) },
      reviewSessionRepo: { listDay: vi.fn(async () => [{ decisions_count: 2 }]) },
      refine: vi.fn(async () => { throw new Error("offline"); }),
    });
    expect(result.narrative).toBe(buildJournalNarrative("2026-07-14", [{ event_type: "knowledge.read" }], [{ decisions_count: 2 }]));
    expect(result.sourceEventIds).toEqual([7]);
  });

  it("rejects invalid timeline dates", () => {
    expect(() => shanghaiDayBounds("14-07-2026")).toThrow("invalid_date");
  });
});
