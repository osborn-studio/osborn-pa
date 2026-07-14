// __tests__/notion-auth.test.js — the shared Notion-route gate is a
// PRIVILEGED gate: it accepts the private INTEGRATION_TOKEN or an
// authenticated Supabase session, and deliberately rejects the shared
// INBOX_TOKEN because that value ships to browsers (public by definition).
import { describe, it, expect, beforeEach } from "vitest";
import { auth } from "../app/api/lib/notion.js";

function req(bearer) {
  const headers = new Map();
  if (bearer) headers.set("authorization", `Bearer ${bearer}`);
  return { headers: { get: (k) => headers.get(k.toLowerCase()) ?? null } };
}

describe("notion route auth (privileged)", () => {
  beforeEach(() => {
    vi.stubEnv("INBOX_TOKEN", "inbox-tok");
    vi.stubEnv("INTEGRATION_TOKEN", "integ-tok");
  });

  it("accepts the private INTEGRATION_TOKEN", async () => {
    expect(await auth(req("integ-tok"))).toBe(true);
  });

  it("rejects the public INBOX_TOKEN", async () => {
    expect(await auth(req("inbox-tok"))).toBe(false);
  });

  it("rejects unknown tokens and missing auth", async () => {
    expect(await auth(req("nope"))).toBe(false);
    expect(await auth(req(null))).toBe(false);
  });
});
