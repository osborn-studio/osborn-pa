// Hardening after the 2026-10-06 Codex (gpt-6.1-sol) audit of #96: the duplicate probe never
// reports an unverified or bodyless record as imported, a broken RPC is not mistaken for a
// missing migration, invalid text is a 400, and the legacy path cannot rewrite or re-point an
// item that already carries a canonical body (guardLegacySave).
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { guardLegacySave, importChannelArticle } from "../app/api/lib/knowledge/channel-import.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const url = (o = {}) => ({ type: "url", content: "https://example.org/a?utm_source=x#top", channel: "telegram", ...o });
const queued = { ok: true, status: "queued", imported: true, saved_id: "s1", item_id: "i1", canonical_id: "c1", revision_id: "r1", canonical_path: "p", saved_at: "2026-10-06T10:00:00Z" };

// Query builder fake: rows[table] is a function of the recorded filters, or a fixed row; errors[table]
// makes that table's reads fail. Records every filter as [table, column, value].
function fakeDb({ rows = {}, errors = {}, rpc = { data: queued, error: null } } = {}) {
  const filters = [];
  return {
    filters,
    rpc: vi.fn(async () => rpc),
    from: vi.fn((table) => {
      const mine = [];
      const chain = {
        select: () => chain, limit: () => chain, order: () => chain,
        eq: (k, v) => { filters.push([table, k, v]); mine.push([k, v]); return chain; },
        not: (k, op, v) => { filters.push([table, `not.${k}.${op}`, v]); mine.push([`not.${k}`, v]); return chain; },
        maybeSingle: async () => {
          if (errors[table]) return { data: null, error: { code: "57014", message: "timeout" } };
          const row = typeof rows[table] === "function" ? rows[table](Object.fromEntries(mine)) : rows[table];
          return { data: row ?? null, error: null };
        },
      };
      return chain;
    }),
  };
}

describe("duplicate probe (URL-only saves)", () => {
  it("a failed canonical read after an external-id hit continues to extraction and the transactional import", async () => {
    const extract = vi.fn(async () => ({ title: "t", content: "正文" }));
    const client = fakeDb({ rows: { saved_urls: { id: "s7" } }, errors: { content_item: true } });
    const out = await importChannelArticle(url({ external: { id: "msg_7" } }), { db: client, userId: OWNER, extract });
    expect(extract).toHaveBeenCalledTimes(1); expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(out.result.status).toBe("queued");
  });
  it("a failed URL read continues too", async () => {
    const client = fakeDb({ errors: { content_item: true } });
    const out = await importChannelArticle(url(), { db: client, userId: OWNER, extract: async () => ({ content: "正文" }) });
    expect(client.rpc).toHaveBeenCalledTimes(1); expect(out.result.status).toBe("queued");
  });
  it("an external-id hit with no canonical item is a duplicate that is honestly not imported", async () => {
    const client = fakeDb({ rows: { saved_urls: { id: "s7", title: "旧", url: "https://example.org/x", created_at: "2026-09-01T00:00:00Z" } } });
    const out = await importChannelArticle(url({ external: { id: "msg_7" } }), { db: client, userId: OWNER, extract: vi.fn() });
    expect(out.result).toMatchObject({ status: "duplicate", id: "s7", canonical: { content_item_id: null, bridge_state: "snapshot_required" } });
  });
  it("a bodyless legacy item is not described as imported; one with a revision is", async () => {
    const legacy = fakeDb({ rows: { content_item: { id: "i9", canonical_id: "c9", removed_at: null, saved_url_id: "s9", current_revision_id: null }, saved_urls: { id: "s9" } } });
    expect((await importChannelArticle(url(), { db: legacy, userId: OWNER, extract: vi.fn() })).result.canonical.bridge_state).toBe("snapshot_required");
    const imported = fakeDb({ rows: { content_item: { id: "i9", canonical_id: "c9", removed_at: null, saved_url_id: "s9", current_revision_id: "r9" }, saved_urls: { id: "s9" } } });
    expect((await importChannelArticle(url(), { db: imported, userId: OWNER, extract: vi.fn() })).result.canonical.bridge_state).toBe("imported");
  });
});

