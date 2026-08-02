import { describe, expect, it, vi } from "vitest";
import { executeLifeCommand } from "../app/api/lib/services/life-commands.js";

function deps() {
  const make = () => ({ list: vi.fn(), create: vi.fn(), update: vi.fn() });
  return {
    goalService: make(),
    scheduleService: make(),
    taskService: make(),
    reviewService: { list: vi.fn(), upsert: vi.fn() },
    now: () => new Date("2026-08-02T01:00:00Z"),
  };
}

describe("Life OS command service", () => {
  it("creates through the resource service and carries the source", async () => {
    const services = deps();
    services.goalService.create.mockResolvedValue({ id: "g1" });
    const result = await executeLifeCommand({
      source: "telegram", action: "create", resource: "goal", data: { text: "Ship" }, query: {},
    }, services);
    expect(services.goalService.create).toHaveBeenCalledWith({ text: "Ship", source: "telegram" });
    expect(result.result).toEqual({ id: "g1" });
  });

  it("queries and filters goal horizons without channel formatting", async () => {
    const services = deps();
    services.goalService.list.mockResolvedValue([
      { id: "g1", column: "today" },
      { id: "g2", column: "tomorrow" },
    ]);
    const result = await executeLifeCommand({
      source: "feishu", action: "query", resource: "goal", query: { column: "today" }, data: {},
    }, services);
    expect(result.result).toEqual([{ id: "g1", column: "today" }]);
  });

  it.each([
    ["goal", { done: true, status: "done" }],
    ["calendar", { done: true }],
    ["task", { status: "done" }],
  ])("completes %s with its canonical patch", async (resource, patch) => {
    const services = deps();
    const service = resource === "goal" ? services.goalService : resource === "calendar" ? services.scheduleService : services.taskService;
    service.update.mockResolvedValue({ id: "item-1" });
    await executeLifeCommand({ source: "agent", action: "complete", resource, targetId: "item-1" }, services);
    expect(service.update).toHaveBeenCalledWith("item-1", patch);
  });

  it("records a reusable daily review snapshot", async () => {
    const services = deps();
    services.goalService.list.mockResolvedValue([{ id: "g1" }]);
    services.reviewService.upsert.mockResolvedValue({ id: "r1" });
    await executeLifeCommand({ source: "telegram", action: "review", resource: "goal", data: {}, query: {} }, services);
    expect(services.reviewService.upsert).toHaveBeenCalledWith(expect.objectContaining({
      period: "day",
      periodStart: "2026-08-02",
      content: { resource: "goal", items: [{ id: "g1" }] },
    }));
  });
});
