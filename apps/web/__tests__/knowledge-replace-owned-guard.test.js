// The legacy overwrite (replaceOwned) never rewrites a saved row whose canonical item already
// carries a revision: Brain requires the revision body to equal saved_urls.content (2026-10-06 audit).
import { describe, expect, it, vi } from "vitest";
import { createKnowledgeRepository } from "../app/api/lib/repositories/knowledge-supabase.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
function fakeSb(importedItem) {
  const ops = [];
  const from = vi.fn((table) => {
    const chain = {
      select: () => chain, limit: () => chain,
      eq: (k, v) => { ops.push([table, "eq", k, v]); return chain; },
      not: (k, op, v) => { ops.push([table, "not", k, op, v]); return chain; },
      update: (patch) => { ops.push([table, "update", patch]); return chain; },
      maybeSingle: async () => (table === "content_item"
        ? { data: importedItem, error: null }
        : { data: { id: "s1", url: "https://e.com/a" }, error: null }),
    };
    return chain;
  });
  return { sb: { from }, ops };
}

describe("replaceOwned", () => {
  it("refuses to overwrite a row whose canonical item carries a revision", async () => {
    const { sb, ops } = fakeSb({ id: "i1" });
    const repo = createKnowledgeRepository({ userId: OWNER }, { supabase: sb });
    await expect(repo.replaceOwned("s1", { title: "t", content: "new body" })).rejects.toMatchObject({ code: "CANONICAL_OVERWRITE_UNSUPPORTED" });
    expect(ops.some(([, op]) => op === "update")).toBe(false);
    expect(ops).toContainEqual(["content_item", "eq", "saved_url_id", "s1"]);
    expect(ops).toContainEqual(["content_item", "not", "current_revision_id", "is", null]);
  });
  it("overwrites a legacy row as before", async () => {
    const { sb, ops } = fakeSb(null);
    const repo = createKnowledgeRepository({ userId: OWNER }, { supabase: sb });
    await expect(repo.replaceOwned("s1", { title: "t", content: "new body" })).resolves.toMatchObject({ id: "s1" });
    expect(ops.some(([table, op]) => table === "saved_urls" && op === "update")).toBe(true);
  });
});
