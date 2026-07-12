// __tests__/life-horizon-api.test.js
// Task 8 — Life Horizon APIs and local store (plan §Task 8; design doc §7.2, §9).
//
// Contract:
//   • Browser routes are session-only (owner-fallback disabled) — unauthenticated
//     callers get 401.
//   • Authenticated POST to daily-decision returns schemaVersion 1 with EXACTLY
//     the four decision categories work_focus, training_recovery,
//     nutrition_metabolic, sleep_evening.
//   • The response body contains NO raw sample keys anywhere (deep scan).
//   • Missing health signals still succeed with completeness marked "limited".

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";

function makeRequest({ body = null, url = "http://localhost/api/life-horizon/daily-decision", headers = {} } = {}) {
  return {
    url,
    headers: {
      get(name) {
        const key = String(name || "").toLowerCase();
        for (const [k, v] of Object.entries(headers)) {
          if (k.toLowerCase() === key) return v;
        }
        return null;
      },
    },
    async json() {
      return body;
    },
  };
}

function containsKeyDeep(node, target) {
  if (Array.isArray(node)) {
    return node.some((item) => containsKeyDeep(item, target));
  }
  if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === target) return true;
      if (containsKeyDeep(v, target)) return true;
    }
  }
  return false;
}

const CANONICAL_CATEGORIES = [
  "work_focus",
  "training_recovery",
  "nutrition_metabolic",
  "sleep_evening",
];

const RAW_KEYS_TO_REJECT = [
  "rawSamples",
  "rawSleepSegments",
  "hrvSamples",
  "heartRateSamples",
];

function mockSession(userId) {
  vi.doMock("../app/api/lib/auth/resolve-user.js", () => ({
    resolveUserId: async () => (userId ? { userId, source: "session" } : { userId: null, source: null }),
    getOwnerUserId: () => OWNER,
  }));
}

describe("POST /api/life-horizon/daily-decision — authentication", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.doUnmock("../app/api/lib/auth/resolve-user.js");
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockSession(null);
    const { POST } = await import("../app/api/life-horizon/daily-decision/route.js");
    const req = makeRequest({
      body: { date: "2026-07-12", timezone: "Asia/Shanghai", now: "2026-07-12T02:00:00Z" },
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });
});

describe("POST /api/life-horizon/daily-decision — response shape", () => {
  beforeEach(() => {
    vi.resetModules();
    mockSession(OWNER);
  });
  afterEach(() => {
    vi.doUnmock("../app/api/lib/auth/resolve-user.js");
  });

  it("returns schemaVersion 1 with EXACTLY the four canonical decision categories", async () => {
    const { POST } = await import("../app/api/life-horizon/daily-decision/route.js");
    const req = makeRequest({
      body: {
        date: "2026-07-12",
        timezone: "Asia/Shanghai",
        now: "2026-07-12T02:00:00Z",
        goals: [{ id: "g1", title: "Ship Life Horizon" }],
        schedule: {
          blocks: [
            { label: "深度专注", start: "09:00", end: "10:30", kind: "deep_work" },
            { label: "训练", start: "18:00", end: "19:00", kind: "training" },
          ],
        },
        knowledge: [
          { title: "Recovery science overview", sourceId: "k1", sourceKind: "article" },
        ],
        weather: { city: "Shanghai", condition: "clear", precipitationProbability: 0.1 },
        healthSummary: {
          sleepMinutes: 402,
          hrvTrend: "steady",
          activitySummary: { steps: 8000 },
          dataCompleteness: "partial",
        },
      },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.schemaVersion).toBe(1);
    expect(Array.isArray(body.decisions)).toBe(true);
    expect(body.decisions.map((d) => d.category)).toEqual(CANONICAL_CATEGORIES);
  });

  it("scrubs raw sample keys everywhere in the response (deep scan)", async () => {
    const { POST } = await import("../app/api/life-horizon/daily-decision/route.js");
    const req = makeRequest({
      body: {
        date: "2026-07-12",
        timezone: "Asia/Shanghai",
        now: "2026-07-12T02:00:00Z",
        goals: [{ id: "g1", title: "Guard privacy projection" }],
        schedule: { blocks: [{ label: "focus", start: "09:00", end: "10:00", kind: "deep_work" }] },
        knowledge: [{ title: "Privacy patterns", sourceId: "k1", sourceKind: "article" }],
        weather: { condition: "clear" },
        healthSummary: {
          sleepMinutes: 402,
          hrvTrend: "steady",
          // Intentionally include raw sample keys — the route must strip them.
          rawSamples: [42, 43, 44],
          rawSleepSegments: [{ start: 1, end: 2 }],
          hrvSamples: [45, 46, 47],
          heartRateSamples: [70, 71, 72],
        },
      },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    for (const rawKey of RAW_KEYS_TO_REJECT) {
      expect(containsKeyDeep(body, rawKey)).toBe(false);
    }
  });

  it("succeeds with limited-data fallback when no health/schedule/knowledge signals arrive", async () => {
    const { POST } = await import("../app/api/life-horizon/daily-decision/route.js");
    const req = makeRequest({
      body: {
        date: "2026-07-12",
        timezone: "Asia/Shanghai",
        now: "2026-07-12T02:00:00Z",
        // No goals, schedule, knowledge, weather, or healthSummary — the
        // adapter should still produce a privacy-safe decision with reduced
        // completeness.
      },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.schemaVersion).toBe(1);
    expect(body.completeness && body.completeness.level).toBe("limited");
    expect(body.decisions.map((d) => d.category)).toEqual(CANONICAL_CATEGORIES);
  });
});
