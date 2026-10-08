// Knowledge search (knowledge loop item 5): title > visible Brain analysis > body, served through
// /api/knowledge-list?q=. The SQL is proven by scripts/test-knowledge-search-db.mjs.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { orderSearchPage, searchKnowledge, semanticHits } from "../app/api/lib/knowledge/text-search.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const db = (data, error = null) => ({ rpc: vi.fn(async () => ({ data, error })) });

describe("searchKnowledge", () => {
  it("calls the service-only RPC with the trimmed query and a bounded limit", async () => {
    const client = db([{ saved_id: "a", rank: 3, fields: ["title"], snippet: null }]);
    expect(await searchKnowledge(client, OWNER, "  大模型 ", { status: "unread", tag: null }, { machine: true })).toEqual([{ saved_id: "a", rank: 3, fields: ["title"], snippet: null }]);
    // List filters run inside the RPC, before its limit; empty values are dropped.
    expect(client.rpc).toHaveBeenCalledWith("knowledge_search", { p_user: OWNER, p_query: "大模型", p_limit: 200, p_filters: { status: "unread" }, p_machine: true });
    await searchKnowledge(client, OWNER, "x");
    expect(client.rpc).toHaveBeenLastCalledWith("knowledge_search", { p_user: OWNER, p_query: "x", p_limit: 200, p_filters: {}, p_machine: false });
  });
  it("returns null (title fallback) only when the function itself is missing", async () => {
    expect(await searchKnowledge(db(null, { code: "PGRST202" }), OWNER, "x")).toBeNull();
    expect(await searchKnowledge(db(null, { code: "42883", message: "function public.knowledge_search(uuid, text, integer) does not exist" }), OWNER, "x")).toBeNull();
    await expect(searchKnowledge(db(null, { code: "42883", message: "function brain_machine_private.source(uuid, uuid) does not exist" }), OWNER, "x")).rejects.toBeTruthy();
    await expect(searchKnowledge(db(null, { code: "57014" }), OWNER, "x")).rejects.toBeTruthy();
  });
  it("bounds the RPC with an abort deadline when the client supports it", async () => {
    const signals = [];
    const request = { abortSignal: (signal) => { signals.push(signal); return Promise.resolve({ data: [], error: null }); } };
    const client = { rpc: vi.fn(() => request) };
    expect(await searchKnowledge(client, OWNER, "x")).toEqual([]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });
  it("an invalid query is simply no results", async () => {
    expect(await searchKnowledge(db(null, { code: "22023" }), OWNER, "x")).toEqual([]);
    expect(await searchKnowledge(db([]), OWNER, "   ")).toEqual([]);
  });
});

describe("orderSearchPage", () => {
  const hits = [
    { saved_id: "t", rank: 3, fields: ["title"], snippet: null },
    { saved_id: "a", rank: 2, fields: ["analysis"], snippet: "分析摘要" },
    { saved_id: "b", rank: 1, fields: ["body"], snippet: "正文片段" },
    { saved_id: "gone", rank: 1, fields: ["body"], snippet: "x" },
  ];
  // Rows come back from the filtered query in any order; filtered-out ids are absent.
  const rows = [{ id: "b", title: "B" }, { id: "t", title: "T" }, { id: "a", title: "A" }];
  it("keeps search rank order, attaches match details and counts only filtered rows", () => {
    const out = orderSearchPage(rows, hits, { page: 1, limit: 2 });
    expect(out.total).toBe(3);
    expect(out.articles).toEqual([
      { id: "t", title: "T", search: { fields: ["title"], snippet: null } },
      { id: "a", title: "A", search: { fields: ["analysis"], snippet: "分析摘要" } },
    ]);
    expect(orderSearchPage(rows, hits, { page: 2, limit: 2 }).articles.map(r => r.id)).toEqual(["b"]);
    expect(orderSearchPage([], hits, { page: 1, limit: 20 })).toEqual({ articles: [], total: 0 });
  });
});

describe("semanticHits (knowledge loop item 7)", () => {
  const vector = Array.from({ length: 1024 }, () => 0.01);
  const semanticDb = (rows, items, error = null) => {
    const select = { calls: [] };
    const chain = { select: vi.fn(() => chain), eq: vi.fn((c, v) => { select.calls.push(["eq", c, v]); return chain; }),
      in: vi.fn(async (c, v) => { select.calls.push(["in", c, v]); return { data: items.filter(i => v.includes(i.id)), error: null }; }) };
    return { select, rpc: vi.fn(async () => ({ data: rows, error })), from: vi.fn(() => chain) };
  };
  const rows = [
    { content_item_id: "c1", text: "最接近的事实", distance: 0.2 },
    { content_item_id: "c1", text: "同一篇的另一条", distance: 0.3 },
    { content_item_id: "c2", text: "关键词已命中", distance: 0.25 },
    { content_item_id: "c3", text: "较远但相关", distance: 0.55 },
    { content_item_id: "c4", text: "太远", distance: 0.9 },
  ];
  const items = [{ id: "c1", saved_url_id: "s1" }, { id: "c2", saved_url_id: "s2" }, { id: "c3", saved_url_id: "s3" }, { id: "c4", saved_url_id: "s4" }];

  it("embeds the query, keeps one hit per article within the distance, and skips keyword hits", async () => {
    const db = semanticDb(rows, items);
    const embed = vi.fn(async () => vector);
    const out = await semanticHits(db, OWNER, "  开源模型 ", { embed, exclude: new Set(["s2"]) });
    expect(embed).toHaveBeenCalledWith("开源模型", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(db.rpc).toHaveBeenCalledWith("search_grains_vector", { p_user_id: OWNER, p_embedding: `[${vector.join(",")}]`, p_limit: 60 });
    expect(db.select.calls).toEqual([["eq", "user_id", OWNER], ["in", "id", ["c1", "c2", "c3"]]]);
    expect(out).toEqual([
      { saved_id: "s1", rank: 0, fields: ["semantic"], snippet: "最接近的事实" },
      { saved_id: "s3", rank: 0, fields: ["semantic"], snippet: "较远但相关" },
    ]);
  });

  it("is empty (keyword-only) when the query cannot be embedded, is blank or too long, or nothing is close", async () => {
    expect(await semanticHits(semanticDb(rows, items), OWNER, "x", { embed: vi.fn(async () => null) })).toEqual([]);
    expect(await semanticHits(semanticDb(rows, items), OWNER, "  ", { embed: vi.fn() })).toEqual([]);
    expect(await semanticHits(semanticDb(rows, items), OWNER, "x".repeat(201), { embed: vi.fn() })).toEqual([]);
    expect(await semanticHits(semanticDb([rows[4]], items), OWNER, "x", { embed: vi.fn(async () => vector) })).toEqual([]);
  });

  it("caps the number of related articles and surfaces RPC errors", async () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ content_item_id: `c${i}`, text: `t${i}`, distance: 0.1 }));
    const manyItems = many.map((r, i) => ({ id: r.content_item_id, saved_url_id: `s${i}` }));
    expect(await semanticHits(semanticDb(many, manyItems), OWNER, "x", { embed: vi.fn(async () => vector), limit: 5 })).toHaveLength(5);
    await expect(semanticHits(semanticDb(null, [], { code: "57014" }), OWNER, "x", { embed: vi.fn(async () => vector) })).rejects.toBeTruthy();
  });
});

