// __tests__/knowledge-mcp.test.js — OSBORN Knowledge MCP server: HTTP client
// + tool handlers. The transport/SDK wiring (server.js) is thin glue; the
// logic that matters is tested here with a fake fetch / fake client.

import { afterEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { OsbornKnowledgeClient } from "../../knowledge-mcp/src/client.js";
import { handleSearch, handleSave, handleListWorkspaces, TOOLS } from "../../knowledge-mcp/src/tools.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const readMcp = (rel) => readFileSync(resolve(__dirname, "../../knowledge-mcp", rel), "utf-8");

afterEach(() => vi.unstubAllEnvs());

function fakeFetch(status, body) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });
}

describe("OsbornKnowledgeClient", () => {
  it("GET search builds the query string and sends the bearer token", async () => {
    const fetch = fakeFetch(200, { query: "capex", mode: "hybrid", hits: [] });
    const client = new OsbornKnowledgeClient({ baseUrl: "https://x.example", token: "tok", fetch });
    await client.search("capex", { mode: "hybrid", limit: 5 });

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://x.example/api/knowledge/search?q=capex&mode=hybrid&limit=5");
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("POST save sends type/content/channel in the body", async () => {
    const fetch = fakeFetch(200, { ok: true, status: "saved", canonical: { canonical_id: "c1" } });
    const client = new OsbornKnowledgeClient({ baseUrl: "https://x.example", token: "tok", fetch });
    await client.save({ type: "url", content: "https://e.com/a" });

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://x.example/api/knowledge-save");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ type: "url", content: "https://e.com/a", channel: "mcp" });
  });

  it("throws an actionable error carrying the API message + status", async () => {
    const fetch = fakeFetch(401, { error: "Unauthorized" });
    const client = new OsbornKnowledgeClient({ baseUrl: "https://x.example", token: "bad", fetch });
    await expect(client.search("q")).rejects.toThrow(/Unauthorized/);
    await client.search("q").catch((e) => expect(e.status).toBe(401));
  });

  it("strips a trailing slash from the base url", () => {
    const client = new OsbornKnowledgeClient({ baseUrl: "https://x.example/", token: "t", fetch: vi.fn() });
    expect(client.baseUrl).toBe("https://x.example");
  });

  it("rejects plaintext remote URLs but permits local development", () => {
    expect(() => new OsbornKnowledgeClient({ baseUrl: "http://remote.example", token: "t" })).toThrow(/HTTPS/);
    expect(new OsbornKnowledgeClient({ baseUrl: "http://localhost:3000", token: "t" }).baseUrl).toBe("http://localhost:3000");
  });

  it("never falls back to the public inbox token", async () => {
    vi.stubEnv("OSBORN_KNOWLEDGE_TOKEN", "");
    vi.stubEnv("INBOX_TOKEN", "public-browser-token");
    const fetch = vi.fn();
    const client = new OsbornKnowledgeClient({ baseUrl: "https://x.example", token: "", fetch });
    await expect(client.search("private")).rejects.toThrow(/OSBORN_KNOWLEDGE_TOKEN/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("tool handlers", () => {
  it("handleSearch summarizes hits and passes through structured data", async () => {
    const client = {
      search: vi.fn().mockResolvedValue({
        query: "capex",
        mode: "hybrid",
        hits: [{ kind: "data", text: "Capex $310B", item: { title: "NVDA" } }],
      }),
    };
    const out = await handleSearch(client, { query: "  capex  ", mode: "hybrid", limit: 5 });
    expect(client.search).toHaveBeenCalledWith("capex", { mode: "hybrid", limit: 5 });
    expect(out.summary).toContain("[data] Capex $310B");
    expect(out.summary).toContain("NVDA");
    expect(out.data.hits).toHaveLength(1);
  });

  it("handleSearch reports no matches cleanly", async () => {
    const client = { search: vi.fn().mockResolvedValue({ hits: [] }) };
    const out = await handleSearch(client, { query: "nothing" });
    expect(out.summary).toMatch(/No grains matched/);
  });

  it("handleSearch rejects an empty query with guidance", async () => {
    await expect(handleSearch({}, { query: "  " })).rejects.toThrow(/query.*required/i);
  });

  it("handleSearch rejects oversized queries before the network", async () => {
    const client = { search: vi.fn() };
    await expect(handleSearch(client, { query: "q".repeat(501) })).rejects.toThrow(/500/);
    expect(client.search).not.toHaveBeenCalled();
  });

  it("handleSearch defaults an invalid mode to hybrid and clamps the limit", async () => {
    const client = { search: vi.fn().mockResolvedValue({ hits: [] }) };
    await handleSearch(client, { query: "q", mode: "bogus", limit: 999 });
    expect(client.search).toHaveBeenCalledWith("q", { mode: "hybrid", limit: 50 });
  });

  it("handleSave validates type and surfaces the canonical_id", async () => {
    const client = { save: vi.fn().mockResolvedValue({ status: "saved", title: "T", canonical: { canonical_id: "c9", content_item_id: "ci9" } }) };
    const out = await handleSave(client, { type: "url", content: "https://e.com/a" });
    expect(out.summary).toContain("c9");
    expect(out.summary).toContain("ci9");
    await expect(handleSave(client, { type: "bogus", content: "x" })).rejects.toThrow(/type.*url.*text/i);
    await expect(handleSave(client, { type: "url", content: "  " })).rejects.toThrow(/content.*required/i);
  });

  it("handleSave rejects oversized content before the network", async () => {
    const client = { save: vi.fn() };
    await expect(handleSave(client, { type: "text", content: "x".repeat(100_001) })).rejects.toThrow(/100000/);
    expect(client.save).not.toHaveBeenCalled();
  });

  it("handleListWorkspaces lists workspaces with role", async () => {
    const client = { listWorkspaces: vi.fn().mockResolvedValue({ workspaces: [{ id: "w1", kind: "personal", name: "Personal", role: "admin" }] }) };
    const out = await handleListWorkspaces(client);
    expect(out.summary).toContain("Personal");
    expect(out.summary).toContain("role=admin");
  });
});

describe("TOOLS catalogue", () => {
  it("exposes three tools with osborn_ prefix, descriptions, and handlers", () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      "osborn_knowledge_search",
      "osborn_knowledge_save",
      "osborn_knowledge_list_workspaces",
    ]);
    for (const t of TOOLS) {
      expect(t.name.startsWith("osborn_")).toBe(true);
      expect(t.description.length).toBeGreaterThan(20);
      expect(typeof t.handler).toBe("function");
      expect(t.annotations).toBeTruthy();
    }
    // search + list are read-only; save is not
    expect(TOOLS.find((t) => t.name === "osborn_knowledge_search").annotations.readOnlyHint).toBe(true);
    expect(TOOLS.find((t) => t.name === "osborn_knowledge_save").annotations.readOnlyHint).toBe(false);
  });
});

describe("server.js wiring (structural)", () => {
  const SRC = readMcp("src/server.js");
  it("registers every TOOL over stdio via the MCP SDK", () => {
    expect(SRC).toMatch(/McpServer/);
    expect(SRC).toMatch(/StdioServerTransport/);
    expect(SRC).toMatch(/for \(const tool of TOOLS\)/);
    expect(SRC).toMatch(/server\.registerTool\(/);
  });
  it("returns errors as MCP error results instead of crashing the tool call", () => {
    expect(SRC).toMatch(/isError: true/);
  });
  it("declares SDK + zod deps and a bin entry", () => {
    const pkg = JSON.parse(readMcp("package.json"));
    expect(pkg.dependencies["@modelcontextprotocol/sdk"]).toBeTruthy();
    expect(pkg.dependencies.zod).toBeTruthy();
    expect(pkg.bin["osborn-knowledge-mcp"]).toBe("src/server.js");
    expect(pkg.type).toBe("module");
    const root = JSON.parse(readFileSync(resolve(__dirname, "../../..", "package.json"), "utf-8"));
    expect(root.workspaces).toContain("apps/knowledge-mcp");
  });
});
