// Legacy-channel saves with a body take the canonical channel import (knowledge loop item 1).
// The SQL is proven by scripts/test-knowledge-channel-import-db.mjs; this covers eligibility,
// body sourcing, fallback to the legacy path, and the saved/queued/duplicate response contract.
import { describe, expect, it, vi } from "vitest";
import { channelImportEligible, importChannelArticle } from "../app/api/lib/knowledge/channel-import.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const url = (o = {}) => ({ type: "url", content: "https://example.org/a?utm_source=x#top", channel: "telegram", ...o });
const db = (data, error = null) => ({ rpc: vi.fn(async () => ({ data, error })) });
const queued = { ok: true, status: "queued", saved_id: "s1", item_id: "i1", canonical_id: "c1", revision_id: "r1", canonical_path: "00-inbox/c1.md", saved_at: "2026-10-06T10:00:00Z" };

describe("channelImportEligible", () => {
  it.each([
    [url(), true],
    [url({ channel: "chrome_clipper", strategy: "auto" }), true],
    [url({ strategy: "skip" }), false],
    [url({ strategy: "overwrite" }), false],
    [url({ strategy: "ask" }), false],
    [url({ channel: "ima" }), false],
    [{ type: "text", content: "note", channel: "mobile_clip" }, true],
  ])("%j → %s", (payload, expected) => {
    expect(channelImportEligible(payload)).toBe(expected);
  });
});

