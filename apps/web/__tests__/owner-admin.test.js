// __tests__/owner-admin.test.js — P0-b2-B (second-user design §3.1 "admin 引导", §3.2 "保持 ownerAdmin"):
// the owner-only routes accept an admin session (profiles.role = 'admin', read through the service
// client, fail closed) or the private server-to-server credential (INTEGRATION_TOKEN or the
// registered service_principal:owner_integration). Everything else is 401 (no principal) or 403.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ownerAdmin, OWNER_ADMIN_PRINCIPALS } from "../app/api/lib/auth/integration-auth.js";

const INBOX = "synthetic-inbox-token";
const INTEG = "synthetic-integration-token";
const CRON = "synthetic-cron-secret";
const ADMIN = "00000000-0000-4000-8000-00000000000a";
const GUEST = "00000000-0000-4000-8000-00000000000b";

function req(auth, url = "http://localhost/api/inbox") {
  const headers = new Headers();
  if (auth) headers.set("authorization", auth);
  return new Request(url, { headers });
}

/** Service client stub: profiles.select('role').eq('id', x).maybeSingle() → roles[x]. */
function serviceWith(roles, { error = null, throws = false } = {}) {
  const calls = [];
  const db = {
    from(table) {
      calls.push(["from", table]);
      const chain = {
        select(cols) { calls.push(["select", cols]); return chain; },
        eq(col, value) { calls.push(["eq", col, value]); chain.value = value; return chain; },
        async maybeSingle() {
          if (throws) throw new Error("network");
          if (error) return { data: null, error };
          return { data: chain.value in roles ? { role: roles[chain.value] } : null, error: null };
        },
      };
      return chain;
    },
  };
  return { getServiceSupabaseImpl: async () => db, calls };
}

const session = (userId) => vi.fn(async () => ({ userId, source: "session" }));
const nobody = vi.fn(async () => ({ userId: null, source: null }));

beforeEach(() => {
  vi.stubEnv("INBOX_TOKEN", INBOX);
  vi.stubEnv("INTEGRATION_TOKEN", INTEG);
  vi.stubEnv("CRON_SECRET", CRON);
  vi.stubEnv("OWNER_USER_ID", ADMIN);
});

