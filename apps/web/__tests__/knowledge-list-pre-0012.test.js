// __tests__/knowledge-list-pre-0012.test.js
// knowledge-list must stay usable BEFORE migration 0012 adds the lifecycle
// columns, so the candidate can deploy ahead of the production migration
// (which is gated behind the credential-rotation incident closing).

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getSupabase: vi.fn(),
  applyReadScope: (query) => query,
}));
vi.mock("../app/api/lib/auth/integration-auth.js", () => ({
  privilegedAuth: vi.fn(async () => true),
}));
vi.mock("../app/api/lib/auth/resolve-user.js", () => ({
  resolveAuthorizedUser: vi.fn(async () => ({ userId: "owner-1" })),
  buildScope: () => ({ userId: "owner-1", scopeReads: false }),
}));

import { GET } from "../app/api/knowledge-list/route.js";
import { getSupabase } from "../app/api/lib/knowledge/supabase.js";

// Minimal Supabase query stub that rejects any select naming corpus_state,
// mimicking a production DB without migration 0012.
function stubWithoutLifecycle() {
  const rows = [{ id: "k1", url: "https://e.com", tags: ["AI"], obsidian_path: "05-knowledge/a.md" }];
  const builder = (selectStr) => {
    const missing = /corpus_state/.test(selectStr || "");
    const b = {
      _err: missing ? { message: 'column saved_urls.corpus_state does not exist' } : null,
      not: () => b, is: () => b, like: () => b, contains: () => b, ilike: () => b, eq: () => b,
      order: () => b, range: () => b, limit: () => (missing ? { error: b._err } : { error: null, data: rows }),
      then: undefined,
    };
    // Resolve as a thenable for `await query`
    b.then = (resolve) => resolve(missing ? { data: null, count: null, error: b._err } : { data: rows, count: rows.length, error: null });
    return b;
  };
  return { from: () => ({ select: (s) => builder(s) }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  // reset the module-level probe cache by re-importing is overkill; the probe
  // caches false on first miss which is exactly the pre-0012 path under test.
});

describe("knowledge-list pre-0012 fail-soft", () => {
  it("returns 200 with lifecycle defaults when corpus_state is absent", async () => {
    getSupabase.mockReturnValue(stubWithoutLifecycle());
    const res = await GET(new Request("http://localhost:3000/api/knowledge-list?limit=1", {
      headers: { authorization: "Bearer integ" },
    }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(Array.isArray(json.articles)).toBe(true);
    expect(json.pending_review_count).toBe(0);
    if (json.articles.length) {
      expect(json.articles[0].corpus_state).toBe("pending");
      expect(json.articles[0].action_state).toBe("pending");
    }
  });
});
