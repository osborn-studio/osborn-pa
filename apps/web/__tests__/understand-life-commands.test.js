import { describe, expect, it, vi } from "vitest";
import { createUnderstandLifeCommandService } from "../app/api/lib/services/understand-life-commands.js";

describe("understand to Life command adapter", () => {
  it("translates Feishu-style schedule fields to the canonical command", async () => {
    const run = vi.fn().mockResolvedValue({ result: { id: "e1" } });
    const service = createUnderstandLifeCommandService(run);
    await expect(service.createSchedule({
      title: "Review", date: "2026-08-03", time_start: "09:00", category: "Work",
    })).resolves.toBe("e1");
    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      action: "create",
      resource: "calendar",
      data: expect.objectContaining({ timeStart: "09:00", category: "work" }),
    }));
  });

  it("uses the complete action when an understood update marks a goal done", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ result: [] })
      .mockResolvedValueOnce({ result: [{ id: "g1", text: "Ship", column: "today" }] })
      .mockResolvedValueOnce({ result: { id: "g1", done: true } });
    const service = createUnderstandLifeCommandService(run);
    const result = await service.update({ search_keyword: "Ship", changes: { done: true } }, "2026-08-02");
    expect(result.action_taken).toBe("更新");
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({
      action: "complete", resource: "goal", targetId: "g1",
    }));
  });
});