describe("ownerAdmin", () => {
  it("passes an admin session, checked against profiles.role through the service client", async () => {
    const { getServiceSupabaseImpl, calls } = serviceWith({ [ADMIN]: "admin" });
    const gate = await ownerAdmin(req(null), { resolveAuthorizedUserImpl: session(ADMIN), getServiceSupabaseImpl });
    expect(gate).toMatchObject({ ok: true, userId: ADMIN, via: "session" });
    expect(calls).toEqual([["from", "profiles"], ["select", "role"], ["eq", "id", ADMIN], ]);
  });

  it("passes an admin session even when OWNER_USER_ID is not that user (the role decides, not the env)", async () => {
    vi.stubEnv("OWNER_USER_ID", "");
    const { getServiceSupabaseImpl } = serviceWith({ [ADMIN]: "admin" });
    expect((await ownerAdmin(req(null), { resolveAuthorizedUserImpl: session(ADMIN), getServiceSupabaseImpl })).ok).toBe(true);
  });

  it("refuses a signed-in non-admin with 403", async () => {
    const { getServiceSupabaseImpl } = serviceWith({ [ADMIN]: "admin", [GUEST]: "user" });
    expect(await ownerAdmin(req(null), { resolveAuthorizedUserImpl: session(GUEST), getServiceSupabaseImpl }))
      .toMatchObject({ ok: false, status: 403 });
  });

  it("refuses a session whose profile row is missing with 403", async () => {
    const { getServiceSupabaseImpl } = serviceWith({});
    expect(await ownerAdmin(req(null), { resolveAuthorizedUserImpl: session(ADMIN), getServiceSupabaseImpl }))
      .toMatchObject({ ok: false, status: 403 });
  });

  it.each([
    ["the lookup returns an error", { error: { message: "boom" } }],
    ["the lookup throws", { throws: true }],
  ])("fails closed (403) when %s", async (_label, opts) => {
    const { getServiceSupabaseImpl } = serviceWith({ [ADMIN]: "admin" }, opts);
    expect(await ownerAdmin(req(null), { resolveAuthorizedUserImpl: session(ADMIN), getServiceSupabaseImpl }))
      .toMatchObject({ ok: false, status: 403 });
  });

  it("fails closed (403) when the service client cannot be created", async () => {
    const getServiceSupabaseImpl = async () => { throw new Error("SUPABASE_SERVICE_ROLE_KEY missing"); };
    expect(await ownerAdmin(req(null), { resolveAuthorizedUserImpl: session(ADMIN), getServiceSupabaseImpl }))
      .toMatchObject({ ok: false, status: 403 });
  });

  it("refuses an anonymous request with 401 and never touches the service client", async () => {
    const getServiceSupabaseImpl = vi.fn();
    expect(await ownerAdmin(req(null), { resolveAuthorizedUserImpl: nobody, getServiceSupabaseImpl }))
      .toMatchObject({ ok: false, status: 401 });
    expect(getServiceSupabaseImpl).not.toHaveBeenCalled();
  });

  it("refuses with 401 when identity resolution throws", async () => {
    const boom = async () => { throw new Error("no cookie context"); };
    expect(await ownerAdmin(req(null), { resolveAuthorizedUserImpl: boom })).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses a session/credential conflict with 403", async () => {
    const conflict = async () => ({ userId: null, source: null, error: { code: "PRINCIPAL_CONFLICT", statusCode: 409 } });
    expect(await ownerAdmin(req(null), { resolveAuthorizedUserImpl: conflict })).toMatchObject({ ok: false, status: 403 });
  });

  it("passes the private INTEGRATION_TOKEN bearer without a session or a profile lookup", async () => {
    const resolver = vi.fn(), getServiceSupabaseImpl = vi.fn();
    expect(await ownerAdmin(req(`Bearer ${INTEG}`), { resolveAuthorizedUserImpl: resolver, getServiceSupabaseImpl }))
      .toMatchObject({ ok: true, via: "integration_token" });
    expect(resolver).not.toHaveBeenCalled();
    expect(getServiceSupabaseImpl).not.toHaveBeenCalled();
  });

  it("passes the owner_integration service principal when it resolves to an admin, asking only for that kind", async () => {
    const resolver = vi.fn(async () => ({ userId: ADMIN, source: "service_principal" }));
    const { getServiceSupabaseImpl } = serviceWith({ [ADMIN]: "admin" });
    expect(await ownerAdmin(req(`Bearer ${"S".repeat(43)}`), { resolveAuthorizedUserImpl: resolver, getServiceSupabaseImpl }))
      .toMatchObject({ ok: true, userId: ADMIN, via: "service_principal" });
    expect(resolver.mock.calls[0][1]).toMatchObject({ inboxToken: null, integrationToken: null, cronSecret: null,
      principals: { service_principal: ["owner_integration"] } });
    expect(resolver.mock.calls[0][1].principals.api_token).toBeUndefined();
    expect(OWNER_ADMIN_PRINCIPALS).toEqual({ service_principal: ["owner_integration"] });
  });

  it("refuses a service principal that resolves to a non-admin with 403", async () => {
    const resolver = async () => ({ userId: GUEST, source: "service_principal" });
    const { getServiceSupabaseImpl } = serviceWith({ [GUEST]: "user" });
    expect(await ownerAdmin(req("Bearer x"), { resolveAuthorizedUserImpl: resolver, getServiceSupabaseImpl }))
      .toMatchObject({ ok: false, status: 403 });
  });

  it("refuses a personal api_token (even the admin's own) with 403", async () => {
    const resolver = async () => ({ userId: ADMIN, source: "api_token" });
    const { getServiceSupabaseImpl } = serviceWith({ [ADMIN]: "admin" });
    expect(await ownerAdmin(req("Bearer x"), { resolveAuthorizedUserImpl: resolver, getServiceSupabaseImpl }))
      .toMatchObject({ ok: false, status: 403 });
  });

  // End to end through the real resolver: the shared credentials map to nobody on this gate.
  it("rejects the public inbox token with 401", async () => {
    const getServiceSupabaseImpl = vi.fn();
    expect(await ownerAdmin(req(`Bearer ${INBOX}`), { getServiceSupabaseImpl, getServerSupabaseImpl: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }))
      .toMatchObject({ ok: false, status: 401 });
  });

  it("rejects the cron secret (bearer, query and header) with 401", async () => {
    const opts = { getServiceSupabaseImpl: vi.fn(), getServerSupabaseImpl: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) };
    expect(await ownerAdmin(req(`Bearer ${CRON}`), opts)).toMatchObject({ ok: false, status: 401 });
    expect(await ownerAdmin(req(null, `http://localhost/api/inbox?secret=${CRON}`), opts)).toMatchObject({ ok: false, status: 401 });
    const headers = new Headers({ "x-cron-secret": CRON });
    expect(await ownerAdmin(new Request("http://localhost/api/inbox", { headers }), opts)).toMatchObject({ ok: false, status: 401 });
  });
});