describe("importChannelArticle", () => {
  it("uses the client's extracted body and PA's URL normalization", async () => {
    const client = db(queued);
    const out = await importChannelArticle(url({ channel: "chrome_clipper", extracted: { title: "标题", content: "正文" } }), { db: client, userId: OWNER, extract: vi.fn() });
    expect(client.rpc).toHaveBeenCalledWith("knowledge_channel_import", {
      p_user: OWNER, p_channel: "chrome_clipper",
      p_article: { external_id: null, url: "https://example.org/a?utm_source=x#top", url_norm: "https://example.org/a", title: "标题", body: "正文", source_path: null, source_name: null, imported_at: null },
    });
    // The existing knowledge-save response contract.
    expect(out.result).toMatchObject({ ok: true, id: "s1", status: "queued", title: "标题", folder: "00-inbox", tags: ["source/chrome_clipper"],
      obsidian_path: null, duplicate: null, materialization_state: "pending",
      materialization: { status: "queued", sync_status: "pending_sync", queue_id: null },
      lifecycle: { corpus_state: "pending", action_state: "pending", review_status: "pending" },
      canonical: { id: "s1", canonical_id: "c1", content_item_id: "i1", revision_id: "r1", source_url: "https://example.org/a?utm_source=x#top", identity_signal: "url", canonical_path: "00-inbox/c1.md", saved_at: "2026-10-06T10:00:00Z", deep_link_candidates: { web_reader: "/knowledge?open=s1", source_url: "https://example.org/a?utm_source=x#top", obsidian_path: null } } });
  });
  it("extracts on the server when the client sent only a URL", async () => {
    const extract = vi.fn(async () => ({ title: "抽取标题", content: "抽取正文", source_type: "webpage" }));
    const client = db(queued);
    await importChannelArticle(url(), { db: client, userId: OWNER, extract });
    expect(extract).toHaveBeenCalledWith("https://example.org/a?utm_source=x#top");
    expect(client.rpc.mock.calls[0][1].p_article).toMatchObject({ title: "抽取标题", body: "抽取正文" });
  });
  it("falls back to the legacy path when no body can be obtained (bookmark)", async () => {
    const client = db(queued);
    const out = await importChannelArticle(url(), { db: client, userId: OWNER, extract: async () => ({ title: "x", content: "", source_type: "bookmark" }) });
    // The finished extraction is handed over so the legacy path does not fetch again.
    expect(out).toEqual({ fallback: true, extracted: { title: "x", content: "", source_type: "bookmark" } }); expect(client.rpc).not.toHaveBeenCalled();
  });
  it("falls back when extraction throws, or the URL is invalid or internal", async () => {
    const client = db(queued);
    expect(await importChannelArticle(url(), { db: client, userId: OWNER, extract: async () => { throw new Error("net"); } })).toEqual({ fallback: true });
    expect(await importChannelArticle(url({ content: "not a url" }), { db: client, userId: OWNER, extract: vi.fn() })).toEqual({ fallback: true });
    expect(await importChannelArticle(url({ content: "http://localhost/a", extracted: { content: "b" } }), { db: client, userId: OWNER, extract: vi.fn() })).toEqual({ fallback: true });
    expect(client.rpc).not.toHaveBeenCalled();
  });
  it("imports text notes with the content as body and no URL", async () => {
    const client = db(queued);
    await importChannelArticle({ type: "text", content: "一条笔记", channel: "mobile_clip" }, { db: client, userId: OWNER, extract: vi.fn() });
    expect(client.rpc.mock.calls[0][1].p_article).toMatchObject({ url: null, url_norm: null, body: "一条笔记" });
  });
  it("passes well-formed external ids and keeps the legacy path for others", async () => {
    const client = db(queued);
    await importChannelArticle(url({ extracted: { content: "b" }, external: { id: "msg_42" } }), { db: client, userId: OWNER });
    expect(client.rpc.mock.calls.map(c => c[1].p_article.external_id)).toEqual(["msg_42"]);
    expect(await importChannelArticle(url({ extracted: { content: "b" }, external: { id: "chat:123" } }), { db: client, userId: OWNER })).toEqual({ fallback: true });
    expect(client.rpc).toHaveBeenCalledTimes(1);
  });
  it("maps duplicates and refusals", async () => {
    const row = { id: "s0", title: "已有标题", url: "https://example.org/original", obsidian_path: "05-knowledge/a.md", tags: ["ai"], created_at: "2026-09-01T00:00:00Z", external_id: null };
    const reads = [];
    const chain = { select: () => chain, eq: (k, v) => { reads.push([k, v]); return chain; }, maybeSingle: async () => ({ data: row, error: null }) };
    const dupDb = { rpc: vi.fn(async () => ({ data: { ok: true, status: "duplicate", reason: "url", saved_id: "s0", item_id: "i0", canonical_id: "c0", canonical_path: "05-knowledge/a.md" }, error: null })), from: vi.fn(() => chain) };
    const dup = await importChannelArticle(url({ extracted: { title: "新标题", content: "b" } }), { db: dupDb, userId: OWNER });
    expect(dupDb.from).toHaveBeenCalledWith("saved_urls"); expect(reads).toEqual([["id", "s0"], ["user_id", OWNER]]);
    // Describes the record actually reused, not the incoming request.
    expect(dup.result).toMatchObject({ ok: true, status: "duplicate", duplicate_reason: "url", duplicate: { behavior: "reuse_existing", existing_id: "s0", existing_obsidian_path: "05-knowledge/a.md", saved_at: "2026-09-01T00:00:00Z", reason: "url" },
      materialization: { status: "duplicate", sync_status: "already_exists", queue_id: null }, id: "s0", title: "已有标题",
      folder: "", tags: ["ai"], obsidian_path: "05-knowledge/a.md",
      canonical: { id: "s0", canonical_id: "c0", content_item_id: "i0", source_url: "https://example.org/original", obsidian_path: "05-knowledge/a.md", saved_at: "2026-09-01T00:00:00Z",
        deep_link_candidates: { web_reader: "/knowledge?open=s0", source_url: "https://example.org/original", obsidian_path: "05-knowledge/a.md" } } });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db({ ok: false, code: "LEGACY_IDENTITY_REVIEW_REQUIRED" }), userId: OWNER })).toMatchObject({ code: "IDENTITY_REVIEW_REQUIRED", statusCode: 409 });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db({ ok: false, code: "ITEM_REMOVED" }), userId: OWNER })).toMatchObject({ code: "ITEM_REMOVED", statusCode: 409 });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db({ ok: false, code: "LEGACY_BODY_TOO_LARGE" }), userId: OWNER })).toMatchObject({ code: "CAPTURE_TOO_LARGE", statusCode: 413 });
  });
  it("falls back when the migration is not applied yet, and is unavailable on other database errors", async () => {
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db(null, { code: "PGRST202" }), userId: OWNER })).toEqual({ fallback: true });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db(null, { code: "42883", message: "function public.knowledge_channel_import(uuid, text, jsonb) does not exist" }), userId: OWNER })).toEqual({ fallback: true });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db(null, { code: "57014" }), userId: OWNER })).toMatchObject({ code: "CAPTURE_UNAVAILABLE", statusCode: 503 });
  });

  describe("duplicate probe before fetching a URL-only save", () => {
    // Minimal query builder: each table returns its configured row; records the filters used.
    const fakeDb = (tables, rpcData = queued) => {
      const filters = [];
      return {
        filters,
        rpc: vi.fn(async () => ({ data: rpcData, error: null })),
        from: vi.fn((table) => {
          const chain = { select: () => chain, limit: () => chain, eq: (k, v) => { filters.push([table, k, v]); return chain; },
            maybeSingle: async () => ({ data: tables[table] ?? null, error: null }) };
          return chain;
        }),
      };
    };
    it("returns the duplicate for a known URL without fetching the page", async () => {
      const extract = vi.fn();
      const client = fakeDb({ content_item: { id: "i9", canonical_id: "c9", canonical_path: "00-inbox/c9.md", removed_at: null, saved_url_id: "s9" },
        saved_urls: { id: "s9", title: "已有", url: "https://example.org/a", obsidian_path: null, tags: [], created_at: "2026-09-01T00:00:00Z" } });
      const out = await importChannelArticle(url(), { db: client, userId: OWNER, extract });
      expect(extract).not.toHaveBeenCalled(); expect(client.rpc).not.toHaveBeenCalled();
      expect(out.result).toMatchObject({ status: "duplicate", duplicate_reason: "url", id: "s9", title: "已有", canonical: { canonical_id: "c9", content_item_id: "i9", canonical_path: "00-inbox/c9.md" } });
      expect(client.filters).toContainEqual(["content_item", "url_norm", "https://example.org/a"]);
    });
    it("matches a replayed external id within its channel", async () => {
      const client = fakeDb({ saved_urls: { id: "s7", title: "t", url: "https://example.org/x" }, content_item: { id: "i7", canonical_id: "c7", canonical_path: "p", removed_at: null } });
      const out = await importChannelArticle(url({ external: { id: "msg_7" } }), { db: client, userId: OWNER, extract: vi.fn() });
      expect(out.result).toMatchObject({ status: "duplicate", duplicate_reason: "external_id", id: "s7" });
      expect(client.filters).toContainEqual(["saved_urls", "channel", "telegram"]);
    });
    it("refuses a removed item without fetching", async () => {
      const extract = vi.fn();
      const client = fakeDb({ content_item: { id: "i1", canonical_id: "c1", canonical_path: "p", removed_at: "2026-10-01T00:00:00Z", saved_url_id: "s1" } });
      expect(await importChannelArticle(url(), { db: client, userId: OWNER, extract })).toMatchObject({ code: "ITEM_REMOVED", statusCode: 409 });
      expect(extract).not.toHaveBeenCalled();
    });
    it("unknown links continue to extraction and the transactional import", async () => {
      const extract = vi.fn(async () => ({ title: "t", content: "正文", source_type: "webpage" }));
      const client = fakeDb({});
      const out = await importChannelArticle(url(), { db: client, userId: OWNER, extract });
      expect(extract).toHaveBeenCalledTimes(1); expect(client.rpc).toHaveBeenCalledTimes(1); expect(out.result.status).toBe("queued");
    });
  });
});

