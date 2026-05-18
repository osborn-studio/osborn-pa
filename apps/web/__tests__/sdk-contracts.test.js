import {
  createLifeLinkPayload,
  createGoalPatchPayload,
  createGoalPayload,
  createInboxGoalPayload,
  createKnowledgeSavePayload,
  createSchedulePatchPayload,
  createSchedulePayload,
  createUnderstandRequestPayload,
  createUnderstandResponsePayload,
} from "@osborn-pa/sdk";

describe("shared sdk contracts", () => {
  it("normalizes knowledge-save url payload", () => {
    const payload = createKnowledgeSavePayload({
      type: "url",
      content: " https://example.com/article ",
      channel: "telegram",
      extracted: {
        title: " Example ",
        content: " Body ",
      },
    });

    expect(payload).toEqual({
      type: "url",
      content: "https://example.com/article",
      channel: "telegram",
      // 2026-05-17 (design doc 33) — strategy defaults to "auto" for
      // back-compat with all legacy callers.
      strategy: "auto",
      extracted: {
        title: "Example",
        content: "Body",
      },
    });
  });

  it("normalizes legacy knowledge channel aliases", () => {
    const payload = createKnowledgeSavePayload({
      type: "url",
      content: "https://example.com",
      channel: "chrome-clipper",
    });

    expect(payload.channel).toBe("chrome_clipper");
  });

  it("applies defaults for inbox goal payload", () => {
    const payload = createInboxGoalPayload({
      text: "  finish report  ",
    });

    expect(payload).toEqual({
      text: "finish report",
      column: "today",
      source: "telegram",
    });
  });

  it("rejects invalid goal horizon", () => {
    expect(() => createInboxGoalPayload({
      text: "finish report",
      column: "someday",
    })).toThrow(/column must be one of/);
  });

  it("builds canonical goal payload", () => {
    const payload = createGoalPayload({
      text: "  finish report ",
      column: "this_week",
      source: "manual",
      note: " urgent ",
    });

    expect(payload).toEqual({
      text: "finish report",
      column: "this_week",
      source: "manual",
      note: "urgent",
      status: "todo",
    });
  });

  it("builds sparse goal patch payload", () => {
    const payload = createGoalPatchPayload({
      done: true,
      note: " updated ",
    });

    expect(payload).toEqual({
      done: true,
      note: "updated",
    });
  });

  it("builds canonical schedule payload", () => {
    const payload = createSchedulePayload({
      title: "  client meeting ",
      date: "2026-04-04",
      timeStart: "15:00",
      category: "work",
      notes: " bring deck ",
    });

    expect(payload).toEqual({
      title: "client meeting",
      date: "2026-04-04",
      timeStart: "15:00",
      category: "work",
      notes: "bring deck",
    });
  });

  it("rejects invalid schedule category", () => {
    expect(() => createSchedulePayload({
      title: "meeting",
      date: "2026-04-04",
      category: "office",
    })).toThrow(/category must be one of/);
  });

  it("builds sparse schedule patch payload", () => {
    const payload = createSchedulePatchPayload({
      category: "family",
      done: true,
    });

    expect(payload).toEqual({
      category: "family",
      done: true,
    });
  });

  it("normalizes life goal schedule link payload defaults", () => {
    const payload = createLifeLinkPayload({
      operation: " link_goal_to_event ",
      goal_id: " goal_uuid ",
      event: {
        date: " 2026-04-27 ",
        time_start: " 14:00 ",
        time_end: " 15:00 ",
      },
    });

    expect(payload).toEqual({
      source: "web",
      operation: "link_goal_to_event",
      goal_id: "goal_uuid",
      event: {
        date: "2026-04-27",
        time_start: "14:00",
        time_end: "15:00",
        timezone: "Asia/Shanghai",
      },
      sync_completion: true,
    });
  });

  it("rejects missing required life link fields", () => {
    expect(() => createLifeLinkPayload({
      goal_id: "goal_uuid",
      event: { date: "2026-04-27" },
    })).toThrow(/operation must be a non-empty string/);

    expect(() => createLifeLinkPayload({
      operation: "link_goal_to_event",
      event: { date: "2026-04-27" },
    })).toThrow(/goal_id must be a non-empty string/);

    expect(() => createLifeLinkPayload({
      operation: "link_goal_to_event",
      goal_id: "goal_uuid",
      event: {},
    })).toThrow(/event.date must be a non-empty string/);
  });

  it("builds canonical understand request payload", () => {
    const payload = createUnderstandRequestPayload({
      input: "  明天下午三点开会 ",
      input_type: " text ",
      context: { chat_id: "telegram:123" },
      dry_run: true,
    });

    expect(payload).toEqual({
      input: "明天下午三点开会",
      input_type: "text",
      context: { chat_id: "telegram:123" },
      dry_run: true,
    });
  });

  it("builds canonical understand response payload", () => {
    const payload = createUnderstandResponsePayload({
      status: "success",
      action_taken: "创建日程",
      summary: " 已安排 ",
      reply_text: " 已安排 ",
      details: {
        type: "schedule",
        title: "会议",
      },
      page_id: " page-1 ",
    });

    expect(payload).toEqual({
      status: "success",
      action_taken: "创建日程",
      summary: "已安排",
      reply_text: "已安排",
      details: {
        type: "schedule",
        title: "会议",
      },
      page_id: "page-1",
    });
  });

  it("rejects invalid understand action type", () => {
    expect(() => createUnderstandResponsePayload({
      status: "success",
      action_taken: "创建提醒",
      summary: "ok",
      reply_text: "ok",
      details: { type: "schedule" },
    })).toThrow(/action_taken must be one of/);
  });
});
