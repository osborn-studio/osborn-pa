// Knowledge search (knowledge loop item 5): title > visible Brain analysis > body, served through
// /api/knowledge-list?q=. The SQL is proven by scripts/test-knowledge-search-db.mjs.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { orderSearchPage, searchKnowledge } from "../app/api/lib/knowledge/text-search.js";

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

describe("knowledge-list route wiring", () => {
  const SRC = readFileSync(new URL("../app/api/knowledge-list/route.js", import.meta.url), "utf8");
  it("uses ranked search for owner queries outside a workspace and keeps the title match otherwise", () => {
    expect(SRC).toMatch(/searchKnowledge\(serviceDb, userId, q, \{ status, folder, tag/);
    expect(SRC).toMatch(/machine: process\.env\.BRAIN_MACHINE_ENABLED === "owner"/);
    expect(SRC).toMatch(/query\.in\("id", searchIds\)/);
    expect(SRC).toMatch(/query\.ilike\("title", `%\$\{q\}%`\)/);
    expect(SRC).toMatch(/orderSearchPage\(/);
  });
});
