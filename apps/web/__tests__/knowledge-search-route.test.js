// __tests__/knowledge-search-route.test.js — structural guards for the
// OSBORN Knowledge API grain-search endpoint + its migration.

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { GET } from "../app/api/knowledge/search/route.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, "..", rel), "utf-8");

describe("/api/knowledge/search route", () => {
  const SRC = read("app/api/knowledge/search/route.js");

  it("requires the privileged owner/integration gate on GET", () => {
    expect(SRC).toMatch(/export async function GET[\s\S]*?privilegedAuth\(request\)/);
    expect(SRC).not.toContain("INBOX_TOKEN");
    expect(SRC).not.toContain('Access-Control-Allow-Origin": "*');
  });

  it("rejects an unauthenticated request before searching", async () => {
    vi.stubEnv("INTEGRATION_TOKEN", "");
    vi.stubEnv("OWNER_USER_ID", "");
    const response = await GET(new Request("http://localhost/api/knowledge/search?q=private"));
    expect(response.status).toBe(401);
  });

  it("resolves and scopes by user", () => {
    expect(SRC).toMatch(/resolveUserIdOrOwner\(request\)/);
    expect(SRC).toMatch(/buildScope\(\{ userId \}\)/);
  });

  it("reads q/query + clamps the limit", () => {
    expect(SRC).toMatch(/searchParams\.get\(["']q["']\)/);
    expect(SRC).toMatch(/q\.length > 500/);
    expect(SRC).toMatch(/Math\.min\(Math\.max\(limitRaw, 1\), 100\)/);
  });

  it("supports mode=lexical|vector|hybrid, defaulting to hybrid", () => {
    expect(SRC).toMatch(/\["lexical", "vector", "hybrid"\]\.includes/);
    expect(SRC).toMatch(/searchGrainsHybrid\(q, scope, \{ limit \}\)/);
    expect(SRC).toMatch(/count:\s*result\.hits\.length/);
  });
});

describe("migration 0022 lexical search", () => {
  const SQL = read("scripts/migrations/0022-grain-lexical-search.sql");

  it("adds a generated tsvector column + GIN index", () => {
    expect(SQL).toMatch(/add column if not exists text_search tsvector/);
    expect(SQL).toMatch(/generated always as/);
    expect(SQL).toMatch(/using gin\(text_search\)/);
  });

  it("defines a user-scoped, rank-ordered search_grains RPC", () => {
    expect(SQL).toMatch(/create or replace function search_grains\(p_user_id uuid, p_query text/);
    expect(SQL).toMatch(/g\.user_id = p_user_id/); // scoped (under where or and)
    expect(SQL).toMatch(/order by rank desc/);
    expect(SQL).toMatch(/ts_rank_cd/);
  });
});
