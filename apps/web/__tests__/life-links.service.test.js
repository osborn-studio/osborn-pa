import {
  linkGoalToEvent,
  removeLinkedEventsForGoal,
  syncGoalCompletionToLinkedEvent,
} from "../app/api/lib/services/life-links.js";

function makeGoalRepo() {
  return {
    get: vi.fn(),
  };
}

function makeScheduleRepo() {
  return {
    create: vi.fn(),
    listByGoalId: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
  };
}

describe("life links service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates a goal-event link by scheduling an existing goal", async () => {
    const goalRepo = makeGoalRepo();
    const scheduleRepo = makeScheduleRepo();
    goalRepo.get.mockResolvedValueOnce({ id: "goal-1", title: "Write PRD" });
    scheduleRepo.create.mockResolvedValueOnce({ id: "event-1", title: "Write PRD" });

    const result = await linkGoalToEvent({
      operation: "link_goal_to_event",
      goal_id: "goal-1",
      event: {
        date: "2026-04-27",
        time_start: "14:00",
        time_end: "15:00",
      },
      sync_completion: true,
    }, { goalRepo, scheduleRepo });

    expect(result).toEqual({
      ok: true,
      operation: "link_goal_to_event",
      goal_id: "goal-1",
      event_id: "event-1",
      link_id: "goal-1:event-1",
      sync_completion: true,
      event: { id: "event-1", title: "Write PRD" },
    });
    expect(scheduleRepo.create).toHaveBeenCalledWith({
      title: "Write PRD",
      date: "2026-04-27",
      timeStart: "14:00",
      timeEnd: "15:00",
      category: "Work",
      done: false,
      notes: expect.stringContaining("\"goal_id\": \"goal-1\""),
    });
    expect(scheduleRepo.create.mock.calls[0][0].notes).toContain("\"sync_completion\": true");
  });

  it("uses payload goal_title when no goal loader is available", async () => {
    const scheduleRepo = makeScheduleRepo();
    scheduleRepo.create.mockResolvedValueOnce({ id: "event-2", title: "Read strategy memo" });

    const result = await linkGoalToEvent({
      operation: "link_goal_to_event",
      goal_id: "goal-2",
      goal_title: "Read strategy memo",
      event: {
        date: "2026-04-28",
      },
      sync_completion: false,
    }, { scheduleRepo });

    expect(result.event_id).toBe("event-2");
    expect(scheduleRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      title: "Read strategy memo",
      timeStart: null,
      timeEnd: null,
    }));
  });

  it("returns a validation response when the goal title cannot be resolved", async () => {
    const goalRepo = makeGoalRepo();
    const scheduleRepo = makeScheduleRepo();
    goalRepo.get.mockResolvedValueOnce(null);

    const result = await linkGoalToEvent({
      operation: "link_goal_to_event",
      goal_id: "goal-missing",
      event: {
        date: "2026-04-29",
      },
    }, { goalRepo, scheduleRepo });

    expect(result).toEqual({ error: "缺少目标标题", statusCode: 400 });
    expect(scheduleRepo.create).not.toHaveBeenCalled();
  });

  it("skips completion sync when sync_completion is false", async () => {
    const scheduleRepo = makeScheduleRepo();

    const result = await syncGoalCompletionToLinkedEvent({
      event_id: "event-3",
      sync_completion: false,
    }, { scheduleRepo });

    expect(result).toEqual({
      ok: true,
      skipped: true,
      event_id: "event-3",
      sync_completion: false,
    });
    expect(scheduleRepo.update).not.toHaveBeenCalled();
  });

  it("marks the linked event done when completion sync is enabled", async () => {
    const scheduleRepo = makeScheduleRepo();
    scheduleRepo.update.mockResolvedValueOnce({ id: "event-4", done: true });

    const result = await syncGoalCompletionToLinkedEvent({
      event_id: "event-4",
      sync_completion: true,
    }, { scheduleRepo });

    expect(result).toEqual({
      ok: true,
      event_id: "event-4",
      sync_completion: true,
      event: { id: "event-4", done: true },
    });
    expect(scheduleRepo.update).toHaveBeenCalledWith("event-4", { done: true });
  });

  it("removes all schedule events linked to an achieved goal", async () => {
    const scheduleRepo = makeScheduleRepo();
    scheduleRepo.listByGoalId.mockResolvedValueOnce([
      { id: "event-5", title: "Draft launch memo" },
      { id: "event-6", title: "Review launch memo" },
    ]);
    scheduleRepo.remove
      .mockResolvedValueOnce({ id: "event-5" })
      .mockResolvedValueOnce({ id: "event-6" });

    const result = await removeLinkedEventsForGoal({
      goal_id: "goal-5",
    }, { scheduleRepo });

    expect(result).toEqual({
      ok: true,
      goal_id: "goal-5",
      removed_event_ids: ["event-5", "event-6"],
      removed_count: 2,
    });
    expect(scheduleRepo.listByGoalId).toHaveBeenCalledWith("goal-5");
    expect(scheduleRepo.remove).toHaveBeenCalledWith("event-5");
    expect(scheduleRepo.remove).toHaveBeenCalledWith("event-6");
  });
});