describe("knowledge-list route wiring", () => {
  const SRC = readFileSync(new URL("../app/api/knowledge-list/route.js", import.meta.url), "utf8");
  it("uses ranked search for owner queries outside a workspace and keeps the title match otherwise", () => {
    expect(SRC).toMatch(/searchKnowledge\(serviceDb, userId, q, \{ status, folder, tag/);
    expect(SRC).toMatch(/machine: process\.env\.BRAIN_MACHINE_ENABLED === "owner"/);
    expect(SRC).toMatch(/query\.in\("id", searchIds\)/);
    expect(SRC).toMatch(/query\.ilike\("title", `%\$\{q\}%`\)/);
    expect(SRC).toMatch(/orderSearchPage\(/);
  });
  it("appends semantically related articles after the keyword hits, falling back to keyword-only on failure", () => {
    expect(SRC).toMatch(/semanticHits\(serviceDb, userId, q, \{ exclude:/);
    expect(SRC).toMatch(/catch \{ semantic = \[\]; \}/);
    expect(SRC).toMatch(/searchHits = \[\.\.\.lexicalHits, \.\.\.semantic\]/);
  });
  it("labels semantic matches in the Reader list", () => {
    const item = readFileSync(new URL("../components/knowledge/ListItem.jsx", import.meta.url), "utf8");
    expect(item).toMatch(/semantic: '语义相关'/);
  });
});
