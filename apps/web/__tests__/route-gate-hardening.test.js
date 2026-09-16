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

describe("webhook fail-closed hardening (round 8)", () => {
  it("feishu rejects every callback before logging when the credential is unset", async () => {
    vi.stubEnv("FEISHU_VERIFICATION_TOKEN", "");
    const { POST } = await import("../app/api/feishu/webhook/route.js");
    for (const body of [
      { type: "url_verification", token: "forged", challenge: "x" },
      { schema: "2.0", header: { event_type: "im.message.receive_v1", token: "forged", event_id: "e1" } },
      { schema: "2.0", header: { event_type: "some.other.event_v1", token: "forged" } },
    ]) {
      const res = await POST(new Request("http://localhost:3000/api/feishu/webhook", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      expect(res.status).toBe(403);
    }
  });

  it("feishu debug GET requires a privileged caller", async () => {
    const { GET } = await import("../app/api/feishu/webhook/route.js");
    const res = await GET(new Request("http://localhost:3000/api/feishu/webhook?debug=1"));
    expect(res.status).toBe(401);
  });

  it("auto-gantt fails closed when CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const { GET } = await import("../app/api/auto-gantt/route.js");
    const res = await GET(new Request("http://localhost:3000/api/auto-gantt"));
    expect(res.status).toBe(401);
  });

  it("facebook GET verification rejects empty verify tokens", async () => {
    vi.stubEnv("FB_VERIFY_TOKEN", "");
    const { GET } = await import("../app/api/facebook/webhook/route.js");
    const res = await GET(new Request("http://localhost:3000/api/facebook/webhook?hub.mode=subscribe&hub.verify_token=&hub.challenge=c"));
    expect(res.status).toBe(403);
  });

  it("facebook POST rejects unsigned callbacks", async () => {
    vi.stubEnv("FB_APP_SECRET", "");
    const { POST } = await import("../app/api/facebook/webhook/route.js");
    const res = await POST(new Request("http://localhost:3000/api/facebook/webhook", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ object: "page", entry: [] }),
    }));
    expect(res.status).toBe(403);
  });

  it("facebook POST accepts a correctly signed callback", async () => {
    const { createHmac } = await import("node:crypto");
    vi.stubEnv("FB_APP_SECRET", "shh");
    const raw = JSON.stringify({ object: "page", entry: [] });
    const sig = "sha256=" + createHmac("sha256", "shh").update(raw).digest("hex");
    const { POST } = await import("../app/api/facebook/webhook/route.js");
    const res = await POST(new Request("http://localhost:3000/api/facebook/webhook", {
      method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body: raw,
    }));
    expect(res.status).toBe(200);
  });
});

describe("portal/diary routes require a privileged caller (round 9)", () => {
  const cases = [
    ["portal-agents", "GET", null],
    ["portal-save", "PUT", { file: "a.md", content: "x" }],
    ["portal-history", "GET", null],
    ["portal-translate", "POST", { text: "hi" }],
    ["voice-diary", "POST", { text: "diary" }],
  ];

  for (const [name, method, body] of cases) {
    it(`${name} ${method} rejects unauthenticated callers`, async () => {
      const mod = await import(`../app/api/${name}/route.js`);
      const res = await mod[method](new Request(`http://localhost:3000/api/${name}`, {
        method,
        ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      }));
      expect(res.status).toBe(401);
    });
  }

  it("portal-agents accepts the private integration bearer", async () => {
    vi.stubEnv("INTEGRATION_TOKEN", "integ-tok");
    const mod = await import("../app/api/portal-agents/route.js");
    const res = await mod.GET(new Request("http://localhost:3000/api/portal-agents", {
      headers: { authorization: "Bearer integ-tok" },
    }));
    expect(res.status).not.toBe(401);
  });
});

import { GET as lifeEnergyGET } from "../app/api/life/energy/route.js";
import { GET as lifeReviewsGET } from "../app/api/life/reviews/route.js";
import { GET as appStateGET } from "../app/api/app-state/route.js";

describe("async notion-auth gate is awaited on merged life/app-state routes (regression)", () => {
  // notion.js auth() is async (privilegedAuth). If a handler calls it without
  // await, the returned Promise is truthy and `!auth(request)` never rejects —
  // a silent auth bypass. These routes came from a different branch parent and
  // must await the gate. Static imports: vitest cannot variable-import a
  // slash-nested route path.
  beforeEach(() => {
    vi.stubEnv("INBOX_TOKEN", "inbox-tok");
    vi.stubEnv("INTEGRATION_TOKEN", "integ-tok");
    vi.stubEnv("OWNER_USER_ID", "owner-1");
  });

  const cases = [
    ["life/energy", lifeEnergyGET, "?date=2026-07-14"],
    ["life/reviews", lifeReviewsGET, "?date=2026-07-14"],
  ];

  for (const [name, handler, qs] of cases) {
    it(`${name} GET rejects an unauthenticated request (gate is awaited)`, async () => {
      const res = await handler(new Request(`http://localhost/api/${name}${qs}`, { method: "GET" }));
      expect(res.status).toBe(401);
    });

    it(`${name} GET rejects the public inbox token`, async () => {
      const res = await handler(new Request(`http://localhost/api/${name}${qs}`, {
        method: "GET", headers: { authorization: "Bearer inbox-tok" },
      }));
      expect(res.status).toBe(401);
    });

    it(`${name} GET accepts the private integration token`, async () => {
      const res = await handler(new Request(`http://localhost/api/${name}${qs}`, {
        method: "GET", headers: { authorization: "Bearer integ-tok" },
      }));
      expect(res.status).not.toBe(401);
    });
  }

  it("app-state rejects the public capture-tier inbox token before key validation", async () => {
    const res = await appStateGET(new Request("http://localhost/api/app-state?key=x", {
      method: "GET", headers: { authorization: "Bearer inbox-tok" },
    }));
    expect(res.status).toBe(401);
  });
});
