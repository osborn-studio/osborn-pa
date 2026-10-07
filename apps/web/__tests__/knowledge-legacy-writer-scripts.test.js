// Legacy direct saved_urls writers are retired before the legacy write fence activates
// (knowledge loop item 6): they refuse with a fixed code before any env, network or vault access.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const run = (script, arg) => spawnSync(process.execPath, [fileURLToPath(new URL(`../scripts/${script}`, import.meta.url)), arg], {
  encoding: "utf8",
  env: { PATH: process.env.PATH, HOME: "/nonexistent", SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY: "x", OPENAI_API_KEY: "x" },
  timeout: 10000,
});

describe("retired legacy knowledge writer scripts", () => {
  it.each([
    ["extract-article.mjs", "https://example.com/article", "/api/knowledge-save"],
    ["import-document.mjs", "/nonexistent/file.pdf", "/api/knowledge-save"],
  ])("%s refuses with KNOWLEDGE_LEGACY_WRITER_RETIRED", (script, arg, use) => {
    const out = run(script, arg);
    expect(out.status).toBe(2);
    expect(JSON.parse(out.stderr.trim().split("\n").pop())).toEqual({ ok: false, code: "KNOWLEDGE_LEGACY_WRITER_RETIRED", use });
    expect(out.stdout).toBe("");
  });
});
