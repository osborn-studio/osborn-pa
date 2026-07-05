// __tests__/knowledge-workspaces-route.test.js — structural guards for the
// OSBORN Knowledge API workspace endpoints.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, "..", rel), "utf-8");

describe("/api/knowledge/workspaces", () => {
  const SRC = read("app/api/knowledge/workspaces/route.js");
  it("GET requires auth, provisions the personal workspace, and lists", () => {
    expect(SRC).toMatch(/export async function GET[\s\S]*?if \(!auth\(request\)\)/);
    expect(SRC).toMatch(/ensurePersonalWorkspace\(scope\)/);
    expect(SRC).toMatch(/listWorkspaces\(scope\)/);
  });
  it("POST validates name and creates a workspace", () => {
    expect(SRC).toMatch(/name is required/);
    expect(SRC).toMatch(/createWorkspace\(\{ name/);
  });
});

describe("/api/knowledge/workspaces/members", () => {
  const SRC = read("app/api/knowledge/workspaces/members/route.js");
  it("validates the role against ROLES and adds the member", () => {
    expect(SRC).toMatch(/ROLES\.includes\(role\)/);
    expect(SRC).toMatch(/addMember\(workspaceId, memberId, role, scope\)/);
  });
});

describe("/api/knowledge/workspaces/assign", () => {
  const SRC = read("app/api/knowledge/workspaces/assign/route.js");
  it("requires both ids and delegates to assignContentToWorkspace", () => {
    expect(SRC).toMatch(/contentItemId and workspaceId are required/);
    expect(SRC).toMatch(/assignContentToWorkspace\(contentItemId, workspaceId, scope\)/);
  });
});

describe("save flow lands items in the personal workspace", () => {
  it("persistCanonical stamps the personal workspace (best-effort)", () => {
    const SRC = read("app/api/lib/knowledge/canonical-store.js");
    expect(SRC).toMatch(/stampPersonalWorkspaceIfUnassigned\(item\.id, scope\)/);
    expect(SRC).toMatch(/workspaceId/);
  });
});
