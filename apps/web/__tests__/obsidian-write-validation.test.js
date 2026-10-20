import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, rm, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const session = vi.hoisted(() => ({ userId: null, source: null }));
vi.mock("../app/api/lib/auth/resolve-user.js", () => ({
  resolveAuthorizedUser: async () => session,
}));
// ownerAdmin reads profiles.role through the service client: only "synthetic-owner" is an admin.
vi.mock("../app/api/lib/knowledge/supabase.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getServiceSupabase: () => ({ from: () => { const q = { select: () => q, eq: (_c, id) => { q.id = id; return q; },
    maybeSingle: async () => ({ data: q.id === "synthetic-owner" ? { role: "admin" } : { role: "user" }, error: null }) }; return q; } }),
}));
let root, POST, GET;
const original = "# Synthetic note\nKeep this text.\n";
beforeEach(async () => {
  session.userId = null; session.source = null;
  root = await mkdtemp(join(tmpdir(), "pa-writer-validation-"));
  await writeFile(join(root, "note.md"), original);
  vi.stubEnv("OBSIDIAN_VAULT_PATH", root);
  vi.stubEnv("OBSIDIAN_WRITER_HOST", "local-persistent");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private");
  vi.stubEnv("INBOX_TOKEN", "synthetic-public");
  vi.stubEnv("NEXT_PUBLIC_INBOX_TOKEN", "synthetic-public");
  vi.stubEnv("OWNER_USER_ID", "");
  vi.resetModules();
  ({ POST } = await import("../app/api/obsidian-write/route.js"));
  ({ GET } = await import("../app/api/obsidian-write/health/route.js"));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });
function request(body, headers = {}) {
  return new Request("http://localhost/api/obsidian-write", {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer synthetic-private", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const valid = { path: "note.md", content: "New synthetic text", mode: "append" };
async function unchanged() {
  expect(await readFile(join(root, "note.md"), "utf8")).toBe(original);
  expect(await readdir(root)).toEqual(["note.md"]);
}
it.each([null, [], 7, true, {}, { ...valid, mode: "typo" }, { ...valid, mode: null }, { ...valid, mode: "" }, { ...valid, section: null },
  { ...valid, path: 7 }, { ...valid, path: "a\u0000b" }, { ...valid, path: "." },
  { ...valid, content: false }, { ...valid, content: "\ud800" },
  { ...valid, mode: "section" }, { ...valid, mode: "section", section: 7 },
  { ...valid, mode: "section", section: "not a heading" },
  { ...valid, mode: "section", section: "## Good\n## Other" },
  { ...valid, mode: "append-to-section", section: "####### Invalid" },
].map((body) => [body]))("rejects invalid input before touching files: %j", async (body) => {
  expect((await POST(request(body))).status).toBe(400); await unchanged();
});
it.each([
  { ...valid, content: "界".repeat(349526) },
  { ...valid, path: "a".repeat(4097) },
  { ...valid, mode: "section", section: "## " + "a".repeat(1022) },
])("limits UTF-8 field bytes", async (body) => {
  expect((await POST(request(body))).status).toBe(413); await unchanged();
});
it("accepts exactly 1 MiB of content and omitted append mode", async () => {
  const response = await POST(request({ path: "new.md", content: "a".repeat(1048576) }));
  expect(response.status).toBe(200);
  expect((await readFile(join(root, "new.md"))).length).toBe(1048577);
});
it("bounds a chunked body despite understated Content-Length", async () => {
  let cancelled = false, chunks = 0;
  const stream = new ReadableStream({
    pull(controller) { if (chunks++ < 34) controller.enqueue(new Uint8Array(65536).fill(32)); else controller.close(); },
    cancel() { cancelled = true; },
  });
  const req = new Request("http://localhost/api/obsidian-write", {
    method: "POST", duplex: "half", body: stream,
    headers: { authorization: "Bearer synthetic-private", "content-type": "application/json", "content-length": "1" },
  });
  expect((await POST(req)).status).toBe(413); expect(cancelled).toBe(true); await unchanged();
});
it("rejects malformed JSON and invalid UTF-8", async () => {
  expect((await POST(request("{"))).status).toBe(400);
  const req = request(valid);
  const bad = new Request(req.url, { method: "POST", headers: req.headers, body: new Uint8Array([0xff]) });
  expect((await POST(bad)).status).toBe(400); await unchanged();
});
it.each(["INBOX_TOKEN", "NEXT_PUBLIC_INBOX_TOKEN"])("disables writer when private token equals %s", async (key) => {
  vi.stubEnv(key, "synthetic-private");
  const response = await POST(request(valid));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "vault_writer_unavailable" });
  expect((await GET()).status).toBe(503); await unchanged();
});
it.each([
  ["OBSIDIAN_WRITER_HOST", ""], ["OBSIDIAN_VAULT_PATH", ""],
  ["OBSIDIAN_VAULT_PATH", "relative/vault"], ["OBSIDIAN_VAULT_PATH", "/"], ["VERCEL", "1"],
])("rejects unavailable host configuration %s=%s", async (key, value) => {
  vi.stubEnv(key, value);
  expect((await POST(request(valid))).status).toBe(503);
  expect((await GET()).status).toBe(503); await unchanged();
});
it("does not create an absent configured root", async () => {
  vi.stubEnv("OBSIDIAN_VAULT_PATH", join(root, "missing"));
  expect((await POST(request(valid))).status).toBe(503);
  expect((await GET()).status).toBe(503); await unchanged();
});
it("checks auth before consuming the body or exposing writer readiness", async () => {
  vi.stubEnv("OBSIDIAN_WRITER_HOST", "");
  const req = request("{", { authorization: "Bearer synthetic-public" });
  expect((await POST(req)).status).toBe(401);
  expect(req.bodyUsed).toBe(false);
  await unchanged();
});
it("reports readiness for an explicitly configured existing local root", async () => {
  expect((await GET()).status).toBe(200);
  expect((await POST(request(valid))).status).toBe(200);
});

it("supports owner sessions but still rejects public/private token collision", async () => {
  vi.stubEnv("OWNER_USER_ID", "synthetic-owner");
  session.userId = "synthetic-owner"; session.source = "session";
  expect((await POST(request(valid, { authorization: "" }))).status).toBe(200);
  vi.stubEnv("INBOX_TOKEN", "synthetic-private");
  expect((await POST(request(valid, { authorization: "" }))).status).toBe(503);
});
it("rejects traversal and a leaf symlink without changing the target", async () => {
  expect((await POST(request({ ...valid, path: "../escape.md" }))).status).toBe(400);
  await symlink(join(root, "note.md"), join(root, "alias.md"));
  expect((await POST(request({ ...valid, path: "alias.md" }))).status).toBe(400);
  expect(await readFile(join(root, "note.md"), "utf8")).toBe(original);
});
it("rejects a symlink root", async () => {
  await symlink(root, join(root, "alias"));
  vi.stubEnv("OBSIDIAN_VAULT_PATH", join(root, "alias"));
  expect((await POST(request(valid))).status).toBe(503);
  expect((await GET()).status).toBe(503);
  expect(await readFile(join(root, "note.md"), "utf8")).toBe(original);
});
it("accepts UTF-8 split across stream chunks with no Content-Length", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ ...valid, content: "合成工程样例" }));
  let offset = 0;
  const body = new ReadableStream({ pull(c) {
    if (offset < bytes.length) c.enqueue(bytes.slice(offset, ++offset)); else c.close();
  } });
  const response = await POST(new Request("http://localhost/api/obsidian-write", {
    method: "POST", duplex: "half", body, headers: { authorization: "Bearer synthetic-private" },
  }));
  expect(response.status).toBe(200);
  expect(await readFile(join(root, "note.md"), "utf8")).toContain("合成工程样例");
});
it("redacts incoming stream errors without changing files", async () => {
  const body = new ReadableStream({ start(c) { c.error(new Error("synthetic-private-path")); } });
  const response = await POST(new Request("http://localhost/api/obsidian-write", {
    method: "POST", duplex: "half", body, headers: { authorization: "Bearer synthetic-private" },
  }));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "invalid_write_request" }); await unchanged();
});

