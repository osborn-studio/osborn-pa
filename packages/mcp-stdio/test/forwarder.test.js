import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INITIALIZE, INITIALIZED, json, makeToken, runCli, runSession, startStub } from "./helpers.js";

let token;
let stubs;
beforeEach(() => { token = makeToken(); stubs = []; });
afterEach(async () => { await Promise.all(stubs.map((s) => s.close())); });

const stub = async (handler) => { const s = await startStub(handler); stubs.push(s); return s; };
const env = (s, extra = {}) => ({ PA_AGENT_TOKEN: token, PA_BASE_URL: s.url, ...extra });

// A server that behaves per the contract for the three message kinds.
const contractHandler = (negotiated = "2025-06-18") => (req, body, res) => {
  if (body && body.method === "initialize") {
    return json(res, 200, { jsonrpc: "2.0", id: body.id, result: { protocolVersion: negotiated, capabilities: { tools: {} }, serverInfo: { name: "osborn-pa", version: "0" } } });
  }
  if (body && (body.id === undefined || body.method === undefined)) { res.writeHead(202); return res.end(); }
  return json(res, 200, { jsonrpc: "2.0", id: body.id, result: { echoed: body.method } });
};

describe("success path", () => {
  it("POSTs verbatim to /api/mcp with the contract headers and writes the 200 body as one line", async () => {
    const s = await stub(contractHandler());
    const raw = JSON.stringify(INITIALIZE);
    const out = await runSession({ env: env(s) }, [raw]);
    expect(out.code).toBe(0);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0].id).toBe(1);
    expect(out.lines[0].result.protocolVersion).toBe("2025-06-18");
    const [req] = s.requests;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("/api/mcp");
    expect(req.raw).toBe(raw); // forwarded as-is
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.headers.accept).toBe("application/json");
    expect(req.headers.authorization).toBe(`Bearer ${token}`);
    expect(req.headers["mcp-protocol-version"]).toBeUndefined(); // not on initialize itself
    expect(req.headers["user-agent"]).toMatch(/^osborn-pa-mcp\//);
  });

  it("emits nothing for a 202 notification", async () => {
    const s = await stub(contractHandler());
    const out = await runSession({ env: env(s) }, [INITIALIZED]);
    expect(out.code).toBe(0);
    expect(out.stdout).toBe("");
    expect(s.requests).toHaveLength(1);
  });

  it("sets MCP-Protocol-Version from the initialize result on every later request (tracked, not hardcoded)", async () => {
    const s = await stub(contractHandler("2031-01-02"));
    const cli = runCli({ env: env(s) });
    cli.send(INITIALIZE);
    await cli.waitForLines(1);
    cli.send(INITIALIZED);
    cli.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    await cli.waitForLines(2);
    cli.end();
    await cli.exited;
    expect(s.requests[0].headers["mcp-protocol-version"]).toBeUndefined();
    expect(s.requests[1].headers["mcp-protocol-version"]).toBe("2031-01-02");
    expect(s.requests[2].headers["mcp-protocol-version"]).toBe("2031-01-02");
  });

  it("re-serialises a pretty-printed body onto a single line", async () => {
    const s = await stub((req, body, res) => json(res, 200, JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { a: 1, text: "line1\nline2  " } }, null, 2)));
    const out = await runSession({ env: env(s) }, [{ jsonrpc: "2.0", id: 7, method: "ping" }]);
    expect(out.stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(out.lines[0].result.text).toBe("line1\nline2  ");
  });

  it("honours a trailing slash and path prefix in PA_BASE_URL", async () => {
    const s = await stub(contractHandler());
    await runSession({ env: { PA_AGENT_TOKEN: token, PA_BASE_URL: `${s.url}/prefix/` } }, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(s.requests[0].url).toBe("/prefix/api/mcp");
  });
});

