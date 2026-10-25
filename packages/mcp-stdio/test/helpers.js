import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

export const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));

// Generated per run so no token-like literal ever lives in the repository.
export const makeToken = () => randomBytes(32).toString("base64url");

export function json(res, status, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(text);
}

// Local stub of the POST /api/mcp contract. `handler(req, parsedBody, res, record)` decides the reply.
export async function startStub(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = undefined;
      }
      const record = { method: req.method, url: req.url, headers: req.headers, raw, body };
      requests.push(record);
      try {
        await handler(req, body, res, record);
      } catch (error) {
        json(res, 500, { code: "STUB_FAILURE", message: String(error) });
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

// Spawn the CLI as a child process. Returns helpers to feed stdin and await stdout lines.
export function runCli({ env = {}, args = [], inheritToken = true } = {}) {
  const childEnv = { PATH: process.env.PATH, ...env };
  if (!inheritToken) delete childEnv.PA_AGENT_TOKEN;
  const child = spawn(process.execPath, [CLI, ...args], { env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  const waiters = [];
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => { stdout += d; waiters.forEach((w) => w()); });
  child.stderr.on("data", (d) => { stderr += d; });
  const exited = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));

  const lines = () => stdout.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));

  return {
    child,
    send: (message) => child.stdin.write(`${typeof message === "string" ? message : JSON.stringify(message)}\n`),
    end: () => child.stdin.end(),
    exited,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    lines,
    async waitForLines(count, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      while (lines().length < count) {
        if (Date.now() > deadline) throw new Error(`timeout waiting for ${count} stdout lines; got ${lines().length}: ${stdout}`);
        await new Promise((resolve) => { waiters.push(resolve); setTimeout(resolve, 25); });
      }
      return lines();
    },
  };
}

// Run to completion: send messages, close stdin, wait for exit.
export async function runSession(opts, messages) {
  const cli = runCli(opts);
  for (const message of messages) cli.send(message);
  cli.end();
  const exit = await cli.exited;
  return {
    ...exit,
    get lines() { return cli.lines(); }, // lazy: --help/--version print plain text
    stdout: cli.stdout,
    stderr: cli.stderr,
  };
}

export const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
};
export const INITIALIZED = { jsonrpc: "2.0", method: "notifications/initialized" };
