import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { chatCompletion, callLLM, setLLMMeter } from "../app/api/lib/llm.js";
import { chatCompletion as reExported } from "../app/api/lib/knowledge/llm.js";

const MESSAGES = [{ role: "system", content: "s" }, { role: "user", content: "hi" }];
const envelope = (content, model = "gpt-4o-mini") => () => Response.json({ model, choices: [{ finish_reason: "stop", message: { content } }] });
const fail = status => () => new Response("boom", { status });
const seq = (...fns) => { const f = vi.fn(); for (const x of fns) f.mockImplementationOnce(async () => x()); return f; };
beforeEach(() => { vi.unstubAllEnvs(); vi.stubEnv("OPENAI_API_KEY", "sk-test"); vi.stubEnv("DASHSCOPE_API_KEY", "ds-test"); vi.stubEnv("DASHSCOPE_TEXT_API_KEY", ""); vi.stubEnv("GEMINI_API_KEY", ""); });
afterEach(() => { vi.unstubAllGlobals(); setLLMMeter(() => {}); });

describe("chatCompletion adapter", () => {
  it("re-export from knowledge/llm.js is the same function", () => { expect(reExported).toBe(chatCompletion); });
  it("requires a task", async () => { await expect(chatCompletion({ messages: MESSAGES })).rejects.toThrow("LLM_TASK_REQUIRED"); });
  it("uses OpenAI first with response_format for grain", async () => {
    vi.stubGlobal("fetch", seq(envelope('{"grains":[]}')));
    expect(await chatCompletion({ task: "grain", messages: MESSAGES })).toBe('{"grains":[]}');
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(JSON.parse(init.body)).toMatchObject({ model: "gpt-4o-mini", max_tokens: 1500, temperature: 0.2, response_format: { type: "json_object" } });
  });
  it("falls back to DashScope-US qwen-turbo with response_format stripped", async () => {
    vi.stubGlobal("fetch", seq(fail(500), envelope('{"grains":[]}', "qwen-turbo")));
    await chatCompletion({ task: "grain", messages: MESSAGES });
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe("https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("qwen-turbo"); expect(body.response_format).toBeUndefined();
  });
  it("treats an empty completion as failure and falls through", async () => {
    vi.stubGlobal("fetch", seq(envelope(""), envelope("recovered")));
    expect(await chatCompletion({ task: "polish", messages: MESSAGES })).toBe("recovered");
  });
  it("throws a sanitized error when all providers fail", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => fail(503)()));
    await expect(chatCompletion({ task: "briefing", messages: MESSAGES })).rejects.toMatchObject({ code: "LLM_ALL_FAILED", cls: "server_error" });
  });
  it("throws without any API key", async () => {
    vi.stubEnv("OPENAI_API_KEY", ""); vi.stubEnv("DASHSCOPE_API_KEY", "");
    await expect(chatCompletion({ task: "briefing", messages: MESSAGES })).rejects.toMatchObject({ code: "LLM_NOT_CONFIGURED" });
  });
  it("emits one metering event per logical call with task and final provider", async () => {
    const events = []; setLLMMeter(e => events.push(e));
    vi.stubGlobal("fetch", seq(fail(500), envelope('{"grains":[]}', "qwen-turbo")));
    await chatCompletion({ task: "grain", messages: MESSAGES });
    expect(events.map(e => [e.fn, e.task, e.provider, e.ok])).toEqual([["chatCompletion", "grain", "dashscope_us", true]]);
  });
  it("a broken meter never breaks the call", async () => {
    setLLMMeter(() => { throw new Error("meter down"); });
    vi.stubGlobal("fetch", seq(envelope("fine")));
    await expect(chatCompletion({ task: "polish", messages: MESSAGES })).resolves.toBe("fine");
  });
});
describe("callLLM adapter", () => {
  it("requires a task", async () => { await expect(callLLM({ system: "s", user: "u" })).resolves.toMatchObject({ ok: false, error: "LLM_TASK_REQUIRED" }); });
  it("returns refusal without trying another provider", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope("I cannot do that")()));
    expect(await callLLM({ task: "classify", system: "s", user: "u" })).toMatchObject({ ok: false, error: "refusal" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("passes the caller signal through", async () => {
    const c = new AbortController(); c.abort();
    vi.stubGlobal("fetch", vi.fn());
    expect(await callLLM({ task: "understand", system: "s", user: "u", signal: c.signal })).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
  });
});