describe("transactional import result", () => {
  const withBody = url({ extracted: { title: "t", content: "正文" } });
  it("reports bridge state from the RPC's imported flag", async () => {
    const dup = { ok: true, status: "duplicate", reason: "external_id", imported: false, saved_id: "s2", item_id: null, canonical_id: null, canonical_path: null };
    const out = await importChannelArticle(withBody, { db: fakeDb({ rpc: { data: dup, error: null } }), userId: OWNER });
    expect(out.result.canonical).toMatchObject({ bridge_state: "snapshot_required", content_item_id: null });
    const ok = await importChannelArticle(withBody, { db: fakeDb(), userId: OWNER });
    expect(ok.result.canonical.bridge_state).toBe("imported");
  });
  it("only a missing entry function falls back; a broken dependency inside it is unavailable", async () => {
    const run = (error) => importChannelArticle(withBody, { db: fakeDb({ rpc: { data: null, error } }), userId: OWNER });
    expect(await run({ code: "PGRST202", message: "Could not find the function public.knowledge_channel_import" })).toEqual({ fallback: true });
    expect(await run({ code: "42883", message: "function public.knowledge_channel_import(uuid, text, jsonb) does not exist" })).toEqual({ fallback: true });
    expect(await run({ code: "42883", message: "function knowledge_fence_private.permit(uuid, text, text, uuid, jsonb) does not exist" }))
      .toMatchObject({ code: "CAPTURE_UNAVAILABLE", statusCode: 503 });
    expect(await run({ code: "42883" })).toMatchObject({ code: "CAPTURE_UNAVAILABLE", statusCode: 503 });
  });
  it("text PostgreSQL cannot store is an invalid capture, before and after the RPC", async () => {
    for (const extracted of [{ title: "t", content: "a\0b" }, { title: "\uD800", content: "ok" }]) {
      const client = fakeDb();
      expect(await importChannelArticle(url({ extracted }), { db: client, userId: OWNER })).toMatchObject({ code: "INVALID_CAPTURE", statusCode: 400 });
      expect(client.rpc).not.toHaveBeenCalled();
    }
    const note = fakeDb();
    expect(await importChannelArticle({ type: "text", content: "x\0", channel: "mobile_clip" }, { db: note, userId: OWNER })).toMatchObject({ statusCode: 400 });
    for (const code of ["22P05", "22021"]) {
      expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: fakeDb({ rpc: { data: null, error: { code } } }), userId: OWNER }))
        .toMatchObject({ code: "INVALID_CAPTURE", statusCode: 400 });
    }
  });
});

