// search.js — lexical grain search via the search_grains RPC. Tested against a
// fake supabase client that models .rpc(name, params).

import { describe, it, expect, beforeEach, vi } from "vitest";

const state = vi.hoisted(() => ({ rpcCalls: [], rpcResult: { data: [], error: null } }));

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getServiceSupabase: () => ({
    rpc: (name, params) => {
      state.rpcCalls.push({ name, params });
      return Promise.resolve(state.rpcResult);
    },
  }),
}));

import { searchGrains } from "../app/api/lib/knowledge/search.js";

beforeEach(() => {
  state.rpcCalls = [];
  state.rpcResult = { data: [], error: null };
});

describe("searchGrains", () => {
  it("calls search_grains with the scoped user, trimmed query, and limit", async () => {
    state.rpcResult = {
      data: [
        { grain_id: "g1", content_item_id: "ci1", ordinal: 2, kind: "data", text: "Capex $310B", quote: "$310B", rank: 0.9, item_title: "nvda thesis", item_url: "https://e.com/x", canonical_id: "canon-1" },
      ],
      error: null,
    };
    const out = await searchGrains("  capex power  ", { userId: "user-9" }, { limit: 5 });

    const call = state.rpcCalls[0];
    expect(call.name).toBe("search_grains");
    expect(call.params).toEqual({ p_user_id: "user-9", p_query: "capex power", p_limit: 5 });

    expect(out.query).toBe("capex power");
    expect(out.hits).toHaveLength(1);
    expect(out.hits[0]).toEqual({
      grainId: "g1",
      contentItemId: "ci1",
      ordinal: 2,
      kind: "data",
      text: "Capex $310B",
      quote: "$310B",
      rank: 0.9,
      item: { title: "nvda thesis", url: "https://e.com/x", canonicalId: "canon-1" },
    });
  });

  it("returns empty hits for a blank query without calling the RPC", async () => {
    const out = await searchGrains("   ", { userId: "user-9" });
    expect(out.hits).toEqual([]);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("returns empty hits (RLS-safe) when no user is in scope", async () => {
    const out = await searchGrains("capex", {});
    expect(out.hits).toEqual([]);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("defaults the limit to 10 when not specified", async () => {
    await searchGrains("x", { userId: "user-9" });
    expect(state.rpcCalls[0].params.p_limit).toBe(10);
  });

  it("propagates a null quote as undefined in the hit shape", async () => {
    state.rpcResult = {
      data: [{ grain_id: "g1", content_item_id: "ci1", ordinal: 0, kind: "claim", text: "t", quote: null, rank: 0.1, item_title: "x", item_url: null, canonical_id: "c1" }],
      error: null,
    };
    const out = await searchGrains("t", { userId: "user-9" });
    expect(out.hits[0].quote).toBeUndefined();
    expect(out.hits[0].item.url).toBeNull();
  });
});
