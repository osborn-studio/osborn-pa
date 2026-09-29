// __tests__/knowledge-classify.test.js — Classification tests (CL-01 to CL-05)
import { classifyContent, generateTitle } from "../app/api/lib/knowledge/classify.js";

// Mock the LLM module
vi.mock("../app/api/lib/llm.js", () => ({
  callLLM: vi.fn(),
  extractJSON: vi.fn(),
}));

import { callLLM, extractJSON } from "../app/api/lib/llm.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("classifyContent", () => {
  it("CL-01: classifies investment article → 05-knowledge with 投资 tag", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      raw: '{"folder":"05-knowledge","tags":["AI","投资","技术趋势"],"one_line_summary":"AI投资趋势"}',
    });
    extractJSON.mockReturnValueOnce({
      folder: "05-knowledge",
      tags: ["AI", "投资", "技术趋势"],
      one_line_summary: "AI投资趋势",
    });

    const result = await classifyContent({
      title: "AI投资策略解析",
      content: "随着人工智能技术的快速发展...",
    });

    expect(result.folder).toBe("05-knowledge");
    expect(result.tags).toContain("投资");
    expect(result.one_line_summary).toBeTruthy();
  });

  it("CL-02: classifies 青绿简 content → 03-projects/qinglvjian", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      raw: '{"folder":"03-projects/qinglvjian","tags":["度假村","运营"],"one_line_summary":"青绿简运营模式"}',
    });
    extractJSON.mockReturnValueOnce({
      folder: "03-projects/qinglvjian",
      tags: ["度假村", "运营"],
      one_line_summary: "青绿简运营模式",
    });

    const result = await classifyContent({
      title: "青绿简度假村运营",
      content: "青绿简度假村的运营策略...",
    });

    expect(result.folder).toBe("03-projects/qinglvjian");
  });

  it("CL-03: classifies tech article → 05-knowledge with 技术 tag", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      raw: '{"folder":"05-knowledge","tags":["技术","React","前端"],"one_line_summary":"React最佳实践"}',
    });
    extractJSON.mockReturnValueOnce({
      folder: "05-knowledge",
      tags: ["技术", "React", "前端"],
      one_line_summary: "React最佳实践",
    });

    const result = await classifyContent({
      title: "React Best Practices",
      content: "This article covers React patterns...",
    });

    expect(result.folder).toBe("05-knowledge");
    expect(result.tags).toContain("技术");
  });

  it("CL-04: unclassifiable → 00-inbox", async () => {
    callLLM.mockResolvedValueOnce({
      ok: true,
      raw: '{"folder":"00-inbox","tags":[],"one_line_summary":"杂项内容"}',
    });
    extractJSON.mockReturnValueOnce({
      folder: "00-inbox",
      tags: [],
      one_line_summary: "杂项内容",
    });

    const result = await classifyContent({
      title: "随机内容",
      content: "...",
    });

    expect(result.folder).toBe("00-inbox");
  });

  it("CL-05: LLM failure → defaults to 00-inbox", async () => {
    callLLM.mockResolvedValueOnce({ ok: false, error: "All providers failed" });

    const result = await classifyContent({
      title: "测试文章",
      content: "测试内容",
    });

    expect(result.folder).toBe("00-inbox");
    expect(result.tags).toEqual([]);
    expect(result.one_line_summary).toBe("测试文章");
  });
});

describe("generateTitle", () => {
  it("generates title from text via LLM", async () => {
    callLLM.mockResolvedValueOnce({ ok: true, raw: "AI医疗应用" });

    const title = await generateTitle("人工智能在医疗领域有很多应用...");
    expect(title).toBe("AI医疗应用");
  });

  it("falls back to first 20 chars on LLM failure", async () => {
    callLLM.mockResolvedValueOnce({ ok: false, error: "fail" });

    const title = await generateTitle("这是一段很长的文字内容，用来测试标题生成的降级逻辑");
    expect(title).toContain("这是一段很长的文字内容");
    expect(title).toContain("...");
  });
});

describe("task binding (PA configurable LLM, L2)", () => {
  it("classifyContent uses the classify task and forwards the signal", async () => {
    const signal = new AbortController().signal;
    callLLM.mockResolvedValueOnce({ ok: true, raw: '{"folder":"05-knowledge","tags":[],"one_line_summary":"s"}' });
    await classifyContent({ title: "t", content: "c" }, { signal });
    expect(callLLM.mock.calls.at(-1)[0]).toMatchObject({ task: "classify", signal });
  });
  it("generateTitle uses the title task and accepts plain-text output", async () => {
    callLLM.mockResolvedValueOnce({ ok: true, raw: "周报计划" });
    expect(await generateTitle("本周计划写周报", { signal: undefined })).toBe("周报计划");
    expect(callLLM.mock.calls.at(-1)[0]).toMatchObject({ task: "title" });
  });
});
