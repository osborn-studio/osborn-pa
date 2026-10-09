// __tests__/integration-auth.test.js — shared dual-token bearer gate.
// Trusted-integration routes must accept the private INTEGRATION_TOKEN or
// the shared INBOX_TOKEN so the two credentials can rotate independently
// (the inbox token is public via NEXT_PUBLIC_INBOX_TOKEN).

import { describe, it, expect, beforeEach } from "vitest";
import {
  integrationBearerAuth,
  privilegedBearerAuth,
  privilegedAuth,
} from "../app/api/lib/auth/integration-auth.js";

const INBOX = "shared-inbox-token";
const INTEG = "private-integration-token";

function req(auth) {
  const headers = new Map();
  if (auth) headers.set("authorization", auth);
  return { headers: { get: (k) => headers.get(k.toLowerCase()) ?? null } };
}

describe("integrationBearerAuth", () => {
  beforeEach(() => {
    vi.stubEnv("INBOX_TOKEN", INBOX);
    vi.stubEnv("INTEGRATION_TOKEN", INTEG);
  });

  it("accepts the shared INBOX_TOKEN bearer", () => {
    expect(integrationBearerAuth(req(`Bearer ${INBOX}`))).toBe(true);
  });

  it("accepts the private INTEGRATION_TOKEN bearer", () => {
    expect(integrationBearerAuth(req(`Bearer ${INTEG}`))).toBe(true);
  });

  it("rejects a token matching neither credential", () => {
    expect(integrationBearerAuth(req("Bearer nope"))).toBe(false);
  });

  it("rejects a missing authorization header", () => {
    expect(integrationBearerAuth(req(null))).toBe(false);
  });

  it("still accepts INBOX_TOKEN when INTEGRATION_TOKEN is unset", () => {
    vi.stubEnv("INTEGRATION_TOKEN", "");
    expect(integrationBearerAuth(req(`Bearer ${INBOX}`))).toBe(true);
  });

  it("accepts INTEGRATION_TOKEN when INBOX_TOKEN is unset", () => {
    vi.stubEnv("INBOX_TOKEN", "");
    expect(integrationBearerAuth(req(`Bearer ${INTEG}`))).toBe(true);
  });

  it("rejects everything when neither env is configured", () => {
    vi.stubEnv("INBOX_TOKEN", "");
    vi.stubEnv("INTEGRATION_TOKEN", "");
    expect(integrationBearerAuth(req("Bearer anything"))).toBe(false);
    expect(integrationBearerAuth(req("Bearer "))).toBe(false);
  });
});

describe("privilegedBearerAuth / privilegedAuth", () => {
  beforeEach(() => {
    vi.stubEnv("INBOX_TOKEN", INBOX);
    vi.stubEnv("INTEGRATION_TOKEN", INTEG);
    vi.stubEnv("OWNER_USER_ID", "user-1");
  });

  const sessionYes = async () => ({ userId: "user-1", source: "session" });
  const sessionOther = async () => ({ userId: "user-2", source: "session" });
  const sessionNo = async () => ({ userId: null, source: null });

  it("privilegedBearerAuth accepts only the integration token", () => {
    expect(privilegedBearerAuth(req(`Bearer ${INTEG}`))).toBe(true);
    expect(privilegedBearerAuth(req(`Bearer ${INBOX}`))).toBe(false);
    expect(privilegedBearerAuth(req(null))).toBe(false);
  });

  it("privilegedAuth accepts the integration bearer without a session", async () => {
    expect(await privilegedAuth(req(`Bearer ${INTEG}`), { resolveAuthorizedUserImpl: sessionNo })).toBe(true);
  });

  it("privilegedAuth REJECTS the public inbox token even with no session", async () => {
    expect(await privilegedAuth(req(`Bearer ${INBOX}`), { resolveAuthorizedUserImpl: sessionNo })).toBe(false);
  });

  it("privilegedAuth accepts the configured owner session", async () => {
    expect(await privilegedAuth(req(null), { resolveAuthorizedUserImpl: sessionYes })).toBe(true);
  });

  it("privilegedAuth rejects an authenticated non-owner session", async () => {
    expect(await privilegedAuth(req(null), { resolveAuthorizedUserImpl: sessionOther })).toBe(false);
  });

  it("privilegedAuth fails closed for sessions when OWNER_USER_ID is unset", async () => {
    vi.stubEnv("OWNER_USER_ID", "");
    expect(await privilegedAuth(req(null), { resolveAuthorizedUserImpl: sessionYes })).toBe(false);
  });

  it("privilegedAuth rejects when there is no bearer and no session", async () => {
    expect(await privilegedAuth(req(null), { resolveAuthorizedUserImpl: sessionNo })).toBe(false);
  });

  it("privilegedAuth accepts the owner_integration service principal resolved to the owner, and asks the resolver for exactly that kind", async () => {
    const resolver = vi.fn(async () => ({ userId: "user-1", source: "service_principal" }));
    expect(await privilegedAuth(req("Bearer AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), { resolveAuthorizedUserImpl: resolver })).toBe(true);
    expect(resolver.mock.calls[0][1]).toMatchObject({ inboxToken: null, integrationToken: null, cronSecret: null,
      principals: { service_principal: ["owner_integration"] } });
    expect(resolver.mock.calls[0][1].principals.api_token).toBeUndefined();
  });

  it("privilegedAuth rejects a service principal or personal token that does not resolve to the owner", async () => {
    const other = async () => ({ userId: "user-2", source: "service_principal" });
    expect(await privilegedAuth(req("Bearer x"), { resolveAuthorizedUserImpl: other })).toBe(false);
    const token = async () => ({ userId: "user-1", source: "api_token" });
    expect(await privilegedAuth(req("Bearer x"), { resolveAuthorizedUserImpl: token })).toBe(false);
  });

  it("privilegedAuth fails closed when session resolution throws", async () => {
    const boom = async () => { throw new Error("no cookie context"); };
    expect(await privilegedAuth(req(null), { resolveAuthorizedUserImpl: boom })).toBe(false);
  });
});
