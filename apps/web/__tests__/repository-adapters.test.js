import {
  GOALS_REQUIRED_SCHEMA,
  GOAL_VALID_COLUMNS,
  buildGoalProperties,
  mapGoalPage,
} from "../app/api/lib/repositories/notion-goals.js";
import {
  SCHEDULE_VALID_CATEGORIES,
  buildScheduleProperties,
  mapSchedulePage,
} from "../app/api/lib/repositories/notion-schedule.js";
import { createKnowledgeRepository } from "../app/api/lib/repositories/knowledge-supabase.js";

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  checkDuplicate: vi.fn(),
  enqueue: vi.fn(),
  getSupabase: vi.fn(() => ({
    from: vi.fn(() => ({
      update: vi.fn(() => ({
        eq: vi.fn(async () => ({ error: null })),
      })),
    })),
  })),
  recordSavedUrl: vi.fn(),
}));

import { checkDuplicate, enqueue, recordSavedUrl } from "../app/api/lib/knowledge/supabase.js";

describe("repository adapters", () => {
  it("exports goal valid columns", () => {
    expect(GOAL_VALID_COLUMNS).toContain("lifetime");
    expect(GOAL_VALID_COLUMNS).toContain("inbox");
    expect(GOAL_VALID_COLUMNS).toHaveLength(9);
  });

  it("maps a notion goal page", () => {
    const page = {
      id: "goal-1",
      created_time: "2026-04-04T00:00:00.000Z",
      properties: {
        Name: { title: [{ plain_text: "Write report" }] },
        Column: { select: { name: "today" } },
        Done: { checkbox: false },
        DoneAt: { date: null },
        Archived: { checkbox: false },
        ArchivedAt: { date: null },
        Source: { select: { name: "manual" } },
        Note: { rich_text: [{ plain_text: "Important" }] },
        Status: { select: { name: "todo" } },
        Color: { select: { name: "blue" } },
      },
    };

    expect(mapGoalPage(page)).toMatchObject({
      id: "goal-1",
      text: "Write report",
      column: "today",
      note: "Important",
    });
  });

  it("builds goal notion properties", () => {
    const props = buildGoalProperties({ text: "Write report", column: "today", status: "todo" });
    expect(props.Name.title[0].text.content).toBe("Write report");
    expect(props.Column.select.name).toBe("today");
    expect(props.Status.select.name).toBe("todo");
  });

  it("keeps the additive Notion label optional for legacy databases", () => {
    expect(GOALS_REQUIRED_SCHEMA).not.toHaveProperty("Label");
    expect(buildGoalProperties({ labelName: "重点", labelColor: "#5dafb8" })).toMatchObject({
      Label: { rich_text: [{ text: { content: "重点" } }] },
      Color: { select: { name: "#5dafb8" } },
    });
  });

  it("exports schedule valid categories", () => {
    expect(SCHEDULE_VALID_CATEGORIES).toEqual(["Work", "Event", "Family"]);
  });

  it("maps a notion schedule page", () => {
    const page = {
      id: "schedule-1",
      created_time: "2026-04-04T00:00:00.000Z",
      properties: {
        Title: { title: [{ plain_text: "Meeting" }] },
        Date: { date: { start: "2026-04-04" } },
        TimeStart: { rich_text: [{ plain_text: "15:00" }] },
        TimeEnd: { rich_text: [{ plain_text: "16:00" }] },
        Category: { select: { name: "Work" } },
        Done: { checkbox: false },
        Notes: { rich_text: [{ plain_text: "Bring notes" }] },
      },
    };

    expect(mapSchedulePage(page)).toMatchObject({
      id: "schedule-1",
      title: "Meeting",
      date: "2026-04-04",
      timeStart: "15:00",
    });
  });

  it("builds schedule notion properties", () => {
    const props = buildScheduleProperties({ title: "Meeting", date: "2026-04-04", category: "Work" });
    expect(props.Title.title[0].text.content).toBe("Meeting");
    expect(props.Date.date.start).toBe("2026-04-04");
    expect(props.Category.select.name).toBe("Work");
  });

  it("wraps knowledge repository methods", async () => {
    checkDuplicate.mockResolvedValueOnce({ isDuplicate: true, existingRecord: { url: "https://example.com" } });
    recordSavedUrl.mockResolvedValueOnce({ id: "created-1", url: "https://example.com" });
    enqueue.mockResolvedValueOnce({ id: "queue-1" });

    const repo = createKnowledgeRepository();
    expect(await repo.getByUrl("https://example.com")).toEqual({ url: "https://example.com" });
    expect(await repo.create({ url: "https://example.com" })).toEqual({ id: "created-1", url: "https://example.com" });
    expect(await repo.enqueue({ title: "Queued" })).toEqual({ id: "queue-1" });
  });

  it("knowledge create fails closed when the insert yields no record", async () => {
    recordSavedUrl.mockResolvedValueOnce(undefined);
    const repo = createKnowledgeRepository();
    await expect(repo.create({ url: "https://example.com" })).rejects.toThrow(/no canonical record/);
  });
});