describe("guardLegacySave", () => {
  const importedItem = { id: "i1", canonical_id: "c1", canonical_path: "p1", removed_at: null, saved_url_id: "s1", current_revision_id: "r1" };
  const savedRow = { id: "s1", title: "已导入", url: "https://example.org/a", obsidian_path: null, tags: ["source/telegram"], created_at: "2026-10-06T09:00:00Z" };
  const byUrlNorm = (item) => fakeDb({ rows: { content_item: (f) => (f.url_norm ? item : null), saved_urls: (f) => (f.id ? savedRow : null) } });

  it("refuses overwrite of an item that carries a canonical body (found by canonical URL)", async () => {
    const client = byUrlNorm(importedItem);
    expect(await guardLegacySave(url({ content: "https://Example.org:443/a?utm_medium=y", strategy: "overwrite" }), { db: client, userId: OWNER }))
      .toMatchObject({ code: "CANONICAL_OVERWRITE_UNSUPPORTED", statusCode: 409 });
    expect(client.filters).toContainEqual(["content_item", "url_norm", "https://example.org/a"]);
    expect(client.filters).toContainEqual(["content_item", "user_id", OWNER]);
  });
  it.each([
    ["skip", "duplicate_skipped", "skipped"],
    ["ask", "duplicate_needs_decision", "needs_decision"],
    [undefined, "duplicate", "reuse_existing"],
  ])("strategy %s on an imported item returns %s without a legacy write", async (strategy, status, behavior) => {
    const out = await guardLegacySave(url({ strategy }), { db: byUrlNorm(importedItem), userId: OWNER });
    expect(out.result).toMatchObject({ ok: true, status, id: "s1", title: "已导入", duplicate: { behavior, existing_id: "s1" },
      materialization: { status, sync_status: "already_exists" }, canonical: { content_item_id: "i1", canonical_id: "c1", bridge_state: "imported" } });
    if (strategy === "ask") expect(out.result.duplicate.suggested_actions).toEqual(["skip"]);
  });
  it("finds the item through a URL alias and through the exact legacy row", async () => {
    const viaAlias = fakeDb({ rows: { knowledge_identity_alias: (f) => (f.alias_hash === sha("https://example.org/a") ? { item_id: "i1" } : null),
      content_item: (f) => (f.id === "i1" ? importedItem : null), saved_urls: (f) => (f.id ? savedRow : null) } });
    expect(await guardLegacySave(url({ strategy: "overwrite" }), { db: viaAlias, userId: OWNER })).toMatchObject({ statusCode: 409 });
    expect(viaAlias.filters).toContainEqual(["knowledge_identity_alias", "normalization_version", "url-conservative-v1"]);
    const viaRow = fakeDb({ rows: { saved_urls: (f) => (f.url === "https://example.org/a?utm_source=x#top" ? { id: "s1" } : f.id ? savedRow : null),
      content_item: (f) => (f.saved_url_id === "s1" ? importedItem : null) } });
    expect(await guardLegacySave(url({ strategy: "overwrite" }), { db: viaRow, userId: OWNER })).toMatchObject({ statusCode: 409 });
  });
  it("matches a note by exact body and refuses removed items", async () => {
    const note = fakeDb({ rows: { knowledge_identity_alias: (f) => (f.kind === "body" && f.alias_hash === sha("一条笔记") ? { item_id: "i1" } : null),
      content_item: (f) => (f.id === "i1" ? importedItem : null), saved_urls: (f) => (f.id ? savedRow : null) } });
    expect((await guardLegacySave({ type: "text", content: "一条笔记", channel: "telegram", strategy: "skip" }, { db: note, userId: OWNER })).result)
      .toMatchObject({ status: "duplicate_skipped", duplicate_reason: "body" });
    expect(await guardLegacySave(url({ strategy: "skip" }), { db: byUrlNorm({ ...importedItem, removed_at: "2026-10-01T00:00:00Z" }), userId: OWNER }))
      .toMatchObject({ code: "ITEM_REMOVED", statusCode: 409 });
  });
  it("lets the legacy path handle unknown links and bodyless legacy items as before", async () => {
    expect(await guardLegacySave(url({ strategy: "overwrite" }), { db: fakeDb(), userId: OWNER })).toBeNull();
    expect(await guardLegacySave(url({ strategy: "overwrite" }), { db: byUrlNorm({ ...importedItem, current_revision_id: null }), userId: OWNER })).toBeNull();
    expect(await guardLegacySave(url({ content: "not a url" }), { db: fakeDb(), userId: OWNER })).toBeNull();
  });
  it("leaves a known external identity to the legacy path, which answers with that record first", async () => {
    const client = fakeDb({ rows: { saved_urls: (f) => (f.external_id === "chat:1" && f.channel === "telegram" ? { id: "sA" } : f.id ? savedRow : null),
      content_item: (f) => (f.url_norm ? importedItem : null) } });
    expect(await guardLegacySave(url({ strategy: "overwrite", external: { id: "chat:1" } }), { db: client, userId: OWNER })).toBeNull();
    expect(client.filters).not.toContainEqual(["content_item", "url_norm", "https://example.org/a"]);
  });
  it("fails closed when it cannot tell", async () => {
    expect(await guardLegacySave(url({ strategy: "overwrite" }), { db: fakeDb({ errors: { content_item: true } }), userId: OWNER }))
      .toMatchObject({ code: "CAPTURE_UNAVAILABLE", statusCode: 503 });
  });
});
