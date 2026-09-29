import { buildUnderstandReply, postProcessUnderstoodResult, semanticMatchCandidates } from "@osborn-pa/prompt-kit";

describe("understand rules", () => {
  it("fills default schedule fields and enriches category", () => {
    const result = postProcessUnderstoodResult({
      type: "schedule",
      data: {
        title: "和妈妈吃饭",
        timeStart: "18:00",
      },
    }, "2026-04-04");

    expect(result.data.date).toBe("2026-04-04");
    expect(result.data.timeEnd).toBe("19:00");
    expect(result.data.category).toBe("Family");
  });

  it("normalizes invalid goal column", () => {
    const result = postProcessUnderstoodResult({
      type: "goal",
      data: {
        text: "把报告写完",
        column: "someday",
      },
    }, "2026-04-04");

    expect(result.data.column).toBe("today");
  });

  it("builds query reply with schedule lines", () => {
    const reply = buildUnderstandReply("query", { date: "2026-04-04" }, {
      schedules: [
        { title: "Standup", timeStart: "09:00", timeEnd: "09:30", done: false },
      ],
    });

    expect(reply).toContain("2026-04-04");
    expect(reply).toContain("Standup");
    expect(reply).toContain("09:00");
  });

  it("returns semantic match candidate from llm index", async () => {
    const candidate = await semanticMatchCandidates("项目", [
      { title: "项目会" },
      { title: "家庭晚餐" },
    ], {
      callLLM: vi.fn().mockResolvedValue({ ok: true, raw: "1" }),
    });

    expect(candidate).toEqual({ title: "项目会" });
  });
});

describe("semantic match task binding", () => {
  it("uses the understand_match task", async () => {
    const callLLM = vi.fn().mockResolvedValue({ ok: true, raw: "1" });
    await semanticMatchCandidates("项目", [{ title: "项目会" }], { callLLM });
    expect(callLLM.mock.calls[0][0]).toMatchObject({ task: "understand_match" });
  });
});