describe("status to JSON-RPC error mapping", () => {
  const table = [
    [401, "Unauthorized", { headers: { "www-authenticate": 'Bearer realm="osborn-pa", error="invalid_token"' }, body: { code: "UNAUTHORIZED" } }],
    [403, "Forbidden", { body: { code: "ORIGIN_FORBIDDEN" } }],
    [405, "Method Not Allowed", { body: "" }],
    [406, "Not Acceptable", { body: { code: "NOT_ACCEPTABLE" } }],
    [413, "Payload Too Large", { body: { code: "PAYLOAD_TOO_LARGE" } }],
    [429, "Too Many Requests", { body: { code: "RATE_LIMITED", retry_after_s: 17 } }],
    [500, "Internal Server Error", { body: "<html>boom</html>" }],
    [503, "Service Unavailable", { body: { code: "TEMPORARILY_UNAVAILABLE" } }],
  ];

  for (const [status, text, opts] of table) {
    it(`${status} -> -32000 with data.http_status and the request id`, async () => {
      const s = await stub((req, body, res) => json(res, status, opts.body, opts.headers));
      const out = await runSession({ env: env(s) }, [{ jsonrpc: "2.0", id: "req-" + status, method: "tools/call", params: {} }]);
      expect(out.code).toBe(0);
      expect(out.lines).toHaveLength(1);
      const msg = out.lines[0];
      expect(msg.jsonrpc).toBe("2.0");
      expect(msg.id).toBe("req-" + status);
      expect(msg.error.code).toBe(-32000);
      expect(msg.error.message).toBe(text);
      expect(msg.error.data.http_status).toBe(status);
      if (typeof opts.body === "object") expect(msg.error.data.code).toBe(opts.body.code);
      else expect(msg.error.data.code).toBeUndefined();
      if (status === 429) expect(msg.error.data.retry_after_s).toBe(17);
      if (status === 401) expect(msg.error.data.www_authenticate).toContain("invalid_token");
      expect(msg.result).toBeUndefined();
    });
  }

  it("uses the Retry-After header when the body has no retry_after_s", async () => {
    const s = await stub((req, body, res) => json(res, 429, { code: "RATE_LIMITED" }, { "retry-after": "9" }));
    const out = await runSession({ env: env(s) }, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(out.lines[0].error.data.retry_after_s).toBe(9);
  });

  it("surfaces an upstream JSON-RPC error (e.g. 400 batch rejection) under data.upstream", async () => {
    const s = await stub((req, body, res) => json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch requests are not supported" } }));
    const out = await runSession({ env: env(s) }, ['[{"jsonrpc":"2.0","id":1,"method":"ping"}]']);
    expect(s.requests[0].raw).toBe('[{"jsonrpc":"2.0","id":1,"method":"ping"}]'); // forwarded untouched
    expect(out.lines[0].id).toBeNull();
    expect(out.lines[0].error.code).toBe(-32000);
    expect(out.lines[0].error.data).toMatchObject({ http_status: 400, upstream: { code: -32600 } });
  });

  it("does not follow redirects and never replays the token to the redirect target", async () => {
    const other = await stub((req, body, res) => json(res, 200, { jsonrpc: "2.0", id: 1, result: {} }));
    const s = await stub((req, body, res) => { res.writeHead(307, { location: `${other.url}/api/mcp` }); res.end(); });
    const out = await runSession({ env: env(s) }, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(out.lines[0].error.data.http_status).toBe(307);
    expect(other.requests).toHaveLength(0);
  });

  it("maps a connection failure to http_status 0", async () => {
    const s = await startStub(() => {});
    const url = s.url;
    await s.close();
    const out = await runSession({ env: { PA_AGENT_TOKEN: token, PA_BASE_URL: url } }, [{ jsonrpc: "2.0", id: 5, method: "tools/list" }]);
    expect(out.code).toBe(0);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0].id).toBe(5);
    expect(out.lines[0].error.code).toBe(-32000);
    expect(out.lines[0].error.data).toMatchObject({ http_status: 0, code: "NETWORK_ERROR" });
  });

  it("maps a request timeout to http_status 0 / TIMEOUT", async () => {
    const s = await stub(() => new Promise(() => {})); // never answers
    const out = await runSession({ env: env(s, { PA_REQUEST_TIMEOUT_MS: "200" }) }, [{ jsonrpc: "2.0", id: 5, method: "tools/list" }]);
    expect(out.lines[0].error.data).toMatchObject({ http_status: 0, code: "TIMEOUT" });
  });

  it("turns a 200 with a non-JSON body into an error instead of garbage on stdout", async () => {
    const s = await stub((req, body, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<html>captive portal</html>"); });
    const out = await runSession({ env: env(s) }, [{ jsonrpc: "2.0", id: 3, method: "ping" }]);
    expect(out.lines[0]).toMatchObject({ id: 3, error: { code: -32000, data: { http_status: 200, code: "INVALID_RESPONSE" } } });
  });

  it("answers a request that unexpectedly got 202 instead of leaving the host waiting", async () => {
    const s = await stub((req, body, res) => { res.writeHead(202); res.end(); });
    const out = await runSession({ env: env(s) }, [{ jsonrpc: "2.0", id: 9, method: "ping" }]);
    expect(out.lines[0]).toMatchObject({ id: 9, error: { code: -32000, data: { http_status: 202 } } });
  });
});

describe("notifications, host responses and unparseable input", () => {
  it("writes nothing to stdout when a notification fails (no id to answer); reports on stderr", async () => {
    const s = await stub((req, body, res) => json(res, 401, { code: "UNAUTHORIZED" }));
    const out = await runSession({ env: env(s) }, [INITIALIZED]);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain("401");
  });

  it("forwards a host response to a server request and stays silent on 202", async () => {
    const s = await stub(contractHandler());
    const out = await runSession({ env: env(s) }, [{ jsonrpc: "2.0", id: "srv-1", result: {} }]);
    expect(s.requests).toHaveLength(1);
    expect(out.stdout).toBe("");
  });

  it("answers an unparseable line with -32700 and does not forward it", async () => {
    const s = await stub(contractHandler());
    const out = await runSession({ env: env(s) }, ["{not json", ""]);
    expect(out.lines).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }]);
    expect(s.requests).toHaveLength(0);
  });
});

