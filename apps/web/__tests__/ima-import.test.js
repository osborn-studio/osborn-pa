// __tests__/ima-import.test.js — the IMA connector's canonical import (Brain cloud migration M6).
// The SQL itself is proven by scripts/test-knowledge-ima-import-db.mjs; this covers the request
// mapping and the saved/queued/duplicate response contract.
import { describe, expect, it, vi } from "vitest";
import { importImaArticle } from "../app/api/lib/knowledge/ima-import.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const MEDIA_ID = "wechatarticle_de82146f39362de666cd25168adaa6d0_001d1f2fbef6fc4048efd3790d21e0b3";

function payload(overrides = {}) {
  return {
    type: "url",
    content: "https://mp.weixin.qq.com/s/example?utm_source=feed#top",
    channel: "ima",
    strategy: "auto",
    extracted: { title: "标题", content: "Markdown 正文" },
    external: { id: MEDIA_ID, source_path: "IMA-KB/a.md", source_name: "IMA", imported_at: "2026-09-27T18:04:23.767Z" },
    ...overrides,
  };
}

function db(data, error = null) {
  return { rpc: vi.fn(async () => ({ data, error })) };
}

describe("importImaArticle", () => {
  it("sends one closed article to the service RPC with PA's URL normalization", async () => {
    const client = db({ ok: true, status: "queued", saved_id: "s1", item_id: "i1", canonical_id: "c1", revision_id: "r1" });
    const out = await importImaArticle(payload(), { db: client, userId: OWNER });
    expect(client.rpc).toHaveBeenCalledWith("knowledge_ima_import", {
      p_user: OWNER,
      p_article: {
        external_id: MEDIA_ID,
        url: "https://mp.weixin.qq.com/s/example?utm_source=feed#top",
        url_norm: "https://mp.weixin.qq.com/s/example",
        title: "标题",
        body: "Markdown 正文",
        source_path: "IMA-KB/a.md",
        source_name: "IMA",
        imported_at: "2026-09-27T18:04:23.767Z",
      },
    });
    expect(out).toEqual({
      result: {
        ok: true, status: "queued", id: "s1", channel: "ima", external_id: MEDIA_ID,
        canonical: { id: "c1", item_id: "i1", revision_id: "r1" }, materialization_state: "pending",
      },
    });
  });

  it("imports a text note with its body and no URL", async () => {
    const client = db({ ok: true, status: "queued", saved_id: "s2", item_id: "i2", revision_id: "r2" });
    await importImaArticle(payload({ type: "text", content: "Note body", extracted: { title: "T", content: "Note body" } }), { db: client, userId: OWNER });
    expect(client.rpc.mock.calls[0][1].p_article).toMatchObject({ url: null, url_norm: null, body: "Note body" });
  });

  it("reports duplicates with the existing identity", async () => {
    const client = db({ ok: true, status: "duplicate", reason: "url", saved_id: "s0", item_id: "i0", canonical_id: "c0" });
    const out = await importImaArticle(payload(), { db: client, userId: OWNER });
    expect(out.result).toMatchObject({ status: "duplicate", duplicate_reason: "url", id: "s0", canonical: { id: "c0", item_id: "i0" } });
  });

  it.each([
    [payload({ extracted: { title: "T" } }), "IMA_BODY_REQUIRED", 422],
    [payload({ extracted: { title: "T", content: "   " } }), "IMA_BODY_REQUIRED", 422],
    [payload({ content: "http://127.0.0.1/admin" }), "INVALID_IMA_URL", 400],
    [payload({ content: "not a url" }), "INVALID_IMA_URL", 400],
  ])("refuses bad input before any database call (%#)", async (input, code, statusCode) => {
    const client = db(null);
    expect(await importImaArticle(input, { db: client, userId: OWNER })).toMatchObject({ code, statusCode });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ ok: false, code: "LEGACY_BODY_TOO_LARGE" }, null, "CAPTURE_TOO_LARGE", 413],
    [{ ok: false, code: "ITEM_REMOVED" }, null, "ITEM_REMOVED", 409],
    [{ ok: false, code: "LEGACY_IDENTITY_REVIEW_REQUIRED" }, null, "IDENTITY_REVIEW_REQUIRED", 409],
    [{ ok: false, code: "CAPTURE_EPOCH_CHANGED" }, null, "CAPTURE_EPOCH_CHANGED", 409],
    [null, { code: "22023", message: "INVALID_IMA_IMPORT" }, "INVALID_IMA_IMPORT", 400],
    [null, { code: "57014", message: "canceling statement" }, "CAPTURE_UNAVAILABLE", 503],
    [{ ok: true, status: "surprise" }, null, "CAPTURE_UNAVAILABLE", 503],
  ])("maps database outcomes to the HTTP contract (%#)", async (data, error, code, statusCode) => {
    expect(await importImaArticle(payload(), { db: db(data, error), userId: OWNER })).toMatchObject({ code, statusCode });
  });

  it("treats a thrown transport error as unavailable", async () => {
    const client = { rpc: vi.fn(async () => { throw new Error("fetch failed"); }) };
    expect(await importImaArticle(payload(), { db: client, userId: OWNER })).toMatchObject({ code: "CAPTURE_UNAVAILABLE", statusCode: 503 });
  });
});
