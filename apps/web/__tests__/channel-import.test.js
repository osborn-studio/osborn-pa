// Legacy-channel saves with a body take the canonical channel import (knowledge loop item 1).
// The SQL is proven by scripts/test-knowledge-channel-import-db.mjs; this covers eligibility,
// body sourcing, fallback to the legacy path, and the saved/queued/duplicate response contract.
import { describe, expect, it, vi } from "vitest";
import { channelImportEligible, importChannelArticle } from "../app/api/lib/knowledge/channel-import.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const url = (o = {}) => ({ type: "url", content: "https://example.org/a?utm_source=x#top", channel: "telegram", ...o });
const db = (data, error = null) => ({ rpc: vi.fn(async () => ({ data, error })) });
const queued = { ok: true, status: "queued", saved_id: "s1", item_id: "i1", canonical_id: "c1", revision_id: "r1" };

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
      canonical: { id: "s1", canonical_id: "c1", content_item_id: "i1", revision_id: "r1", source_url: "https://example.org/a?utm_source=x#top", identity_signal: "url", deep_link_candidates: { web_reader: "/knowledge?open=s1", source_url: "https://example.org/a?utm_source=x#top", obsidian_path: null } } });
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
    expect(out).toEqual({ fallback: true }); expect(client.rpc).not.toHaveBeenCalled();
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
  it("passes only well-formed external ids", async () => {
    const client = db(queued);
    await importChannelArticle(url({ extracted: { content: "b" }, external: { id: "msg_42" } }), { db: client, userId: OWNER });
    await importChannelArticle(url({ extracted: { content: "b" }, external: { id: "bad id/..", source_name: "x" } }), { db: client, userId: OWNER });
    expect(client.rpc.mock.calls.map(c => c[1].p_article.external_id)).toEqual(["msg_42", null]);
  });
  it("maps duplicates and refusals", async () => {
    const dup = await importChannelArticle(url({ extracted: { content: "b" } }), { db: db({ ok: true, status: "duplicate", reason: "url", saved_id: "s0", item_id: "i0", canonical_id: "c0" }), userId: OWNER });
    expect(dup.result).toMatchObject({ ok: true, status: "duplicate", duplicate_reason: "url", duplicate: { reason: "url" }, id: "s0", folder: "00-inbox", canonical: { id: "s0", canonical_id: "c0", content_item_id: "i0" } });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db({ ok: false, code: "LEGACY_IDENTITY_REVIEW_REQUIRED" }), userId: OWNER })).toMatchObject({ code: "IDENTITY_REVIEW_REQUIRED", statusCode: 409 });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db({ ok: false, code: "ITEM_REMOVED" }), userId: OWNER })).toMatchObject({ code: "ITEM_REMOVED", statusCode: 409 });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db({ ok: false, code: "LEGACY_BODY_TOO_LARGE" }), userId: OWNER })).toMatchObject({ code: "CAPTURE_TOO_LARGE", statusCode: 413 });
  });
  it("falls back when the migration is not applied yet, and is unavailable on other database errors", async () => {
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db(null, { code: "PGRST202" }), userId: OWNER })).toEqual({ fallback: true });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db(null, { code: "42883" }), userId: OWNER })).toEqual({ fallback: true });
    expect(await importChannelArticle(url({ extracted: { content: "b" } }), { db: db(null, { code: "57014" }), userId: OWNER })).toMatchObject({ code: "CAPTURE_UNAVAILABLE", statusCode: 503 });
  });
});
