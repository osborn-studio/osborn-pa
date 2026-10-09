// __tests__/understand.test.js — 理解引擎单元测试（mock LLM + Notion）
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock 所有外部依赖
vi.mock("../app/api/lib/llm", () => ({
  callLLM: vi.fn(),
}));
vi.mock("../app/api/lib/memory", () => ({
  getMemory: vi.fn().mockResolvedValue([]),
  appendMemory: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@notionhq/client", () => {
  return {
    Client: class MockClient {
      constructor() {
        this.pages = {
          create: vi.fn().mockResolvedValue({ id: "page-123", properties: {}, created_time: "2026-03-24" }),
          update: vi.fn().mockResolvedValue({ id: "page-123", properties: {} }),
        };
        this.databases = {
          query: vi.fn().mockResolvedValue({ results: [] }),
          retrieve: vi.fn().mockResolvedValue({ properties: {} }),
        };
      }
    },
  };
});

// Mock 环境变量
vi.stubEnv("INTEGRATION_TOKEN", "test-token");
vi.stubEnv("NOTION_TOKEN", "ntn_test");
vi.stubEnv("NOTION_SCHEDULE_DATABASE_ID", "sched-db-id");
vi.stubEnv("NOTION_GOALS_DATABASE_ID", "goals-db-id");
vi.stubEnv("OPENAI_API_KEY", "sk-test");

import { POST } from "../app/api/understand/route";
import { callLLM } from "../app/api/lib/llm";

function makeRequest(body, token = "test-token") {
  return new Request("http://localhost:3000/api/understand", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/understand", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("401 无认证", async () => {
    const res = await POST(makeRequest({ input: "test" }, "wrong-token"));
    expect(res.status).toBe(401);
  });

  it("400 空输入", async () => {
    const res = await POST(makeRequest({ input: "" }));
    expect(res.status).toBe(400);
  });

  it("额度用尽：明确告知，不降级为 unknown（second-user design §3.5）", async () => {
    callLLM.mockResolvedValueOnce({ ok: false, error: "SPEND_LIMIT" });
    const res = await POST(makeRequest({ input: "明天下午三点和李明开会" }));
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json).toMatchObject({ status: "error", error: "SPEND_LIMIT", reply_text: "今日额度已用完，明天再试。" });
    callLLM.mockResolvedValueOnce({ ok: false, error: "SPEND_LIMIT_MISSING" });
    expect((await POST(makeRequest({ input: "加个目标" }))).status).toBe(403);
  });

  it("创建日程", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      data: {
        type: "schedule",
        data: { title: "和李明开会", date: "2026-03-25", timeStart: "15:00", category: "Work" },
      },
    });

    const res = await POST(makeRequest({ input: "明天下午三点和李明开会" }));
    const json = await res.json();
    expect(json.status).toBe("success");
    expect(json.action_taken).toBe("创建日程");
    expect(json.details.type).toBe("schedule");
    expect(json.details.timeEnd).toBe("16:00"); // 规则引擎默认 +1h
  });

  it("创建目标", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      data: {
        type: "goal",
        data: { text: "把报告写完", column: "this_week" },
      },
    });

    const res = await POST(makeRequest({ input: "这周要把报告写完" }));
    const json = await res.json();
    expect(json.status).toBe("success");
    expect(json.action_taken).toBe("创建目标");
    expect(json.details.column).toBe("this_week");
  });

  it("unknown 类型友好提示", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      data: {
        type: "unknown",
        data: { message: "请说明你想安排什么？" },
      },
    });

    const res = await POST(makeRequest({ input: "嗯..." }));
    const json = await res.json();
    expect(json.status).toBe("success");
    expect(json.reply_text).toContain("请说明");
  });

  it("LLM 失败降级为 unknown（不返回 500）", async () => {
    callLLM.mockResolvedValueOnce({ ok: false, error: "LLM 调用超时" });

    const res = await POST(makeRequest({ input: "test" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("success");
    expect(json.details.type).toBe("unknown");
    expect(json.reply_text).toContain("具体");
  });

  it("LLM refusal 降级为 unknown", async () => {
    callLLM.mockResolvedValueOnce({ ok: false, error: "refusal", raw: "I cannot help" });

    const res = await POST(makeRequest({ input: "test" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.details.type).toBe("unknown");
    expect(json.reply_text).toContain("换个方式描述");
  });

  it("规则引擎: 默认 column 校验", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      data: {
        type: "goal",
        data: { text: "测试", column: "invalid_column" },
      },
    });

    const res = await POST(makeRequest({ input: "test" }));
    const json = await res.json();
    expect(json.details.column).toBe("today"); // fallback
  });

  it("规则引擎: category 推断", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      data: {
        type: "schedule",
        data: { title: "和妈妈吃饭", date: "2026-03-25", timeStart: "18:00" },
      },
    });

    const res = await POST(makeRequest({ input: "明天晚上和妈妈吃饭" }));
    const json = await res.json();
    expect(json.details.category).toBe("Family");
  });
});

describe("task binding (PA configurable LLM, L2)", () => {
  it("classification uses the understand task with the request signal and one usage recorder", async () => {
    callLLM.mockResolvedValueOnce({ ok: true, data: { type: "schedule", data: { title: "开会", date: "2026-03-25", timeStart: "15:00", category: "Work" } } });
    const req = makeRequest({ input: "明天下午三点开会" });
    await POST(req);
    const args = callLLM.mock.calls[0][0];
    expect(args).toMatchObject({ task: "understand", signal: req.signal });
    expect(typeof args.usage?.add).toBe("function");
  });
});