describe("concurrency", () => {
  it("keeps ids attached to the right responses when replies interleave", async () => {
    const s = await stub(async (req, body, res) => {
      // Higher ids answer first.
      await new Promise((r) => setTimeout(r, (6 - body.id) * 60));
      json(res, 200, { jsonrpc: "2.0", id: body.id, result: { n: body.id * 10 } });
    });
    const cli = runCli({ env: env(s) });
    for (let id = 1; id <= 5; id += 1) cli.send({ jsonrpc: "2.0", id, method: "tools/call", params: { n: id } });
    const lines = await cli.waitForLines(5);
    cli.end();
    const { code } = await cli.exited;
    expect(code).toBe(0);
    expect(lines.map((l) => l.id)).not.toEqual([1, 2, 3, 4, 5]); // really interleaved
    for (const line of lines) expect(line.result.n).toBe(line.id * 10);
    expect(new Set(lines.map((l) => l.id)).size).toBe(5);
  });

  it("on stdin EOF waits for in-flight requests before exiting", async () => {
    const s = await stub(async (req, body, res) => { await new Promise((r) => setTimeout(r, 300)); json(res, 200, { jsonrpc: "2.0", id: body.id, result: {} }); });
    const out = await runSession({ env: env(s) }, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(out.code).toBe(0);
    expect(out.lines).toHaveLength(1);
  });
});

describe("token handling", () => {
  it("exits non-zero with a clear message when PA_AGENT_TOKEN is missing", async () => {
    const out = await runSession({ env: {}, inheritToken: false }, []);
    expect(out.code).not.toBe(0);
    expect(out.stderr).toContain("PA_AGENT_TOKEN is not set");
    expect(out.stdout).toBe("");
  });

  it.each([
    ["too short", () => makeToken().slice(0, 42)],
    ["too long", () => makeToken() + "A"],
    ["bad alphabet", () => makeToken().slice(0, 42) + "+"],
    ["whitespace", () => makeToken().slice(0, 42) + " "],
  ])("rejects a malformed token (%s) without echoing it", async (_, make) => {
    const bad = make();
    const out = await runSession({ env: { PA_AGENT_TOKEN: bad } }, []);
    expect(out.code).not.toBe(0);
    expect(out.stderr).toContain("43 base64url");
    expect(out.stderr).not.toContain(bad.trim());
    expect(out.stdout).toBe("");
  });

  it("refuses to send the bearer token over plain http to a non-local host", async () => {
    const out = await runSession({ env: { PA_AGENT_TOKEN: token, PA_BASE_URL: "http://example.com" } }, []);
    expect(out.code).not.toBe(0);
    expect(out.stderr).toContain("https");
  });

  it("rejects PA_BASE_URL with embedded credentials or a query string", async () => {
    for (const url of ["https://user:pw@example.com", "https://example.com/?token=x"]) {
      const out = await runSession({ env: { PA_AGENT_TOKEN: token, PA_BASE_URL: url } }, []);
      expect(out.code).not.toBe(0);
    }
  });

  it("never prints the token to stdout or stderr, including --verbose runs and every error path", async () => {
    const statuses = [200, 202, 401, 429, 500];
    for (const status of statuses) {
      const s = await stub((req, body, res) => {
        if (status === 202) { res.writeHead(202); return res.end(); }
        if (status === 200) return json(res, 200, { jsonrpc: "2.0", id: body.id, result: {} });
        return json(res, status, { code: "X" }, { "www-authenticate": 'Bearer realm="osborn-pa"' });
      });
      const out = await runSession({ env: env(s), args: ["--verbose"] }, [
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        INITIALIZED,
        "{broken",
      ]);
      expect(out.stdout).not.toContain(token);
      expect(out.stderr).not.toContain(token);
    }
    const dead = await startStub(() => {}); const url = dead.url; await dead.close();
    const out = await runSession({ env: { PA_AGENT_TOKEN: token, PA_BASE_URL: url }, args: ["--verbose"] }, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(out.stdout + out.stderr).not.toContain(token);
  });

  it("redacts the token if a hostile upstream echoes it in an error body field we surface", async () => {
    const s = await stub((req, body, res) => json(res, 401, { code: token.slice(0, 20), error: { code: -1, message: `bad ${token}` } }));
    const out = await runSession({ env: env(s), args: ["--verbose"] }, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(out.stdout).not.toContain(token);
    expect(out.stderr).not.toContain(token);
  });

  it("--verbose logs method names and statuses on stderr only, never bodies", async () => {
    const s = await stub((req, body, res) => json(res, 200, { jsonrpc: "2.0", id: body.id, result: { secretish: "RESULT-BODY-MARKER" } }));
    const out = await runSession({ env: env(s), args: ["--verbose"] }, [{ jsonrpc: "2.0", id: 1, method: "tools/list", params: { q: "PARAM-MARKER" } }]);
    expect(out.stderr).toContain("tools/list");
    expect(out.stderr).toContain("200");
    expect(out.stderr).not.toContain("RESULT-BODY-MARKER");
    expect(out.stderr).not.toContain("PARAM-MARKER");
    // stdout carries only protocol messages
    for (const line of out.stdout.trimEnd().split("\n")) expect(() => JSON.parse(line)).not.toThrow();
  });

  it("without --verbose stderr stays quiet on success", async () => {
    const s = await stub(contractHandler());
    const out = await runSession({ env: env(s) }, [INITIALIZE]);
    expect(out.stderr).toBe("");
  });
});

describe("cli surface", () => {
  it("--help documents the environment and exits 0 without needing a token", async () => {
    const out = await runSession({ args: ["--help"], inheritToken: false }, []);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("PA_AGENT_TOKEN");
    expect(out.stdout).toContain("PA_BASE_URL");
  });

  it("rejects unknown arguments", async () => {
    const out = await runSession({ args: ["--wat"], env: { PA_AGENT_TOKEN: token } }, []);
    expect(out.code).not.toBe(0);
    expect(out.stderr).toContain("unknown argument");
  });
});
