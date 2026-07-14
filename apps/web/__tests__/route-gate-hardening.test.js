// __tests__/route-gate-hardening.test.js — round-6 hardening gates.
// The calendar feed uses its own dedicated revocable credential (neither
// the public inbox token nor the privileged integration token unlock it),
// and voice-command requires a privileged caller before parsing anything.

import { describe, it, expect, beforeEach } from "vitest";
import { GET as calendarGet } from "../app/api/calendar.ics/route.js";
import { POST as voicePost } from "../app/api/voice-command/route.js";

beforeEach(() => {
  vi.stubEnv("INBOX_TOKEN", "inbox-tok");
  vi.stubEnv("INTEGRATION_TOKEN", "integ-tok");
  vi.stubEnv("CALENDAR_FEED_TOKEN", "feed-tok");
});

describe("calendar.ics feed credential", () => {
  const req = (token) =>
    new Request(`http://localhost:3000/api/calendar.ics${token ? `?token=${token}` : ""}`);

  it("rejects the public inbox token", async () => {
    expect((await calendarGet(req("inbox-tok"))).status).toBe(401);
  });

  it("rejects the privileged integration token (URLs leak)", async () => {
    expect((await calendarGet(req("integ-tok"))).status).toBe(401);
  });

  it("rejects when unset or missing", async () => {
    vi.stubEnv("CALENDAR_FEED_TOKEN", "");
    expect((await calendarGet(req("feed-tok"))).status).toBe(401);
    expect((await calendarGet(req(null))).status).toBe(401);
  });

  it("accepts the dedicated feed token", async () => {
    const res = await calendarGet(req("feed-tok"));
    expect(res.status).not.toBe(401);
  });
});

describe("voice-command privileged gate", () => {
  const req = (bearer) =>
    new Request("http://localhost:3000/api/voice-command", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ transcript: "创建一个目标" }),
    });

  it("rejects unauthenticated callers before parsing", async () => {
    expect((await voicePost(req(null))).status).toBe(401);
  });

  it("rejects the public inbox token", async () => {
    expect((await voicePost(req("inbox-tok"))).status).toBe(401);
  });

  it("accepts the private integration bearer", async () => {
    const res = await voicePost(req("integ-tok"));
    expect(res.status).not.toBe(401);
  });
});
