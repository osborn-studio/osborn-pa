import { describe, expect, it, vi } from "vitest";
import { actionizeKnowledge } from "../app/api/lib/services/knowledge-actionize.js";

function makeDeps() {
  return {
    linkRepo: { findByDecision: vi.fn().mockResolvedValue(null), upsert: vi.fn(async (value) => ({ id: "link-1", ...value })) },
    knowledgeRepo: { updateLifecycle: vi.fn().mockResolvedValue({ ok: true }) },
    reviewRepo: { resolve: vi.fn().mockResolvedValue({ id: "r1", status: "resolved" }) },
    activityRepo: { append: vi.fn().mockResolvedValue({ id: "event-1" }) },
    goalService: { create: vi.fn().mockResolvedValue({ id: "goal-1" }) },
    scheduleService: { create: vi.fn().mockResolvedValue({ id: "calendar-1" }) },
  };
}

describe("knowledge actionization", () => {
  it.each([
    ["add_to_corpus", "corpus"],
    ["create_goal", "goal"],
    ["create_calendar", "calendar"],
    ["create_radar_signal", "radar_signal"],
    ["archive", "archive"],
  ])("applies %s once", async (action, targetType) => {
    const deps = makeDeps();
    const result = await actionizeKnowledge({
      userId: "u1",
      knowledgeId: "k1",
      reviewId: "r1",
      action,
      input: {},
    }, deps);
    expect(result.link.target_type).toBe(targetType);
    expect(deps.linkRepo.upsert).toHaveBeenCalledTimes(1);
    expect(deps.reviewRepo.resolve).toHaveBeenCalledTimes(1);
  });

  it("returns an existing decision without creating a second target", async () => {
    const deps = makeDeps();
    deps.linkRepo.findByDecision.mockResolvedValue({ id: "link-existing", target_type: "goal", target_id: "goal-1" });
    const result = await actionizeKnowledge({
      userId: "u1",
      knowledgeId: "k1",
      reviewId: "r1",
      action: "create_goal",
      input: {},
    }, deps);
    expect(result).toMatchObject({ idempotent: true, link: { id: "link-existing" } });
    expect(deps.goalService.create).not.toHaveBeenCalled();
    expect(deps.linkRepo.upsert).not.toHaveBeenCalled();
    expect(deps.reviewRepo.resolve).not.toHaveBeenCalled();
  });
});
