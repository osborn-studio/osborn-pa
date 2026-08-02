# OSBORN Knowledge MCP server

Knowledge Layer **M5** — exposes the OSBORN canonical knowledge layer as MCP
tools so any agent (Claude Code, Codex, OSBORN PA / Alpha / Hub, or an external
agent) can search, save, and manage workspaces through one interface.

It is a thin **HTTP client** to the OSBORN Knowledge API (`/api/knowledge/*`),
authenticated with a single bearer token — no direct DB coupling, so it runs
anywhere the API is reachable.

## Tools

| Tool | What it does |
|------|--------------|
| `osborn_knowledge_search` | Grain-level search (lexical / vector / **hybrid**). Returns citation-ready hits with source provenance (canonical_id, item title/url). |
| `osborn_knowledge_save` | Ingest a URL or text note. Deduplicates by stable canonical identity, lands it in the caller's personal workspace, returns the canonical_id. |
| `osborn_knowledge_list_workspaces` | List the caller's workspaces (personal + org) with their role. |

## Run

```bash
npm install
OSBORN_KNOWLEDGE_URL=https://your-pa-host \
OSBORN_KNOWLEDGE_TOKEN=$INTEGRATION_TOKEN \
npm start
```

Register with an MCP client (stdio), e.g. Claude Code `.mcp.json`:

```json
{
  "mcpServers": {
    "osborn-knowledge": {
      "command": "node",
      "args": ["apps/knowledge-mcp/src/server.js"],
      "env": {
        "OSBORN_KNOWLEDGE_URL": "https://your-pa-host",
        "OSBORN_KNOWLEDGE_TOKEN": "..."
      }
    }
  }
}
```

Inspect locally: `npm run inspect`.

## Layout

- `src/client.js` — injectable HTTP client (unit-tested).
- `src/tools.js` — tool handlers + catalogue, SDK-free (unit-tested).
- `src/server.js` — MCP SDK / stdio wiring; zod input schemas.

Tests live in `apps/web/__tests__/knowledge-mcp.test.js` (runs in the main
vitest suite).
