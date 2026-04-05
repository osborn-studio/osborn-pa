import {
  createUnderstoodGoal,
  createUnderstoodSchedule,
  handleUnderstoodDelete,
  handleUnderstoodCorrection,
  handleUnderstoodUpdate,
  moveUnderstoodGoalToSchedule,
  moveUnderstoodScheduleToGoal,
  queryUnderstoodGoals,
  queryUnderstoodSchedule,
} from "../app/api/lib/services/understand-actions.js";

function makeNotion() {
  return {
    dbId: "db-1",
    client: {
      databases: {
        query: vi.fn(),
      },
      pages: {
        create: vi.fn(),
        update: vi.fn(),
        retrieve: vi.fn(),
      },
    },
  };
}

describe("understand actions service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns dry-run id for schedule creation", async () => {
    const result = await createUnderstoodSchedule(
      { title: "Standup", date: "2026-04-04", category: "Work" },
      { dry_run: true }
    );

    expect(result).toBe("dry-run-schedule");
  });

  it("deduplicates schedule creation before writing", async () => {
    const notion = makeNotion();
    notion.client.databases.query.mockResolvedValueOnce({ results: [{ id: "sched-1" }] });

    const result = await createUnderstoodSchedule(
      { title: "Standup", date: "2026-04-04", category: "Work" },
      {},
      { scheduleNotion: notion }
    );

    expect(result).toBe("sched-1");
    expect(notion.client.pages.create).not.toHaveBeenCalled();
  });

  it("creates a goal when no duplicate exists", async () => {
    const notion = makeNotion();
    notion.client.databases.query.mockResolvedValueOnce({ results: [] });
    notion.client.pages.create.mockResolvedValueOnce({ id: "goal-1" });

    const result = await createUnderstoodGoal(
      { text: "Ship refactor", column: "this_week", note: "important" },
      {},
      { goalNotion: notion }
    );

    expect(result).toBe("goal-1");
    expect(notion.client.pages.create).toHaveBeenCalledOnce();
  });

  it("queries schedule items by date", async () => {
    const notion = makeNotion();
    notion.client.databases.query.mockResolvedValueOnce({
      results: [{
        id: "sched-1",
        properties: {
          Title: { title: [{ plain_text: "Standup" }] },
          Date: { date: { start: "2026-04-04" } },
          TimeStart: { rich_text: [{ plain_text: "09:00" }] },
          TimeEnd: { rich_text: [{ plain_text: "10:00" }] },
          Category: { select: { name: "Work" } },
          Done: { checkbox: false },
        },
      }],
    });

    const result = await queryUnderstoodSchedule({ date: "2026-04-04" }, { scheduleNotion: notion });

    expect(result).toEqual([{
      id: "sched-1",
      title: "Standup",
      date: "2026-04-04",
      timeStart: "09:00",
      timeEnd: "10:00",
      category: "Work",
      done: false,
    }]);
  });

  it("queries goals by range", async () => {
    const notion = makeNotion();
    notion.client.databases.query.mockResolvedValueOnce({
      results: [{
        id: "goal-1",
        properties: {
          Name: { title: [{ plain_text: "Ship refactor" }] },
          Column: { select: { name: "today" } },
          Done: { checkbox: true },
        },
      }],
    });

    const result = await queryUnderstoodGoals({ range: "today" }, { goalNotion: notion });

    expect(result).toEqual([{
      id: "goal-1",
      text: "Ship refactor",
      column: "today",
      done: true,
    }]);
  });

  it("updates a single matched schedule", async () => {
    const notion = makeNotion();
    const goalNotion = makeNotion();
    notion.client.databases.query.mockResolvedValueOnce({
      results: [{
        id: "sched-1",
        properties: {
          Title: { title: [{ plain_text: "Standup" }] },
          Date: { date: { start: "2026-04-04" } },
          TimeStart: { rich_text: [{ plain_text: "09:00" }] },
          Category: { select: { name: "Work" } },
          Done: { checkbox: false },
        },
      }],
    });
    goalNotion.client.databases.query.mockResolvedValueOnce({ results: [] });

    const result = await handleUnderstoodUpdate({
      search_date: "2026-04-04",
      search_keyword: "Standup",
      changes: { timeStart: "10:00" },
    }, "2026-04-04", { scheduleNotion: notion, goalNotion });

    expect(result.action_taken).toBe("更新");
    expect(result.reply).toContain("timeStart");
    expect(notion.client.pages.update).toHaveBeenCalledOnce();
  });

  it("asks for choice when delete has multiple matches", async () => {
    const notion = makeNotion();
    notion.client.databases.query.mockResolvedValueOnce({
      results: [
        {
          id: "sched-1",
          properties: {
            Title: { title: [{ plain_text: "项目会" }] },
            Date: { date: { start: "2026-04-04" } },
            TimeStart: { rich_text: [{ plain_text: "09:00" }] },
            Category: { select: { name: "Work" } },
            Done: { checkbox: false },
          },
        },
        {
          id: "sched-2",
          properties: {
            Title: { title: [{ plain_text: "项目复盘" }] },
            Date: { date: { start: "2026-04-04" } },
            TimeStart: { rich_text: [{ plain_text: "14:00" }] },
            Category: { select: { name: "Work" } },
            Done: { checkbox: false },
          },
        },
      ],
    });

    const result = await handleUnderstoodDelete({
      search_date: "2026-04-04",
      search_keyword: "项目",
    }, "2026-04-04", { scheduleNotion: notion });

    expect(result.action_taken).toBe("删除-待选择");
    expect(result.reply).toContain("找到 2 个匹配");
    expect(notion.client.pages.update).not.toHaveBeenCalled();
  });

  it("moves a schedule into goals during correction", async () => {
    const scheduleNotion = makeNotion();
    const goalNotion = makeNotion();
    scheduleNotion.client.pages.retrieve.mockResolvedValueOnce({
      properties: {
        Title: { title: [{ plain_text: "和李明开会" }] },
        Date: { date: { start: "2026-04-05" } },
        Notes: { rich_text: [{ plain_text: "三楼会议室" }] },
      },
    });
    goalNotion.client.pages.create.mockResolvedValueOnce({ id: "goal-2" });

    const result = await moveUnderstoodScheduleToGoal("sched-1", { scheduleNotion, goalNotion });

    expect(result.action_taken).toBe("纠正");
    expect(result.pageId).toBe("goal-2");
    expect(goalNotion.client.pages.create).toHaveBeenCalledOnce();
    expect(scheduleNotion.client.pages.update).toHaveBeenCalledWith({ page_id: "sched-1", archived: true });
  });

  it("moves a goal into schedule during correction", async () => {
    const scheduleNotion = makeNotion();
    const goalNotion = makeNotion();
    goalNotion.client.pages.retrieve.mockResolvedValueOnce({
      properties: {
        Name: { title: [{ plain_text: "写报告" }] },
        Column: { select: { name: "tomorrow" } },
        Note: { rich_text: [{ plain_text: "发给老板" }] },
      },
    });
    scheduleNotion.client.pages.create.mockResolvedValueOnce({ id: "sched-9" });

    const result = await moveUnderstoodGoalToSchedule("goal-1", { goalNotion, scheduleNotion });

    expect(result.action_taken).toBe("纠正");
    expect(result.pageId).toBe("sched-9");
    expect(scheduleNotion.client.pages.create).toHaveBeenCalledOnce();
    expect(goalNotion.client.pages.update).toHaveBeenCalledOnce();
  });

  it("handles correction using last assistant memory marker", async () => {
    const scheduleNotion = makeNotion();
    const goalNotion = makeNotion();
    scheduleNotion.client.pages.retrieve.mockResolvedValueOnce({
      properties: {
        Title: { title: [{ plain_text: "客户会" }] },
        Date: { date: { start: "2026-04-04" } },
        Notes: { rich_text: [] },
      },
    });
    goalNotion.client.pages.create.mockResolvedValueOnce({ id: "goal-10" });

    const result = await handleUnderstoodCorrection(
      { correction_type: "reclassify" },
      [{ role: "assistant", content: "已创建\n[page_id:sched-1][type:schedule]" }],
      { scheduleNotion, goalNotion }
    );

    expect(result.action_taken).toBe("纠正");
    expect(result.pageId).toBe("goal-10");
  });
});
