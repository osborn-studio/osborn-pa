import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSupabase, enqueue } = vi.hoisted(() => ({
  getSupabase: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getSupabase,
  enqueue,
  applyReadScope: (q) => q,
}));

import {
  POST,
  createTranslationBatches,
  parseNumberedTranslations,
} from "../app/api/knowledge-translate/route.js";

function makeSupabase(article) {
  const selectSingle = vi.fn().mockResolvedValue({ data: article, error: null });
  const selectEq = vi.fn(() => ({ single: selectSingle }));
  const select = vi.fn(() => ({ eq: selectEq }));

  const updateEq = vi.fn().mockResolvedValue({ data: null, error: null });
  const update = vi.fn(() => ({ eq: updateEq }));

  return {
    from: vi.fn(() => ({
      select,
      update,
    })),
    updateEq,
    selectSingle,
  };
}

function sseResponse(text) {
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
  return new Response(payload, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function buildNumberedTranslation(start, count) {
  return Array.from({ length: count }, (_, i) => `[${i}] 翻译段落 ${start + i + 1}`).join("\n\n");
}

describe("knowledge translate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("INTEGRATION_TOKEN", "test-token");
    vi.stubEnv("OPENAI_API_KEY", "openai-test");
  });

  it("splits long translations into multiple 25-paragraph batches", () => {
    const blocks = Array.from({ length: 53 }, (_, idx) => ({ idx, text: `Paragraph ${idx + 1}` }));
    const batches = createTranslationBatches(blocks, 25);

    expect(batches).toHaveLength(3);
    expect(batches[0].batch).toHaveLength(25);
    expect(batches[1].batch).toHaveLength(25);
    expect(batches[2].batch).toHaveLength(3);
    expect(batches[2].numbered).toContain("[2] Paragraph 53");
  });

  it("parses numbered translation output reliably", () => {
    const parsed = parseNumberedTranslations("[0] 第一段\n\n[1] 第二段\n\n[2] 第三段", 3);
    expect(parsed).toEqual(["第一段", "第二段", "第三段"]);
  });

  it("translates every paragraph of a long article instead of truncating after 25", async () => {
    const paragraphs = Array.from({ length: 30 }, (_, idx) => `Paragraph ${idx + 1} original text with enough words.`);
    const article = {
      id: "article-1",
      title: "Long English Article",
      url: "https://example.com/article",
      content: paragraphs.join("\n\n"),
      tags: ["AI"],
      channel: "reader",
      obsidian_path: "05-knowledge",
      summary: "summary",
    };
    const sb = makeSupabase(article);
    getSupabase.mockReturnValue(sb);

    const mockFetch = vi.fn()
      .mockResolvedValueOnce(sseResponse(buildNumberedTranslation(0, 25)))
      .mockResolvedValueOnce(sseResponse(buildNumberedTranslation(25, 5)));
    vi.stubGlobal("fetch", mockFetch);

    const request = new Request("http://localhost/api/knowledge-translate", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: article.id }),
    });

    const response = await POST(request);
    const body = await response.text();
    const dataLines = body
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice(6))
      .filter((line) => line !== "[DONE]")
      .map((line) => JSON.parse(line));
    const finalEvent = dataLines.find((event) => event.ok);

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(finalEvent.ok).toBe(true);
    expect(finalEvent.content).toContain("Paragraph 1 original text");
    expect(finalEvent.content).toContain("翻译段落 1");
    expect(finalEvent.content).toContain("Paragraph 30 original text");
    expect(finalEvent.content).toContain("翻译段落 30");
    expect(finalEvent.content).not.toContain("仅翻译了前 25 段");
    expect(sb.updateEq).toHaveBeenCalledOnce();
    expect(enqueue).toHaveBeenCalledOnce();
  });
});
