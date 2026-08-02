#!/usr/bin/env node
// apps/knowledge-mcp/src/server.js
//
// OSBORN Knowledge MCP server (stdio). Exposes the canonical knowledge layer as
// tools any MCP client can call — Claude Code, Codex, or the OSBORN PA/Alpha/Hub
// agents. Thin transport glue over src/tools.js (unit-tested separately).
//
// Run: OSBORN_KNOWLEDGE_URL=... OSBORN_KNOWLEDGE_TOKEN=... node src/server.js

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { OsbornKnowledgeClient } from "./client.js";
import { TOOLS } from "./tools.js";

// Zod input schemas, keyed by tool name (kept here so tools.js stays SDK-free).
const INPUT_SCHEMAS = {
  osborn_knowledge_search: {
    query: z.string().min(1).max(500).describe("Natural-language search string."),
    mode: z.enum(["lexical", "vector", "hybrid"]).optional().describe("Retrieval mode (default hybrid)."),
    limit: z.number().int().min(1).max(50).optional().describe("Max hits (default 10)."),
  },
  osborn_knowledge_save: {
    type: z.enum(["url", "text"]).describe("Whether `content` is a URL or a text note."),
    content: z.string().min(1).max(100_000).describe("The URL to clip, or the note text to save."),
    channel: z.string().max(64).optional().describe("Origin channel label (default 'mcp')."),
  },
  osborn_knowledge_list_workspaces: {},
};

function toResult({ summary, data }) {
  return { content: [{ type: "text", text: summary }], structuredContent: data ?? {} };
}

export function buildServer(client = new OsbornKnowledgeClient()) {
  const server = new McpServer({ name: "osborn-knowledge", version: "0.1.0" });
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: INPUT_SCHEMAS[tool.name] || {},
        annotations: tool.annotations,
      },
      async (args) => {
        try {
          return toResult(await tool.handler(client, args || {}));
        } catch (err) {
          return { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
        }
      },
    );
  }
  return server;
}

async function main() {
  const server = buildServer();
  await server.connect(new StdioServerTransport());
  // eslint-disable-next-line no-console
  console.error("[osborn-knowledge-mcp] ready on stdio");
}

// Only auto-start when run directly (not when imported by tests).
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error("[osborn-knowledge-mcp] fatal:", e);
    process.exit(1);
  });
}
