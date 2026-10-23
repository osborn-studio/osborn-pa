// embed.js — text → 1024-dim embedding via OpenAI text-embedding-3-small (knowledge loop item 7).
// The key comes from the LLM settings layer's provider registry; every call writes one usage row
// (task "embed") with tokens and cost. Fail-safe: any failure returns null / nulls.

import { describe, it, expect, vi } from "vitest";
import { embedText, embedBatch, EMBEDDING_DIM, EMBEDDING_MODEL, EMBEDDING_PRICE } from "../app/api/lib/knowledge/embed.js";

const vec = (seed = 0) => Array.from({ length: EMBEDDING_DIM }, (_, i) => (i + seed) / EMBEDDING_DIM);
const response = (data, usage = { prompt_tokens: 12, total_tokens: 12 }) =>
  vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data, model: EMBEDDING_MODEL, usage }) });
const recorder = () => { const rows = []; return { rows, add: row => rows.push(row) }; };

describe("embedText", () => {
  it("posts model, input and 1024 dimensions to OpenAI and records usage", async () => {
    const fetch = response([{ index: 0, embedding: vec() }]);
    const usage = recorder();
    expect(await embedText("事实 fact", { apiKey: "k", fetch, usage })).toEqual(vec());
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/embeddings");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer k");
    expect(JSON.parse(init.body)).toEqual({ model: "text-embedding-3-small", input: "事实 fact", dimensions: 1024, encoding_format: "float" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]).toMatchObject({
      attempt: 0, task: "embed", config_version: 0, provider_id: "openai", model: "text-embedding-3-small",
      response_model: "text-embedding-3-small", ok: true, error_class: null, input_tokens: 12, output_tokens: 0,
      unit_price_input: EMBEDDING_PRICE.input, unit_price_output: 0, price_version: EMBEDDING_PRICE.version,
      cost_micro_cny: Math.round(12 * EMBEDDING_PRICE.input / 1_000_000),
    });
    expect(usage.rows[0].call_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isInteger(usage.rows[0].latency_ms)).toBe(true);
  });

  it("reserves under the same id it records as usage.call_id, so the spend reconciler can join them (W4)", async () => {
    const { __setSpendGateForTests } = await import("../app/api/lib/llm/admission.js");
    const { unlimitedSpendGate } = await import("./setup/spend-double.js");
    const reserved = [];
    __setSpendGateForTests({ reserve: async args => { reserved.push(args); return { reservationId: "r", remaining: 1, db: "db" }; }, settle: async () => {}, release: async () => {} });
    try {
      const usage = recorder();
      await embedText("x", { apiKey: "k", fetch: response([{ index: 0, embedding: vec() }]), usage, userId: "10000000-0000-4000-8000-00000000000a" });
      expect(reserved).toHaveLength(1);
      expect(reserved[0]).toMatchObject({ meter: "embedding", attemptNo: 1 });
      expect(usage.rows[0].attempt).toBe(0);
      expect(usage.rows[0].call_id).toBe(reserved[0].requestId);
      // failed attempts keep the same pairing
      const failed = recorder();
      await embedText("x", { apiKey: "k", fetch: vi.fn().mockResolvedValue({ ok: false, status: 500 }), usage: failed, userId: "10000000-0000-4000-8000-00000000000a" });
      expect(failed.rows[0].call_id).toBe(reserved[1].requestId);
    } finally { __setSpendGateForTests(unlimitedSpendGate()); }
  });

  it("uses the OpenAI key from the provider registry by default", async () => {
    const before = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "registry-key";
    try {
      const fetch = response([{ index: 0, embedding: vec() }]);
      await embedText("x", { fetch, usage: recorder() });
      expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer registry-key");
    } finally {
      if (before === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before;
    }
  });

  it("returns null without a key, without calling or recording", async () => {
    const fetch = vi.fn(), usage = recorder();
    expect(await embedText("hello", { apiKey: "", fetch, usage })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(usage.rows).toEqual([]);
  });

  it("returns null and records a failed attempt on HTTP errors, network errors and bad vectors", async () => {
    const usage = recorder();
    expect(await embedText("x", { apiKey: "k", usage, fetch: vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({}) }) })).toBeNull();
    expect(await embedText("x", { apiKey: "k", usage, fetch: vi.fn().mockRejectedValue(new Error("down")) })).toBeNull();
    expect(await embedText("x", { apiKey: "k", usage, fetch: response([{ index: 0, embedding: vec().slice(1) }]) })).toBeNull();
    expect(await embedText("x", { apiKey: "k", usage, fetch: response([{ index: 0, embedding: [...vec().slice(1), Number.NaN] }]) })).toBeNull();
    expect(usage.rows.map(r => [r.ok, r.error_class])).toEqual([[false, "rate_limited"], [false, "network"], [false, "invalid_output"], [false, "invalid_output"]]);
    expect(usage.rows.every(r => r.cost_micro_cny === null || r.cost_micro_cny >= 0)).toBe(true);
  });

  it("ignores blank input", async () => {
    const fetch = vi.fn();
    expect(await embedText("  ", { apiKey: "k", fetch, usage: recorder() })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("combines the caller's signal with its own timeout", async () => {
    const caller = new AbortController();
    caller.abort();
    const fetch = vi.fn(async (_url, init) => { if (init.signal.aborted) throw new DOMException("aborted", "AbortError"); return { ok: true }; });
    const usage = recorder();
    expect(await embedText("x", { apiKey: "k", fetch, usage, signal: caller.signal })).toBeNull();
    expect(usage.rows[0].error_class).toBe("aborted");
  });
});

describe("embedBatch", () => {
  it("maps vectors back by index even when the provider reorders them", async () => {
    const fetch = response([{ index: 1, embedding: vec(1) }, { index: 0, embedding: vec(0) }]);
    expect(await embedBatch(["a", "b"], { apiKey: "k", fetch, usage: recorder() })).toEqual([vec(0), vec(1)]);
    expect(JSON.parse(fetch.mock.calls[0][1].body).input).toEqual(["a", "b"]);
  });

  it("rejects the whole response on missing, duplicate or out-of-range indices", async () => {
    for (const data of [
      [{ index: 0, embedding: vec() }],
      [{ index: 0, embedding: vec() }, { index: 0, embedding: vec() }],
      [{ index: 0, embedding: vec() }, { index: 2, embedding: vec() }],
      [{ embedding: vec() }, { embedding: vec() }],
      [{ index: 0, embedding: vec() }, { index: 1, embedding: vec().slice(2) }],
    ]) {
      const usage = recorder();
      expect(await embedBatch(["a", "b"], { apiKey: "k", fetch: response(data), usage })).toEqual([null, null]);
      expect(usage.rows[0]).toMatchObject({ ok: false, error_class: "invalid_output" });
    }
  });

  it("returns [] for no input and nulls when unavailable", async () => {
    expect(await embedBatch([], { apiKey: "k", fetch: vi.fn(), usage: recorder() })).toEqual([]);
    expect(await embedBatch(["a"], { apiKey: "", fetch: vi.fn(), usage: recorder() })).toEqual([null]);
  });
});
