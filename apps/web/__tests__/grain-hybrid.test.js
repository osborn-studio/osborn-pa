// Hybrid retrieval: lexical (search_grains) + vector (search_grains_vector)
// fused via Reciprocal Rank Fusion. Fake client dispatches by RPC name; embed
// is injected.

import { describe, it, expect, beforeEach, vi } from "vitest";

const state = vi.hoisted(() => ({ calls: [], results: {} }));

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getServiceSupabase: () => ({
    rpc: (name, params) => {
      state.calls.push({ name, params });
      return Promise.resolve(state.results[name] || { data: [], error: null });
    },
  }),
}));

import { reciprocalRankFusion, searchGrainsVector, searchGrainsHybrid } from "../app/api/lib/knowledge/search.js";

const lexRow = (id, rank) => ({ grain_id: id, content_item_id: "ci", ordinal: 0, kind: "data", text: id, quote: null, rank, item_title: "t", item_url: null, canonical_id: "c" });
const vecRow = (id, distance) => ({ grain_id: id, content_item_id: "ci", ordinal: 0, kind: "data", text: id, quote: null, distance, item_title: "t", item_url: null, canonical_id: "c" });

beforeEach(() => {
  state.calls = [];
  state.results = {};
});

describe("reciprocalRankFusion", () => {
  it("ranks an item appearing in BOTH lists above items in only one", () => {
    const lexical = [{ grainId: "a" }, { grainId: "b" }];
    const vector = [{ grainId: "b" }, { grainId: "c" }];
    const fused = reciprocalRankFusion([lexical, vector], { k: 60 });
    expect(fused[0].id).toBe("b"); // in both → highest summed score
    expect(fused.map((f) => f.id).sort()).toEqual(["a", "b", "c"]);
  });

  it("returns [] for no lists / all empty", () => {
    expect(reciprocalRankFusion([], {})).toEqual([]);
    expect(reciprocalRankFusion([[], []], {})).toEqual([]);
  });
});

describe("searchGrainsVector", () => {
  it("embeds the query and calls search_grains_vector with the vector as text", async () => {
    state.results["search_grains_vector"] = { data: [vecRow("g1", 0.12)], error: null };
    const embed = vi.fn().mockResolvedValue([0.1, 0.2, 0.3]);
    const out = await searchGrainsVector("query text", { userId: "u9" }, { limit: 5, embed });

    expect(embed).toHaveBeenCalledWith("query text", { userId: "u9" });   // the searcher pays for the query embedding
    const call = state.calls.find((c) => c.name === "search_grains_vector");
    expect(call.params.p_user_id).toBe("u9");
    expect(call.params.p_embedding).toBe("[0.1,0.2,0.3]"); // pgvector text literal
    expect(call.params.p_limit).toBe(5);
    expect(out.hits[0].grainId).toBe("g1");
    expect(out.hits[0].distance).toBe(0.12);
  });

  it("returns empty hits when embedding is unavailable (no key) — never calls the RPC", async () => {
    const embed = vi.fn().mockResolvedValue(null);
    const out = await searchGrainsVector("q", { userId: "u9" }, { embed });
    expect(out.hits).toEqual([]);
    expect(state.calls).toHaveLength(0);
  });
});

describe("searchGrainsHybrid", () => {
  it("fuses lexical + vector; an item in both ranks first", async () => {
    state.results["search_grains"] = { data: [lexRow("a", 0.9), lexRow("b", 0.5)], error: null };
    state.results["search_grains_vector"] = { data: [vecRow("b", 0.05), vecRow("c", 0.4)], error: null };
    const embed = vi.fn().mockResolvedValue([0.1, 0.2]);

    const out = await searchGrainsHybrid("q", { userId: "u9" }, { limit: 10, embed });

    expect(out.mode).toBe("hybrid");
    expect(out.hits[0].grainId).toBe("b"); // present in both lists
    expect(out.hits.map((h) => h.grainId).sort()).toEqual(["a", "b", "c"]);
    // fused hits still carry citation provenance
    expect(out.hits[0].item.canonicalId).toBe("c");
  });

  it("falls back to lexical-only when embedding is unavailable", async () => {
    state.results["search_grains"] = { data: [lexRow("a", 0.9)], error: null };
    const embed = vi.fn().mockResolvedValue(null);

    const out = await searchGrainsHybrid("q", { userId: "u9" }, { embed });

    expect(out.mode).toBe("lexical");
    expect(out.hits.map((h) => h.grainId)).toEqual(["a"]);
    expect(state.calls.some((c) => c.name === "search_grains_vector")).toBe(false);
  });
});
