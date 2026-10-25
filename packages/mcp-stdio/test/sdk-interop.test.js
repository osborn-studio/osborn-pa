import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CLI, json, makeToken, startStub } from "./helpers.js";

// Drives the forwarder with the official MCP client so the framing (newline-delimited JSON,
// no Content-Length) is checked against a real host implementation, not just our own helper.
let stub;
afterEach(async () => { await stub?.close(); });

describe("official MCP SDK client over the forwarder", () => {
  it("initialize, tools/list and tools/call round-trip against the HTTP stub", async () => {
    const token = makeToken();
    stub = await startStub((req, body, res) => {
      if (body.method === "initialize") {
        return json(res, 200, { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } } });
      }
      if (body.id === undefined) { res.writeHead(202); return res.end(); }
      if (body.method === "tools/list") {
        return json(res, 200, { jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "pa.whoami", description: "who", inputSchema: { type: "object", properties: {} } }] } });
      }
      if (body.method === "tools/call") {
        return json(res, 200, { jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "ok" }] } });
      }
      return json(res, 200, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
    });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI],
      env: { PATH: process.env.PATH, PA_AGENT_TOKEN: token, PA_BASE_URL: stub.url },
      stderr: "pipe",
    });
    const client = new Client({ name: "interop-test", version: "0" });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual(["pa.whoami"]);
      const result = await client.callTool({ name: "pa.whoami", arguments: {} });
      expect(result.content[0].text).toBe("ok");
    } finally {
      await client.close();
    }
    const versions = stub.requests.map((r) => r.headers["mcp-protocol-version"]);
    expect(versions[0]).toBeUndefined();
    expect(versions.slice(1).every((v) => v === "2025-06-18")).toBe(true);
    expect(stub.requests.every((r) => r.headers.authorization === `Bearer ${token}`)).toBe(true);
  });

  it("surfaces a gateway 401 to the SDK client as an error rather than hanging", async () => {
    const token = makeToken();
    stub = await startStub((req, body, res) => json(res, 401, { code: "UNAUTHORIZED" }, { "www-authenticate": 'Bearer realm="osborn-pa", error="invalid_token"' }));
    const transport = new StdioClientTransport({
      command: process.execPath, args: [CLI],
      env: { PATH: process.env.PATH, PA_AGENT_TOKEN: token, PA_BASE_URL: stub.url }, stderr: "pipe",
    });
    const client = new Client({ name: "interop-test", version: "0" });
    await expect(client.connect(transport)).rejects.toMatchObject({ code: -32000, data: { http_status: 401 } });
    await client.close().catch(() => {});
  });
});
