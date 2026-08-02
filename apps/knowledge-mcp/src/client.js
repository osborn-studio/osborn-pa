// apps/knowledge-mcp/src/client.js
//
// OSBORN Knowledge API client for the MCP server. A thin, injectable HTTP
// wrapper over the /api/knowledge/* endpoints — the MCP server calls these so
// any agent (Claude Code, Codex, OSBORN PA/Alpha/Hub) reaches the same
// canonical knowledge layer with one auth token.
//
// Env: OSBORN_KNOWLEDGE_URL (base, default http://localhost:3000),
//      OSBORN_KNOWLEDGE_TOKEN (private INTEGRATION_TOKEN).

const DEFAULT_TIMEOUT_MS = 10_000;

function normalizeBaseUrl(value) {
  const url = new URL(value);
  const isLocal = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) {
    throw new Error("OSBORN_KNOWLEDGE_URL must use HTTPS (HTTP is allowed only for localhost)");
  }
  if (url.username || url.password) throw new Error("OSBORN_KNOWLEDGE_URL must not contain credentials");
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

export class OsbornKnowledgeClient {
  constructor({ baseUrl, token, fetch: fetchFn, timeoutMs } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl || process.env.OSBORN_KNOWLEDGE_URL || "http://localhost:3000");
    this.token = token !== undefined ? token : process.env.OSBORN_KNOWLEDGE_TOKEN || "";
    this.fetch = fetchFn || globalThis.fetch;
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  }

  async _request(method, path, { query, body } = {}) {
    if (!this.token) throw new Error("OSBORN_KNOWLEDGE_TOKEN is required");
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));
    const res = await this.fetch(url.toString(), {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.token}`,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
    if (!res.ok) {
      const msg = String(json?.error || `HTTP ${res.status}`).slice(0, 200);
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
