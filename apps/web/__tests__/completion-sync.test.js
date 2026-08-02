import { describe, expect, it, vi } from "vitest";
import { syncLinkedCompletion } from "../app/api/lib/services/completion-sync.js";

describe("bidirectional Goal/Calendar completion", () => {
  it("pushes goal completion to every sync-enabled linked event", async () => {
    const deps = {
      linkRepo: { listByGoal: vi.fn().mockResolvedValue([
        { event_id: "e1", sync_completion: true },
        { event_id: "e2", sync_completion: false },
      ]) },
      eventRepo: { updateCompletion: vi.fn() },
    };
    await expect(syncLinkedCompletion({ source: "goal", sourceId: "g1", done: true }, deps))
      .resolves.toEqual({ synced: 1, target: "event" });
    expect(deps.eventRepo.updateCompletion).toHaveBeenCalledWith(["e1"], true);
  });

  it("reopens linked goals when an event is reopened", async () => {
    const deps = {
      linkRepo: { listByEvent: vi.fn().mockResolvedValue([{ goal_id: "g1", sync_completion: true }]) },
      goalRepo: { updateCompletion: vi.fn() },
    };
    await syncLinkedCompletion({ source: "event", sourceId: "e1", done: false }, deps);
    expect(deps.goalRepo.updateCompletion).toHaveBeenCalledWith(["g1"], false);
  });
});
