// apps/knowledge-mcp/src/tools.js
//
// Tool handlers for the OSBORN Knowledge MCP server. Kept separate from the
// SDK wiring (server.js) so the logic is unit-testable without the transport.
// Each handler takes (client, args) and returns { summary, data } — server.js
// renders that into an MCP tool result (text + structuredContent).

function clampLimit(n, def = 10) {
  const v = Number.parseInt(n, 10);
  if (!Number.isFinite(v)) return def;
  return Math.min(Math.max(v, 1), 50);
}

export async function handleSearch(client, args = {}) {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) throw new Error("`query` is required. Provide a natural-language search string.");
  if (query.length > 500) throw new Error("`query` must be 500 characters or fewer.");
  const mode = ["lexical", "vector", "hybrid"].includes(args.mode) ? args.mode : "hybrid";
  const limit = clampLimit(args.limit);
  const res = await client.search(query, { mode, limit });
  const hits = res.hits || [];
  const summary = hits.length
    ? `${hits.length} grain(s) for "${query}" [${res.mode || mode}]:\n` +
      hits.map((h, i) => `  ${i + 1}. [${h.kind}] ${h.text}${h.item?.title ? `  — ${h.item.title}` : ""}`).join("\n")
    : `No grains matched "${query}".`;
  return { summary, data: res };
}

export async function handleSave(client, args = {}) {
  const type = args.type === "url" || args.type === "text" ? args.type : null;
  const content = typeof args.content === "string" ? args.content.trim() : "";
  if (!type) throw new Error("`type` must be 'url' or 'text'.");
  if (!content) throw new Error("`content` is required (the URL, or the note text).");
  if (content.length > 100_000) throw new Error("`content` must be 100000 characters or fewer.");
  const res = await client.save({ type, content, channel: args.channel || "mcp" });
  const canonical = res.canonical || {};
  const summary =
    `Saved (${res.status || "ok"}): ${res.title || content}\n` +
    `  canonical_id: ${canonical.canonical_id || "—"}` +
    (canonical.content_item_id ? `\n  content_item_id: ${canonical.content_item_id}` : "");
  return { summary, data: res };
}

export async function handleListWorkspaces(client) {
  const res = await client.listWorkspaces();
  const ws = res.workspaces || [];
  const summary = ws.length
    ? `${ws.length} workspace(s):\n` + ws.map((w) => `  • ${w.name} [${w.kind}] role=${w.role} (${w.id})`).join("\n")
    : "No workspaces.";
  return { summary, data: res };
}

// Tool catalogue — consumed by server.js to register with the MCP SDK.
export const TOOLS = [
  {
    name: "osborn_knowledge_search",
    title: "Search OSBORN knowledge",
    description:
      "Search the OSBORN canonical knowledge layer at the grain level (a claim, data point, quote, or conclusion). Returns citation-ready hits with source provenance (canonical_id, item title/url). Default mode 'hybrid' fuses lexical + semantic retrieval.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    handler: handleSearch,
  },
  {
    name: "osborn_knowledge_save",
    title: "Save to OSBORN knowledge",
    description:
      "Ingest a URL or a text note into the OSBORN canonical knowledge layer. Deduplicates by stable canonical identity and lands the item in the caller's personal workspace. Returns the canonical_id.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: handleSave,
  },
  {
    name: "osborn_knowledge_list_workspaces",
    title: "List OSBORN workspaces",
    description:
      "List the workspaces the caller belongs to (personal cockpit + any org workspaces), with the caller's role in each. Provisions the personal workspace on first use.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    handler: handleListWorkspaces,
  },
];
