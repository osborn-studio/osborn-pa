// __tests__/knowledge-workspaces-route.test.js — structural guards for the
// OSBORN Knowledge API workspace endpoints.

import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { GET as getWorkspaces } from "../app/api/knowledge/workspaces/route.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, "..", rel), "utf-8");

describe("/api/knowledge/workspaces", () => {
  const SRC = read("app/api/knowledge/workspaces/route.js");
  it("GET requires an authenticated user with the workspaces grant, provisions the personal workspace, and lists", () => {
    expect(SRC).toMatch(/export async function GET[\s\S]*?authenticatedUser\(request, \{ feature: "workspaces" \}\)/);
    expect(SRC).not.toContain("INBOX_TOKEN");
    expect(SRC).not.toContain('Access-Control-Allow-Origin": "*');
    expect(SRC).toMatch(/ensurePersonalWorkspace\(scope\)/);
    expect(SRC).toMatch(/listWorkspaces\(scope\)/);
  });
  it("rejects an unauthenticated request before reading", async () => {
    vi.stubEnv("INTEGRATION_TOKEN", "");
    vi.stubEnv("OWNER_USER_ID", "");
    const response = await getWorkspaces(new Request("http://localhost/api/knowledge/workspaces"));
    expect(response.status).toBe(401);
  });
  it("POST validates name and creates a workspace", () => {
    expect(SRC).toMatch(/name is required/);
    expect(SRC).toMatch(/name\.length > 120/);
    expect(SRC).toMatch(/createWorkspace\(\{ name/);
  });
});

describe("/api/knowledge/workspaces/members", () => {
  const SRC = read("app/api/knowledge/workspaces/members/route.js");
  it("validates the role against ROLES and adds the member", () => {
    expect(SRC).toMatch(/authenticatedUser\(request, \{ feature: "workspaces" \}\)/);
    expect(SRC).not.toContain("INBOX_TOKEN");
    expect(SRC).not.toContain('Access-Control-Allow-Origin": "*');
    expect(SRC).toMatch(/ROLES\.includes\(role\)/);
    expect(SRC).toMatch(/addMember\(workspaceId, memberId, role, scope\)/);
  });
});

describe("/api/knowledge/workspaces/assign", () => {
  const SRC = read("app/api/knowledge/workspaces/assign/route.js");
  it("requires a workspace and content identity before assigning", () => {
    expect(SRC).toMatch(/authenticatedUser\(request, \{ feature: "workspaces" \}\)/);
    expect(SRC).not.toContain("INBOX_TOKEN");
    expect(SRC).not.toContain('Access-Control-Allow-Origin": "*');
    expect(SRC).toMatch(/workspaceId is required/);
    expect(SRC).toMatch(/provide contentItemId, or url\/title/);
    expect(SRC).toMatch(/assignContentToWorkspace\(ciId, workspaceId, scope\)/);
  });
});

describe("save flow lands items in the personal workspace", () => {
  it("persistCanonical stamps the personal workspace (best-effort)", () => {
    const SRC = read("app/api/lib/knowledge/canonical-store.js");
    expect(SRC).toMatch(/stampPersonalWorkspaceIfUnassigned\(item\.id, scope\)/);
    expect(SRC).toMatch(/workspaceId/);
  });
});
