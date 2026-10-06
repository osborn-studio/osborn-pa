// canonical-store.js — content_item / source_asset persistence. Tested against
// an in-memory fake supabase client that models the .from().upsert()/.insert()
// /.select().single()/.maybeSingle() chain, so query shapes are locked without
// a live DB. The real end-to-end pass runs against `supabase start` separately.

import { describe, it, expect, beforeEach, vi } from "vitest";

const state = vi.hoisted(() => ({ calls: [], insertResult: null, upsertResult: null, existing: null }));

vi.mock("../app/api/lib/knowledge/supabase.js", () => {
  function chain(table) {
    const ctx = { table, op: null, payload: null, filters: {}, onConflict: null };
    const api = {
      upsert(payload, opts) {
        ctx.op = "upsert";
        ctx.payload = payload;
        ctx.onConflict = opts?.onConflict || null;
        return api;
      },
      insert(payload) {
        ctx.op = "insert";
        ctx.payload = payload;
        return api;
      },
      select() {
        return api;
      },
      eq(col, val) {
        ctx.filters[col] = val;
        return api;
      },
      single() {
        state.calls.push({ ...ctx });
        if (ctx.op === "upsert") return Promise.resolve({ data: state.upsertResult, error: null });
        return Promise.resolve(state.insertResult);
      },
      maybeSingle() {
        state.calls.push({ ...ctx });
        return Promise.resolve({ data: state.existing, error: null });
      },
    };
    return api;
  }
  return {
    getSupabase: () => ({ from: (table) => chain(table) }),
    getServiceSupabase: () => ({ from: (table) => chain(table) }),
    applyReadScope: (q) => q,
  };
});

import {
  upsertContentItem,
  recordSourceAsset,
  persistCanonical,
  resolveOrCreateContentItem,
} from "../app/api/lib/knowledge/canonical-store.js";

beforeEach(() => {
  state.calls = [];
  state.insertResult = null;
  state.upsertResult = null;
  state.existing = null;
});

describe("upsertContentItem", () => {
  it("upserts on the (user_id, canonical_id) conflict target with the user_id stamped", async () => {
    state.upsertResult = { id: "ci-1", canonical_id: "canon-1" };
    const row = await upsertContentItem(
      { canonicalId: "canon-1", titleNorm: "a title", urlNorm: "https://e.com/a", channel: "telegram" },
      { userId: "user-9" },
    );

    expect(row).toEqual({ id: "ci-1", canonical_id: "canon-1" });
    const call = state.calls[0];
    expect(call.table).toBe("content_item");
    expect(call.op).toBe("upsert");
    expect(call.onConflict).toBe("user_id,canonical_id");
    expect(call.payload.user_id).toBe("user-9");
    expect(call.payload.canonical_id).toBe("canon-1");
    // first_seen_at must NOT be in the payload (default on insert, untouched on update)
    expect(call.payload).not.toHaveProperty("first_seen_at");
    expect(call.payload.last_seen_at).toBeTruthy();
  });

  it("no-ops (returns null) when no user_id is in scope", async () => {
    const row = await upsertContentItem({ canonicalId: "canon-1" }, {});
    expect(row).toBeNull();
    expect(state.calls).toHaveLength(0);
  });

  it("no-ops when canonicalId is missing", async () => {
    const row = await upsertContentItem({ titleNorm: "x" }, { userId: "user-9" });
    expect(row).toBeNull();
  });
});

describe("resolveOrCreateContentItem", () => {
  it("links only a saved_urls row owned by the scoped user", async () => {
    state.existing = { id: "saved-1" };
    state.upsertResult = { id: "ci-1", canonical_id: "canon-1" };
    await resolveOrCreateContentItem(
      { title: "Owned", url: "https://e.com/owned", savedUrlId: "saved-1" },
      { userId: "user-9" },
    );
    const ownership = state.calls.find((c) => c.table === "saved_urls");
    expect(ownership.filters).toEqual({ id: "saved-1", user_id: "user-9" });
    const upsert = state.calls.find((c) => c.table === "content_item" && c.op === "upsert");
    expect(upsert.payload.saved_url_id).toBe("saved-1");
  });

  it("does not persist an unowned savedUrlId", async () => {
    state.existing = null;
    state.upsertResult = { id: "ci-1", canonical_id: "canon-1" };
    await resolveOrCreateContentItem(
      { title: "Unowned", url: "https://e.com/unowned", savedUrlId: "other-user-row" },
      { userId: "user-9" },
    );
    const upsert = state.calls.find((c) => c.table === "content_item" && c.op === "upsert");
    expect(upsert.payload).not.toHaveProperty("saved_url_id");
  });
});

