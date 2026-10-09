// __tests__/owner-integration.test.js — P0-c: owner identity gate and the internal owner bearer.
import { describe, expect, it } from "vitest";
import { isNonOwnerUser, isOwnerUser, ownerIntegrationAuthorization, ownerIntegrationBearer } from "../app/api/lib/auth/owner-integration.js";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";

describe("isOwnerUser / isNonOwnerUser", () => {
  const env = { OWNER_USER_ID: OWNER };
  it("recognises the owner case-insensitively and with whitespace", () => {
    expect(isOwnerUser(OWNER, env)).toBe(true);
    expect(isOwnerUser(OWNER.toUpperCase(), { OWNER_USER_ID: ` ${OWNER} ` })).toBe(true);
    expect(isNonOwnerUser(OWNER, env)).toBe(false);
  });
  it("a resolved non-owner is non-owner", () => {
    expect(isOwnerUser(OTHER, env)).toBe(false);
    expect(isNonOwnerUser(OTHER, env)).toBe(true);
  });
  it("null and garbage are neither owner nor non-owner (the unresolved legacy path is unchanged)", () => {
    for (const value of [null, undefined, "", "not-a-uuid"]) {
      expect(isOwnerUser(value, env)).toBe(false);
      expect(isNonOwnerUser(value, env)).toBe(false);
    }
  });
  it("fails closed: a resolved user is non-owner when OWNER_USER_ID is missing or malformed", () => {
    for (const bad of [{}, { OWNER_USER_ID: "" }, { OWNER_USER_ID: "garbage" }]) {
      expect(isOwnerUser(OTHER, bad)).toBe(false);
      expect(isNonOwnerUser(OTHER, bad)).toBe(true);
      expect(isOwnerUser(OWNER, bad)).toBe(false);
      expect(isNonOwnerUser(OWNER, bad)).toBe(true);
    }
  });
});

describe("ownerIntegrationBearer", () => {
  it("prefers OWNER_INTEGRATION_TOKEN, falls back to INTEGRATION_TOKEN, trims", () => {
    expect(ownerIntegrationBearer({ OWNER_INTEGRATION_TOKEN: " native-sp ", INTEGRATION_TOKEN: "legacy" })).toBe("native-sp");
    expect(ownerIntegrationBearer({ INTEGRATION_TOKEN: "legacy\n" })).toBe("legacy");
    expect(ownerIntegrationBearer({ OWNER_INTEGRATION_TOKEN: "   ", INTEGRATION_TOKEN: "legacy" })).toBe("legacy");
  });
  it("is null when nothing private is configured", () => {
    expect(ownerIntegrationBearer({})).toBeNull();
    expect(ownerIntegrationBearer({ INBOX_TOKEN: "public" })).toBeNull();
    expect(() => ownerIntegrationAuthorization({})).toThrow(/未配置/);
  });
  it("never returns the public inbox token, even when it is the configured private value", () => {
    expect(ownerIntegrationBearer({ INTEGRATION_TOKEN: "same", INBOX_TOKEN: "same" })).toBeNull();
    expect(ownerIntegrationBearer({ OWNER_INTEGRATION_TOKEN: "same", NEXT_PUBLIC_INBOX_TOKEN: " same " })).toBeNull();
    expect(ownerIntegrationBearer({ OWNER_INTEGRATION_TOKEN: "same", INTEGRATION_TOKEN: "other", INBOX_TOKEN: "same" })).toBeNull();
  });
  it("formats the Authorization header", () => {
    expect(ownerIntegrationAuthorization({ INTEGRATION_TOKEN: "legacy" })).toBe("Bearer legacy");
  });
});
