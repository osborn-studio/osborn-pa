// __tests__/understand-owner-integration.test.js — P0-c (Codex round 1, P1): the registered
// owner_integration service principal must pass the WHOLE /api/understand path — privilegedAuth and
// the canonical identity resolution behind it — exactly like INTEGRATION_TOKEN, so the Telegram
// webhook and the Feishu adapter keep working once OWNER_INTEGRATION_TOKEN is configured.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashToken } from "../app/api/lib/auth/api-token.js";

vi.mock("../app/api/lib/llm", () => ({ callLLM: vi.fn() }));
vi.mock("../app/api/lib/memory", () => ({ getMemory: vi.fn().mockResolvedValue([]), appendMemory: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../lib/supabase/server.js", () => ({ getServerSupabase: vi.fn(async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } })) }));
vi.mock("../app/api/lib/auth/principal-observation.js", () => ({ observePrincipal: vi.fn() }));
const state = vi.hoisted(() => ({ principals: {} }));
vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getServiceSupabase: () => ({
    rpc: vi.fn(async (name, { p_hash } = {}) => ({ data: name === "resolve_service_principal" ? state.principals[p_hash] ?? { ok: false, code: "NOT_FOUND" } : { ok: false }, error: null })),
    // ownerAdmin: profiles.role = 'admin' only for the owner.
    from: () => { const q = { select: () => q, eq: (_c, id) => { q.id = id; return q; }, maybeSingle: async () => ({ data: q.id === OWNER ? { role: "admin" } : null, error: null }) }; return q; },
  }),
  getSupabase: () => ({}),
}));
import { POST } from "../app/api/understand/route.js";
import { callLLM } from "../app/api/lib/llm";
import { observePrincipal } from "../app/api/lib/auth/principal-observation.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const successor = "S".repeat(43); // test-only token shape
const request = (token) => new Request("http://localhost:3000/api/understand", {
  method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  body: JSON.stringify({ input: "明天下午三点开会", input_type: "text", context: { chat_id: "1" } }),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("OWNER_USER_ID", OWNER); vi.stubEnv("INTEGRATION_TOKEN", "legacy-private"); vi.stubEnv("INBOX_TOKEN", "public");
  vi.stubEnv("LOCAL_FIRST_CANONICAL", "enabled"); vi.stubEnv("OPENAI_API_KEY", "sk-test");
  callLLM.mockResolvedValue({ ok: true, data: { type: "unknown", data: {} } });
  state.principals = { [hashToken(successor)]: { ok: true, id: "55555555-5555-4555-8555-555555555555", kind: "owner_integration", tenant_scope: { users: [OWNER] } } };
});
afterEach(() => vi.unstubAllEnvs());

describe("/api/understand with the owner_integration successor credential", () => {
  it("passes both the privileged gate and the canonical identity resolution as the owner", async () => {
    const res = await POST(request(successor));
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
    expect(res.status).toBeLessThan(500);
    expect(observePrincipal).not.toHaveBeenCalled(); // native: nothing legacy to retire
  });
  it("the legacy INTEGRATION_TOKEN still works; a principal scoped to another user and an unknown token do not", async () => {
    expect([401, 403]).not.toContain((await POST(request("legacy-private"))).status);
    state.principals[hashToken(successor)].tenant_scope = { users: [OTHER] };
    expect((await POST(request(successor))).status).toBe(403); // resolves, but to a non-admin
    expect((await POST(request("U".repeat(43)))).status).toBe(401);
    expect((await POST(request("public"))).status).toBe(401);
  });
});
