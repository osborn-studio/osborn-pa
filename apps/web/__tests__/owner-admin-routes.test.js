// __tests__/owner-admin-routes.test.js — P0-b2-B: the owner-only routes of second-user design §3.2
// ("保持 ownerAdmin") sit behind ownerAdmin: a signed-in non-admin gets 403, nobody gets 401, and
// no route on this list still calls the deprecated privilegedAuth.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ userId: null, role: "user" }));
vi.mock("../app/api/lib/auth/resolve-user.js", async (importOriginal) => ({
  ...(await importOriginal()),
  resolveAuthorizedUser: async () => ({ userId: state.userId, source: state.userId ? "session" : null }),
}));
vi.mock("../app/api/lib/knowledge/supabase.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getServiceSupabase: () => ({ from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { role: state.role }, error: null }) }; return q; } }),
}));

const ROUTES = ["inbox", "obsidian-write", "vault-image", "portal-agents", "portal-history", "portal-save", "portal-translate",
  "voice-command", "voice-diary", "calendar-feed-urls", "knowledge-sync", "knowledge-extract", "knowledge-tts", "feishu/webhook",
  "understand", "notion-schedule", "notion-goals", "reschedule", "life/calendar", "life/goals", "life/energy", "life/links", "life/reviews"];
const source = (route) => readFileSync(new URL(`../app/api/${route}/route.js`, import.meta.url), "utf8");

describe("owner-only routes use ownerAdmin", () => {
  it.each(ROUTES)("%s gates on ownerAdmin (directly or via lib/notion adminGate) and not privilegedAuth", (route) => {
    const src = source(route);
    expect(src).not.toMatch(/privilegedAuth/);
    expect(src).toMatch(/ownerAdmin\(request\)|adminGate\(request\)/);
  });
  it("lib/notion.js delegates to ownerAdmin", () => {
    const src = readFileSync(new URL("../app/api/lib/notion.js", import.meta.url), "utf8");
    expect(src).not.toMatch(/privilegedAuth/);
    expect(src).toMatch(/return ownerAdmin\(request\)/);
  });
});

const get = (path) => new Request(`http://localhost/api/${path}`);
const post = (path, body = {}) => new Request(`http://localhost/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const CASES = [
  ["inbox GET", async () => (await import("../app/api/inbox/route.js")).GET(get("inbox"))],
  ["portal-agents GET", async () => (await import("../app/api/portal-agents/route.js")).GET(get("portal-agents"))],
  ["calendar-feed-urls GET", async () => (await import("../app/api/calendar-feed-urls/route.js")).GET(get("calendar-feed-urls"))],
  ["knowledge-tts POST", async () => (await import("../app/api/knowledge-tts/route.js")).POST(post("knowledge-tts", { text: "x" }))],
  ["vault-image GET", async () => (await import("../app/api/vault-image/route.js")).GET(get("vault-image?path=a.png"))],
  ["feishu/webhook GET", async () => (await import("../app/api/feishu/webhook/route.js")).GET(get("feishu/webhook?debug=1"))],
  ["life/energy GET (lib/notion)", async () => (await import("../app/api/life/energy/route.js")).GET(get("life/energy?date=2026-10-20"))],
  ["understand POST (lib/notion)", async () => (await import("../app/api/understand/route.js")).POST(post("understand", { input: "x" }))],
];

describe("owner-only routes answer 401 / 403", () => {
  beforeEach(() => {
    vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private");
    vi.stubEnv("INBOX_TOKEN", "synthetic-public");
    state.userId = null; state.role = "user";
  });
  it.each(CASES)("%s: anonymous → 401", async (_name, call) => {
    expect((await call()).status).toBe(401);
  });
  it.each(CASES)("%s: signed-in non-admin → 403", async (_name, call) => {
    state.userId = "00000000-0000-4000-8000-00000000000b";
    expect((await call()).status).toBe(403);
  });
});