describe("recordSourceAsset", () => {
  it("inserts an asset scoped to the user and content_item", async () => {
    state.insertResult = { data: { id: "sa-1" }, error: null };
    const row = await recordSourceAsset(
      { contentItemId: "ci-1", kind: "url", uri: "https://e.com/a", byteHash: "abc123" },
      { userId: "user-9" },
    );

    expect(row).toEqual({ id: "sa-1" });
    const call = state.calls[0];
    expect(call.table).toBe("source_asset");
    expect(call.payload.content_item_id).toBe("ci-1");
    expect(call.payload.user_id).toBe("user-9");
    expect(call.payload.kind).toBe("url");
  });

  it("reuses the existing asset row on a unique-violation (dedup)", async () => {
    state.insertResult = { data: null, error: { message: "duplicate key value violates unique constraint" } };
    state.existing = { id: "sa-existing" };
    const row = await recordSourceAsset(
      { contentItemId: "ci-1", kind: "url", uri: "https://e.com/a", byteHash: "abc123" },
      { userId: "user-9" },
    );
    expect(row).toEqual({ id: "sa-existing" });
  });
});

describe("persistCanonical (orchestration)", () => {
  it("upserts the item then records the asset and returns both ids", async () => {
    state.upsertResult = { id: "ci-1", canonical_id: "canon-1" };
    state.insertResult = { data: { id: "sa-1" }, error: null };

    const out = await persistCanonical(
      {
        identity: { canonicalId: "canon-1", signal: "url" },
        title: "A Title",
        url: "https://e.com/a?utm_source=x",
        content: "the body",
        channel: "telegram",
        sourceType: "webpage",
        savedUrlId: "row-1",
      },
      { userId: "user-9" },
    );

    expect(out).toMatchObject({ contentItemId: "ci-1", assetId: "sa-1" }); // + workspaceId (M4, best-effort)
    // url_norm passed to content_item must be the tracking-stripped form
    const itemCall = state.calls.find((c) => c.table === "content_item" && c.op === "upsert");
    expect(itemCall.payload.url_norm).toBe("https://e.com/a");
    expect(itemCall.payload.identity_signal).toBe("url");
    expect(itemCall.payload.saved_url_id).toBe("row-1");
  });

  it("returns null (never throws) when the item upsert fails", async () => {
    state.upsertResult = null; // .single() → { data: null } → treated as no row
    const out = await persistCanonical(
      { identity: { canonicalId: "canon-1", signal: "url" }, url: "https://e.com/a" },
      { userId: "user-9" },
    );
    expect(out).toBeNull();
  });

  it("returns null when identity has no canonicalId", async () => {
    const out = await persistCanonical({ identity: { canonicalId: null } }, { userId: "user-9" });
    expect(out).toBeNull();
    expect(state.calls).toHaveLength(0);
  });
});

it("preserves stored canonical identity across title changes", async () => {
  state.existing = { canonical_id: "original-canonical" };
  state.upsertResult = { id: "ci-1", canonical_id: "original-canonical" };
  state.insertResult = { data: { id: "sa-1" }, error: null };
  const result = await persistCanonical({ identity: { canonicalId: "new-title-derived", signal: "url" }, title: "Renamed", url: "https://e.com/a", content: "body", savedUrlId: "saved-1" }, { userId: "owner-1" });
  expect(result.canonicalId).toBe("original-canonical");
  const write = state.calls.find(c => c.op === "upsert");
  expect(write.payload.canonical_id).toBe("original-canonical");
  expect(state.calls.find(c => c.op === null).filters.user_id).toBe("owner-1");
});

it("never touches an item that already carries a canonical body (2026-10-06 audit)", async () => {
  // A legacy save whose identity resolves to an imported item must not re-point or rewrite it.
  state.existing = { canonical_id: "imported-canonical", current_revision_id: "rev-1" };
  state.upsertResult = { id: "ci-1", canonical_id: "imported-canonical" };
  const result = await persistCanonical({ identity: { canonicalId: "derived", signal: "url" }, title: "T", url: "https://e.com/a", content: "body", savedUrlId: "new-row" }, { userId: "owner-1" });
  expect(result).toBeNull();
  expect(state.calls.some(c => c.op === "upsert")).toBe(false);
  expect(state.calls.some(c => c.op === "insert")).toBe(false);
});
