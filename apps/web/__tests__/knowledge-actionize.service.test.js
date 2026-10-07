import { describe, expect, it, vi } from "vitest";
import { actionizeKnowledge } from "../app/api/lib/services/knowledge-actionize.js";

function makeDeps() {
  return {
    linkRepo: { findByDecision: vi.fn().mockResolvedValue(null), upsert: vi.fn(async (value) => ({ id: "link-1", ...value })) },
    knowledgeRepo: { ownsSaved: vi.fn().mockResolvedValue(true), updateLifecycle: vi.fn().mockResolvedValue({ ok: true }) },
    reviewRepo: { resolve: vi.fn().mockResolvedValue({ id: "r1", status: "resolved" }) },
    activityRepo: { append: vi.fn().mockResolvedValue({ id: "event-1" }) },
    goalService: { create: vi.fn().mockResolvedValue({ id: "goal-1" }) },
    scheduleService: { create: vi.fn().mockResolvedValue({ id: "calendar-1" }) },
  };
}

describe("knowledge actionization", () => {
  it.each([
    ["add_to_corpus", "corpus"],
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

  it("retires unsafe goal creation even when an old link exists", async () => {
    const deps = makeDeps();
    deps.linkRepo.findByDecision.mockResolvedValue({ id: "old-link" });
    await expect(actionizeKnowledge({ action: "create_goal" }, deps)).rejects.toMatchObject({
      message: "GOAL_CONFIRMATION_REQUIRED", statusCode: 409,
    });
    for (const repo of Object.values(deps)) for (const method of Object.values(repo)) expect(method).not.toHaveBeenCalled();
  });

  it("checks ownership first, so a missing or foreign row has no side effects", async () => {
    const deps = makeDeps();
    deps.knowledgeRepo.ownsSaved.mockResolvedValue(false);
    await expect(actionizeKnowledge({ userId: "u1", knowledgeId: "k1", reviewId: "r1", action: "create_calendar", input: {} }, deps))
      .rejects.toMatchObject({ message: "knowledge_not_found", statusCode: 404 });
    expect(deps.knowledgeRepo.ownsSaved).toHaveBeenCalledWith("k1", { userId: "u1" });
    expect(deps.scheduleService.create).not.toHaveBeenCalled();
    expect(deps.linkRepo.upsert).not.toHaveBeenCalled();
    expect(deps.knowledgeRepo.updateLifecycle).not.toHaveBeenCalled();
    expect(deps.reviewRepo.resolve).not.toHaveBeenCalled();
  });

  it("a failed target leaves the row unconverted", async () => {
    const deps = makeDeps();
    deps.scheduleService.create.mockRejectedValue(new Error("title_required"));
    await expect(actionizeKnowledge({ userId: "u1", knowledgeId: "k1", reviewId: "r1", action: "create_calendar", input: {} }, deps))
      .rejects.toThrow("title_required");
    expect(deps.knowledgeRepo.updateLifecycle).not.toHaveBeenCalled();
    expect(deps.linkRepo.upsert).not.toHaveBeenCalled();
  });

  it("converts only after the link is written", async () => {
    const deps = makeDeps();
    const order = [];
    deps.linkRepo.upsert.mockImplementation(async (value) => { order.push("link"); return { id: "link-1", ...value }; });
    deps.knowledgeRepo.updateLifecycle.mockImplementation(async () => { order.push("convert"); return { ok: true }; });
    await actionizeKnowledge({ userId: "u1", knowledgeId: "k1", reviewId: "r1", action: "archive", input: {} }, deps);
    expect(order).toEqual(["link", "convert"]);
  });

  it("passes corpus readiness only for add_to_corpus", async () => {
    const deps = makeDeps();
    await actionizeKnowledge({ userId: "u1", knowledgeId: "k1", reviewId: "r1", action: "add_to_corpus", input: {} }, deps);
    expect(deps.knowledgeRepo.updateLifecycle).toHaveBeenCalledWith("k1", { action_state: "converted", corpus_state: "ready" }, { userId: "u1" });
    await actionizeKnowledge({ userId: "u1", knowledgeId: "k1", reviewId: "r1", action: "archive", input: {} }, deps);
    expect(deps.knowledgeRepo.updateLifecycle).toHaveBeenLastCalledWith("k1", { action_state: "converted" }, { userId: "u1" });
  });

  it("an idempotent retry re-applies the (idempotent) lifecycle so an interrupted run heals", async () => {
    const deps = makeDeps();
    deps.linkRepo.findByDecision.mockResolvedValue({ id: "old-link" });
    const input = { userId: "u1", knowledgeId: "k1", reviewId: "r1", action: "add_to_corpus", input: {} };
    expect(await actionizeKnowledge(input, deps)).toEqual({ idempotent: true, link: { id: "old-link" } });
    expect(deps.knowledgeRepo.updateLifecycle).toHaveBeenCalledWith("k1", { action_state: "converted", corpus_state: "ready" }, { userId: "u1" });
    expect(deps.linkRepo.upsert).not.toHaveBeenCalled();
  });
});
