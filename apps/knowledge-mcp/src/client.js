// apps/knowledge-mcp/src/client.js
//
// OSBORN Knowledge API client for the MCP server. A thin, injectable HTTP
// wrapper over the /api/knowledge/* endpoints — the MCP server calls these so
// any agent (Claude Code, Codex, OSBORN PA/Alpha/Hub) reaches the same
// canonical knowledge layer with one auth token.
//
// Env: OSBORN_KNOWLEDGE_URL (base, default http://localhost:3000),
//      OSBORN_KNOWLEDGE_TOKEN (Bearer INBOX_TOKEN).

export class OsbornKnowledgeClient {
  constructor({ baseUrl, token, fetch: fetchFn } = {}) {
    this.baseUrl = (baseUrl || process.env.OSBORN_KNOWLEDGE_URL || "http://localhost:3000").replace(/\/+$/, "");
    this.token = token || process.env.OSBORN_KNOWLEDGE_TOKEN || process.env.INBOX_TOKEN || "";
    this.fetch = fetchFn || globalThis.fetch;
  }

  async _request(method, path, { query, body } = {}) {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));
    const res = await this.fetch(url.toString(), {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.token}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    if (!res.ok) {
      const msg = json?.error || `HTTP ${res.status}`;
      const err = new Error(`OSBORN Knowledge API ${method} ${path} failed: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  /** Grain search. mode: lexical | vector | hybrid (default hybrid). */
  search(query, { mode = "hybrid", limit = 10 } = {}) {
    return this._request("GET", "/api/knowledge/search", { query: { q: query, mode, limit } });
  }

  /** Ingest a url or text into the canonical knowledge layer. */
  save({ type, content, channel = "mcp" }) {
    return this._request("POST", "/api/knowledge-save", { body: { type, content, channel } });
  }

  /** List the caller's workspaces (provisions the personal workspace). */
  listWorkspaces() {
    return this._request("GET", "/api/knowledge/workspaces");
  }
}
