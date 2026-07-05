// grain-store.js — persist grains for a content_item. Re-extraction REPLACES
// (delete existing by item, insert fresh) so ordinals stay dense and stable.
// Tested against an in-memory fake supabase client.

import { describe, it, expect, beforeEach, vi } from "vitest";

const state = vi.hoisted(() => ({ deleted: [], inserted: [], insertResult: null }));

vi.mock("../app/api/lib/knowledge/supabase.js", () => {
  function chain(table) {
    const ctx = { table, op: null, payload: null, filters: {} };
    const api = {
      delete() { ctx.op = "delete"; return api; },
      insert(payload) { ctx.op = "insert"; ctx.payload = payload; return api; },
      select() { return api; },
      eq(col, val) {
        ctx.filters[col] = val;
        if (ctx.op === "delete") { state.deleted.push({ table, filters: { ...ctx.filters } }); return Promise.resolve({ error: null }); }
        return api;
      },
      then(resolve) {
        // insert without .select(): resolve the insert
        if (ctx.op === "insert") { state.inserted.push({ table, payload: ctx.payload }); return resolve(state.insertResult || { data: null, error: null }); }
        return resolve({ data: null, error: null });
      },
    };
    return api;
  }
  return {
    getSupabase: () => ({ from: (table) => chain(table) }),
    applyReadScope: (q) => q,
  };
});

import { storeGrains, extractAndStoreGrains } from "../app/api/lib/knowledge/grain-store.js";

beforeEach(() => {
  state.deleted = [];
  state.inserted = [];
  state.insertResult = { data: null, error: null };
});

describe("storeGrains", () => {
  it("deletes existing grains for the item, then inserts the new set with user_id", async () => {
    const grains = [
      { ordinal: 0, kind: "data", text: "a" },
      { ordinal: 1, kind: "claim", text: "b" },
    ];
    const res = await storeGrains("ci-1", grains, { userId: "user-9" });

    expect(res.count).toBe(2);
    // delete scoped to the content_item
    expect(state.deleted[0].filters.content_item_id).toBe("ci-1");
    // insert payload rows carry content_item_id + user_id + ordinal
    const rows = state.inserted[0].payload;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ content_item_id: "ci-1", user_id: "user-9", ordinal: 0, kind: "data", text: "a" });
    expect(rows[1].ordinal).toBe(1);
  });

  it("formats an embedding array as a pgvector literal, or null when absent", async () => {
    await storeGrains(
      "ci-1",
      [
        { ordinal: 0, kind: "data", text: "a", embedding: [0.1, 0.2, 0.3] },
        { ordinal: 1, kind: "claim", text: "b" },
      ],
      { userId: "user-9" },
    );
    const rows = state.inserted[0].payload;
    expect(rows[0].embedding).toBe("[0.1,0.2,0.3]");
    expect(rows[1].embedding).toBeNull();
  });

  it("no-ops (no delete, no insert) when there are no grains", async () => {
    const res = await storeGrains("ci-1", [], { userId: "user-9" });
    expect(res.count).toBe(0);
    expect(state.deleted).toHaveLength(0);
    expect(state.inserted).toHaveLength(0);
  });

  it("no-ops without a user_id (RLS-safe)", async () => {
    const res = await storeGrains("ci-1", [{ ordinal: 0, kind: "data", text: "a" }], {});
    expect(res.count).toBe(0);
    expect(state.inserted).toHaveLength(0);
  });
});

describe("extractAndStoreGrains", () => {
  it("extracts then stores, returning the count; fail-safe on error", async () => {
    const chatCompletion = vi.fn().mockResolvedValue(
      JSON.stringify({ grains: [{ kind: "data", text: "Grained fact one." }, { kind: "claim", text: "Grained claim two." }] }),
    );
    const body = "This is a body long enough to exceed the minimum content threshold for grain extraction to actually run over it.";
    const res = await extractAndStoreGrains(
      { contentItemId: "ci-1", title: "t", content: body },
      { userId: "user-9" },
      { chatCompletion },
    );
    expect(res.count).toBe(2);
    expect(state.inserted[0].payload).toHaveLength(2);
  });

  it("backfills embeddings via the injected embedBatch and stores them", async () => {
    const chatCompletion = vi.fn().mockResolvedValue(
      JSON.stringify({ grains: [{ kind: "data", text: "Fact one." }, { kind: "claim", text: "Claim two." }] }),
    );
    const embedBatch = vi.fn().mockResolvedValue([[0.1, 0.2], [0.3, 0.4]]);
    const body = "A body long enough to exceed the minimum content threshold so extraction runs and returns two grains here.";

    const res = await extractAndStoreGrains(
      { contentItemId: "ci-1", title: "t", content: body },
      { userId: "user-9" },
      { chatCompletion, embedBatch },
    );

    expect(res.count).toBe(2);
    expect(embedBatch).toHaveBeenCalledWith(["Fact one.", "Claim two."], {});
    const rows = state.inserted[0].payload;
    expect(rows[0].embedding).toBe("[0.1,0.2]");
    expect(rows[1].embedding).toBe("[0.3,0.4]");
  });

  it("stores grains without embeddings when embedBatch returns nulls (fail-safe)", async () => {
    const chatCompletion = vi.fn().mockResolvedValue(JSON.stringify({ grains: [{ kind: "data", text: "Only fact." }] }));
    const embedBatch = vi.fn().mockResolvedValue([null]);
    const body = "A body long enough to exceed the minimum content threshold so extraction actually runs over it now.";

    const res = await extractAndStoreGrains(
      { contentItemId: "ci-1", title: "t", content: body },
      { userId: "user-9" },
      { chatCompletion, embedBatch },
    );
    expect(res.count).toBe(1);
    expect(state.inserted[0].payload[0].embedding).toBeNull();
  });

  it("returns { count: 0 } and never throws when contentItemId is missing", async () => {
    const res = await extractAndStoreGrains({ contentItemId: null, content: "x" }, { userId: "user-9" }, {});
    expect(res).toEqual({ count: 0 });
    expect(state.inserted).toHaveLength(0);
  });
});
