import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";

const state = vi.hoisted(() => ({ allowed: true, readError: null, writeError: null }));
vi.mock("../app/api/lib/auth/integration-auth.js", () => ({
  ownerAdmin: async () => (state.allowed ? { ok: true, status: 200 } : { ok: false, status: 401, error: "Unauthorized" }),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    readFile: vi.fn(async (...args) => {
      if (state.readError && String(args[0]).endsWith("note.md")) throw state.readError;
      return actual.readFile(...args);
    }),
    writeFile: vi.fn(async (...args) => {
      if (state.writeError) throw state.writeError;
      return actual.writeFile(...args);
    }),
  };
});
const fs = await vi.importActual("node:fs/promises");
const wrapped = await import("node:fs/promises");
const original = "# Synthetic diary\n\n## Reflection\nOriginal text\n\n## Later\nKeep this too\n";
let root;
let POST;
let log;

beforeEach(async () => {
  state.allowed = true;
  state.readError = null;
  state.writeError = null;
  root = await fs.mkdtemp(join(tmpdir(), "pa-vault-read-safety-"));
  await fs.writeFile(join(root, "note.md"), original);
  vi.stubEnv("OBSIDIAN_VAULT_PATH", root);
  vi.stubEnv("OBSIDIAN_WRITER_HOST", "local-persistent");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private");
  vi.stubEnv("INBOX_TOKEN", "synthetic-public");
  vi.stubEnv("NEXT_PUBLIC_INBOX_TOKEN", "synthetic-public");
  vi.resetModules();
  ({ POST } = await import("../app/api/obsidian-write/route.js"));
  wrapped.writeFile.mockClear();
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await fs.chmod(join(root, "note.md"), 0o600).catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function request(body = {}) {
  return new Request("http://localhost/api/obsidian-write", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "note.md", content: "New text", mode: "append", ...body }),
  });
}
function fault(code) {
  return Object.assign(new Error(`Private path ${root}/note.md and synthetic sensitive text`), { code });
}

for (const code of ["EACCES", "EIO", "ENOTDIR"]) {
  for (const mode of ["append", "replace", "section", "append-to-section"]) {
    it(`preserves the real file when ${mode} encounters ${code}`, async () => {
      state.readError = fault(code);
      const response = await POST(request({ mode, section: "## Reflection" }));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "vault_write_failed" });
      expect(wrapped.writeFile).not.toHaveBeenCalled();
      expect(await fs.readFile(join(root, "note.md"), "utf8")).toBe(original);
      expect(log.mock.calls).toEqual([["[obsidian-write] vault_write_failed"]]);
    });
  }
}

it.skipIf(process.getuid?.() === 0)("rejects an actual filesystem permission error without changing the note", async () => {
  await fs.chmod(join(root, "note.md"), 0o000);
  const response = await POST(request());
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "vault_write_failed" });
  expect(wrapped.writeFile).not.toHaveBeenCalled();
  expect(log.mock.calls).toEqual([["[obsidian-write] vault_write_failed"]]);
  await fs.chmod(join(root, "note.md"), 0o600);
  expect(await fs.readFile(join(root, "note.md"), "utf8")).toBe(original);
});

it("redacts a write failure from the response and server log", async () => {
  state.writeError = fault("ENOSPC");
  const response = await POST(request());
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "vault_write_failed" });
  expect(log.mock.calls).toEqual([["[obsidian-write] vault_write_failed"]]);
  expect(await fs.readFile(join(root, "note.md"), "utf8")).toBe(original);
});

it("creates a missing note on ENOENT", async () => {
  const response = await POST(request({ path: "new/note.md" }));
  expect(response.status).toBe(200);
  expect(wrapped.writeFile).toHaveBeenCalledTimes(1);
  expect(await response.json()).toEqual({ ok: true, path: "new/note.md", bytes: 9 });
  expect(await fs.readFile(join(root, "new/note.md"), "utf8")).toBe("New text\n");
});

it.each([
  ["append", original.trimEnd() + "\n\nNew text\n"],
  ["replace", "New text"],
  ["section", "# Synthetic diary\n\n## Reflection\nNew text\n\n## Later\nKeep this too\n"],
  // Preserve the existing section separator formatting in this safety-only patch.
  ["append-to-section", "# Synthetic diary\n\n## Reflection\nOriginal text\nNew text\n## Later\nKeep this too\n"],
])("preserves successful %s behavior", async (mode, expected) => {
  const response = await POST(request({ mode, section: "## Reflection" }));
  expect(response.status).toBe(200);
  expect(wrapped.writeFile).toHaveBeenCalledTimes(1);
  expect(await response.json()).toEqual({ ok: true, path: "note.md", bytes: Buffer.byteLength(expected) });
  expect(await fs.readFile(join(root, "note.md"), "utf8")).toBe(expected);
});

it("does not write when authentication fails", async () => {
  state.allowed = false;
  expect((await POST(request())).status).toBe(401);
  expect(wrapped.writeFile).not.toHaveBeenCalled();
  expect(await fs.readFile(join(root, "note.md"), "utf8")).toBe(original);
});

it("redacts real path failure before writing a note", async () => {
  await fs.writeFile(join(root, "blocked"), "A file, not a directory");
  const response = await POST(request({ path: "blocked/note.md" }));
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: "vault_write_failed" });
  expect(log.mock.calls).toEqual([["[obsidian-write] vault_write_failed"]]);
  expect(wrapped.writeFile).not.toHaveBeenCalled();
  expect(await fs.readFile(join(root, "blocked"), "utf8")).toBe("A file, not a directory");
});
