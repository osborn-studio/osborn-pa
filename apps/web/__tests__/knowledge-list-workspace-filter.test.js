// __tests__/knowledge-list-workspace-filter.test.js — structural guards for the
// workspace-aware knowledge list filter + the frontend wiring.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, "..", rel), "utf-8");

describe("knowledge-list route workspace filter", () => {
  const SRC = read("app/api/knowledge-list/route.js");
  it("reads the workspace param and resolves its saved_url ids", () => {
    expect(SRC).toMatch(/searchParams\.get\("workspace"\)/);
    expect(SRC).toMatch(/workspaceSavedUrlIds\(workspace, scope\)/);
  });
  it("restricts the query to those ids (empty → no matches, not unfiltered)", () => {
    expect(SRC).toMatch(/member && savedUrlIds\.length \? savedUrlIds : \[NO_MATCH\]/);
    expect(SRC).toMatch(/query\.in\("id", workspaceIds\)/);
  });
});

describe("knowledge page wires the switcher to the list filter", () => {
  const SRC = read("app/knowledge/page.js");
  it("only an org workspace filters the list; personal keeps the full library", () => {
    expect(SRC).toMatch(/activeWorkspace\?\.kind === 'org' \? activeWorkspace\.id : null/);
    expect(SRC).toMatch(/if \(workspaceFilterId\) p\.set\('workspace', workspaceFilterId\)/);
  });
  it("switching a workspace resets the page and refetches", () => {
    expect(SRC).toContain('onChange={handleWorkspaceChange}');
    expect(SRC).toContain('useCallback((ws) => { setActiveWorkspace(ws); setPage(1); }, [])');
    expect(SRC).toMatch(/workspaceFilterId, requestedOpenId/); // in fetchArticles deps
  });
  it("skips the offline cache prelude under a workspace filter", () => {
    expect(SRC).toMatch(/if \(!workspaceFilterId\) \{/);
  });
});

describe("assign path links saved_url_id for filtering", () => {
  it("resolveOrCreateContentItem forwards only an owner-validated savedUrlId", () => {
    const src = read("app/api/lib/knowledge/canonical-store.js");
    expect(src).toMatch(/\.eq\("id", savedUrlId\)[\s\S]*?\.eq\("user_id", scope\.userId\)/);
    expect(src).toMatch(/savedUrlId: ownedSavedUrlId/);
  });
  it("assign route + frontend pass savedUrlId", () => {
    expect(read("app/api/knowledge/workspaces/assign/route.js")).toMatch(/resolveOrCreateContentItem\(\{ title, url, content, savedUrlId \}, scope\)/);
    expect(read("components/knowledge/workspaces.js")).toMatch(/savedUrlId: article\?\.id \|\| null/);
  });
});
