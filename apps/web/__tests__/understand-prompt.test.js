import { buildUnderstandSystemPrompt } from "@osborn-pa/prompt-kit";

describe("understand prompt", () => {
  it("includes the provided date and day label", () => {
    const prompt = buildUnderstandSystemPrompt("2026-04-04");

    expect(prompt).toContain("2026-04-04");
    expect(prompt).toMatch(/星期[日一二三四五六]/);
  });

  it("includes health rules and classification schema", () => {
    const prompt = buildUnderstandSystemPrompt("2026-04-06");

    expect(prompt).toContain("用户生活节奏");
    expect(prompt).toContain('"type": "schedule" | "goal" | "update" | "delete" | "query" | "correction" | "unknown"');
  });

  it("includes day-specific reminders when available", () => {
    const prompt = buildUnderstandSystemPrompt("2026-04-07");

    expect(prompt).toContain("羽毛球日");
    expect(prompt).toContain("今日提醒");
  });
});
