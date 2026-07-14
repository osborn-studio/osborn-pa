// __tests__/notion-auth.test.js — the shared Notion-route gate must accept
// the private INTEGRATION_TOKEN so Telegram/Feishu/voice-command internal
// calls can rotate off the public inbox token.
import { describe, it, expect, beforeEach } from "vitest";
import { auth } from "../app/api/lib/notion.js";

function req(bearer) {
  const headers = new Map();
  if (bearer) headers.set("authorization", `Bearer ${bearer}`);
  return { headers: { get: (k) => headers.get(k.toLowerCase()) ?? null } };
}

describe("notion route auth", () => {
  beforeEach(() => {
    vi.stubEnv("INBOX_TOKEN", "inbox-tok");
    vi.stubEnv("INTEGRATION_TOKEN", "integ-tok");
  });

  it("accepts INBOX_TOKEN", () => {
    expect(auth(req("inbox-tok"))).toBe(true);
  });

  it("accepts INTEGRATION_TOKEN", () => {
    expect(auth(req("integ-tok"))).toBe(true);
  });

  it("rejects other tokens", () => {
    expect(auth(req("nope"))).toBe(false);
  });
});
