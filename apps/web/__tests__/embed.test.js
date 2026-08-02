// embed.js — text → embedding vector via SiliconFlow (OpenAI-compat
// /embeddings, BAAI/bge-m3, 1024-dim). Injectable fetch + fail-safe: any
// failure returns null so grain enrichment never breaks.

import { describe, it, expect, vi } from "vitest";
import { embedText, embedBatch, EMBEDDING_DIM } from "../app/api/lib/knowledge/embed.js";

function fakeFetchOk(vectors) {
  return vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ data: vectors.map((v, i) => ({ embedding: v, index: i })) }),
  });
}

describe("embedText", () => {
  it("posts to the embeddings endpoint with model + input and returns the vector", async () => {
    const vec = Array.from({ length: EMBEDDING_DIM }, (_, i) => i / EMBEDDING_DIM);
    const fetch = fakeFetchOk([vec]);
    const out = await embedText("hello world", { apiKey: "k", fetch, apiUrl: "https://x/v1/embeddings", model: "BAAI/bge-m3" });

    expect(out).toEqual(vec);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://x/v1/embeddings");
    expect(init.headers.Authorization).toBe("Bearer k");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("BAAI/bge-m3");
    expect(body.input).toBe("hello world");
  });

  it("returns null (fail-safe) when no API key is configured", async () => {
    const fetch = vi.fn();
    const out = await embedText("hello", { apiKey: "", fetch, envKey: null });
    expect(out).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns null when the HTTP call is not ok", async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    const out = await embedText("hello", { apiKey: "k", fetch });
    expect(out).toBeNull();
  });

  it("returns null when fetch throws", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("network"));
    const out = await embedText("hello", { apiKey: "k", fetch });
    expect(out).toBeNull();
  });

  it("rejects non-HTTPS provider URLs before sending private text", async () => {
    const fetch = fakeFetchOk([Array(EMBEDDING_DIM).fill(0.1)]);
    const out = await embedText("private text", {
      apiKey: "k",
      fetch,
      apiUrl: "http://provider.example/v1/embeddings",
    });
    expect(out).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects malformed or wrong-dimension provider vectors", async () => {
    expect(await embedText("hello", { apiKey: "k", fetch: fakeFetchOk([[0.1, 0.2]]) })).toBeNull();
    const malformed = Array(EMBEDDING_DIM).fill(0.1);
    malformed[4] = Number.NaN;
    expect(await embedText("hello", { apiKey: "k", fetch: fakeFetchOk([malformed]) })).toBeNull();
  });

  it("returns null for empty input without calling fetch", async () => {
    const fetch = vi.fn();
    const out = await embedText("   ", { apiKey: "k", fetch });
    expect(out).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("embedBatch", () => {
  it("returns one vector per input, preserving order", async () => {
    const vecs = [Array(EMBEDDING_DIM).fill(0.1), Array(EMBEDDING_DIM).fill(0.2)];
    const fetch = fakeFetchOk(vecs);
    const out = await embedBatch(["a", "b"], { apiKey: "k", fetch });
    expect(out).toEqual(vecs);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.input).toEqual(["a", "b"]);
    expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("returns an array of nulls (same length) on failure — never throws", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("down"));
    const out = await embedBatch(["a", "b", "c"], { apiKey: "k", fetch });
    expect(out).toEqual([null, null, null]);
  });

  it("returns [] for an empty batch", async () => {
    const out = await embedBatch([], { apiKey: "k", fetch: vi.fn() });
    expect(out).toEqual([]);
  });
});
