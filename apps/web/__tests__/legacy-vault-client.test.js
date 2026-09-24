import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { tryDirectVaultWrite } from "../app/api/lib/knowledge/legacy-vault-client.js";
let server, calls, writeStatus;
beforeEach(async () => {
  calls = []; writeStatus = 200;
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private"); vi.stubEnv("INBOX_TOKEN", "synthetic-public"); vi.stubEnv("NEXT_PUBLIC_INBOX_TOKEN", "synthetic-public");
  server = createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    calls.push({ url: req.url, authorization: req.headers.authorization, body });
    if (req.url === "/api/obsidian-write/health") res.writeHead(200).end("ready");
    else if (writeStatus === 307) res.writeHead(307, { location: "/redirect-target" }).end();
    else res.writeHead(writeStatus).end("synthetic response");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("OBSIDIAN_WRITE_URL", `http://127.0.0.1:${server.address().port}`);
});
afterEach(async () => {
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  vi.unstubAllEnvs();
});
it("sends a private replace request over real loopback HTTP", async () => {
  expect(await tryDirectVaultWrite("synthetic.md", "Synthetic engineering sample")).toEqual({ written: true });
  expect(calls).toHaveLength(2); expect(calls[0].authorization).toBeUndefined();
  expect(calls[1].authorization).toBe("Bearer synthetic-private");
  expect(JSON.parse(calls[1].body)).toEqual({ path: "synthetic.md", content: "Synthetic engineering sample", mode: "replace" });
});
it("does not follow a redirect with credentials or content", async () => {
  writeStatus = 307;
  expect(await tryDirectVaultWrite("synthetic.md", "Synthetic content")).toMatchObject({ written: false });
  expect(calls.map((c) => c.url)).toEqual(["/api/obsidian-write/health", "/api/obsidian-write"]);
});
it("reports an HTTP rejection without claiming materialization", async () => {
  writeStatus = 503; expect(await tryDirectVaultWrite("synthetic.md", "Synthetic content")).toMatchObject({ written: false });
});
it("makes no HTTP call with only a public token", async () => {
  vi.stubEnv("INTEGRATION_TOKEN", "");
  expect(await tryDirectVaultWrite("synthetic.md", "Synthetic content")).toEqual({ written: false, blockedReason: "private_writer_unavailable", outcome: "not_attempted" });
  expect(calls).toEqual([]);
});
it("rejects whitespace around a private token instead of normalizing auth differently", async () => {
  vi.stubEnv("INTEGRATION_TOKEN", " synthetic-private ");
  expect(await tryDirectVaultWrite("synthetic.md", "Synthetic content")).toEqual({ written: false, blockedReason: "private_writer_unavailable", outcome: "not_attempted" });
  expect(calls).toEqual([]);
});