it("checks the same normalized root that writes use", async () => {
  vi.stubEnv("OBSIDIAN_VAULT_PATH", root + "/missing/..");
  expect((await GET()).status).toBe(200);
  expect((await POST(request(valid))).status).toBe(200);
  expect(await readFile(join(root, "note.md"), "utf8")).toContain(valid.content);
});
it("enforces raw body size independently of decoded content", async () => {
  const prefix = JSON.stringify({ ...valid, padding: "" });
  const exact = JSON.stringify({ ...valid, padding: "x".repeat(2097152 - Buffer.byteLength(prefix)) });
  expect(Buffer.byteLength(exact)).toBe(2097152);
  expect((await POST(request(exact))).status).toBe(200);
  expect((await POST(request(exact + " "))).status).toBe(413);
});
it("counts escaped JSON wire bytes even when decoded emoji content fits", async () => {
  const escaped = '{"path":"note.md","content":"' + "\\ud83d\\ude00".repeat(175000) + '"}';
  expect(Buffer.byteLength(JSON.parse(escaped).content)).toBeLessThan(1048576);
  expect((await POST(request(escaped))).status).toBe(413); await unchanged();
});

it("never accepts public bearer with private token missing, and reports no configured auth", async () => {
  vi.stubEnv("INTEGRATION_TOKEN", "");
  expect((await POST(request(valid, { authorization: "Bearer synthetic-public" }))).status).toBe(401);
  expect((await GET()).status).toBe(503); await unchanged();
});
it("supports owner-session-only deployments without a private integration token", async () => {
  vi.stubEnv("INTEGRATION_TOKEN", ""); vi.stubEnv("OWNER_USER_ID", "synthetic-owner");
  session.userId = "synthetic-owner"; session.source = "session";
  expect((await GET()).status).toBe(200);
  expect((await POST(request(valid, { authorization: "" }))).status).toBe(200);
  session.userId = "other-user";
  expect((await POST(request(valid, { authorization: "" }))).status).toBe(403); // signed in, not an admin
});
