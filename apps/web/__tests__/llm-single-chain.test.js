// __tests__/llm-single-chain.test.js
// Blueprint v2 PR7 — chatCompletion moved from knowledge/llm.js into the
// single provider chain in lib/llm.js. These tests pin the migrated
// semantics: OpenAI first, DashScope-US fallback with response_format
// stripped, raw-string return, loud failure without keys — plus the new
// metering hook.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { chatCompletion, setLLMMeter } from "../app/api/lib/llm.js";
import { chatCompletion as reExported } from "../app/api/lib/knowledge/llm.js";

const MESSAGES = [{ role: "user", content: "hi" }];

function okResponse(content) {
  return {
    ok: true,
    json: () => Promise.resolve({ choices: [{ message: { content } }] }),
  };
}

function errResponse(status) {
  return { ok: false, status, text: () => Promise.resolve("boom") };
}

let fetchMock;

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("OPENAI_API_KEY", "sk-test");
  vi.stubEnv("DASHSCOPE_API_KEY", "ds-test");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setLLMMeter(() => {});
});

describe("chatCompletion — single chain", () => {
  it("re-export from knowledge/llm.js is the same function", () => {
    expect(reExported).toBe(chatCompletion);
  });

  it("uses OpenAI first and passes response_format through", async () => {
    fetchMock.mockResolvedValueOnce(okResponse('{"a":1}'));
    const out = await chatCompletion({
      messages: MESSAGES,
      response_format: { type: "json_object" },
    });
    expect(out).toBe('{"a":1}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("gpt-4o-mini");
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("falls back to DashScope-US with response_format stripped", async () => {
    fetchMock
      .mockResolvedValueOnce(errResponse(500))
      .mockResolvedValueOnce(okResponse("fallback text"));
    const out = await chatCompletion({
      messages: MESSAGES,
      response_format: { type: "json_object" },
    });
    expect(out).toBe("fallback text");
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("qwen3-asr-flash-us");
    expect(body.response_format).toBeUndefined();
  });

  it("treats an empty completion as failure and falls through", async () => {
    fetchMock
      .mockResolvedValueOnce(okResponse(""))
      .mockResolvedValueOnce(okResponse("recovered"));
    const out = await chatCompletion({ messages: MESSAGES });
    expect(out).toBe("recovered");
  });

  it("throws when both providers fail", async () => {
    fetchMock.mockResolvedValue(errResponse(503));
    await expect(chatCompletion({ messages: MESSAGES })).rejects.toThrow(/503/);
  });

  it("throws without any API key", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("DASHSCOPE_API_KEY", "");
    await expect(chatCompletion({ messages: MESSAGES })).rejects.toThrow(/No LLM API key/);
  });

  it("emits metering events per provider attempt", async () => {
    const events = [];
    setLLMMeter((e) => events.push(e));
    fetchMock
      .mockResolvedValueOnce(errResponse(500))
      .mockResolvedValueOnce(okResponse("ok"));
    await chatCompletion({ messages: MESSAGES });
    expect(events.map((e) => [e.fn, e.provider, e.ok])).toEqual([
      ["chatCompletion", "openai", false],
      ["chatCompletion", "qwen", true],
    ]);
    expect(typeof events[0].ms).toBe("number");
  });

  it("a broken meter never breaks the call", async () => {
    setLLMMeter(() => { throw new Error("meter down"); });
    fetchMock.mockResolvedValueOnce(okResponse("fine"));
    await expect(chatCompletion({ messages: MESSAGES })).resolves.toBe("fine");
  });
});
