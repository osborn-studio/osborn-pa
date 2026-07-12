// __tests__/life-horizon-actions.test.js
// Task 11 — Confirmed actions with undo (plan §Task 11; design doc §2, §10).
//
// Contract:
//   • Browser routes are session-only — unauthenticated calls get 401.
//   • POST /api/life-horizon/actions with
//     { decisionId, target: 'goal'|'schedule', idempotencyKey, confirmed:true }
//     routes through canonical goal/schedule services (never direct Notion or
//     browser storage) and returns { status, actionId, undoToken, canonicalId }.
//   • A duplicate idempotencyKey returns the SAME actionId/canonicalId and does
//     NOT double-write.
//   • confirmed:false or missing confirmed → 400 (no auto-write anywhere).
//   • DELETE with { actionId, undoToken } removes ONLY the created action via
//     the canonical service.
//   • After a failed canonical write, the response is a retryable error shape
//     (no fake success) so the DecisionCard can preserve its state.
//
// All canonical services are mocked so the test never touches Supabase/Notion.
// Between tests we reset both the module registry and the in-process
// idempotency store (via the exported __resetIdempotencyStore helper).
//
// The route file itself is imported dynamically inside each test to pick up
// the current vi.doMock() bindings.
/* eslint-env vitest */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";

function makeRequest({ body = null, url = "http://localhost/api/life-horizon/actions", headers = {} } = {}) {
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

function mockSession(userId) {
  vi.doMock("../app/api/lib/auth/resolve-user.js", () => ({
    resolveUserId: async () => (userId ? { userId, source: "session" } : { userId: null, source: null }),
    getOwnerUserId: () => OWNER,
    multiTenantReadsEnabled: () => false,
    buildScope: ({ userId: u }) => ({ userId: u || null, scopeReads: false }),
  }));
}

// Mock canonical services with configurable behaviour. Returns the spies so
// individual tests can assert exact call arguments.
function mockCanonicalServices(overrides = {}) {
  const goalCreate = overrides.goalCreate || vi.fn(async (payload) => ({ id: "goal-1", text: payload.text, column: payload.column || "today", done: false }));
  const goalUpdate = overrides.goalUpdate || vi.fn(async (id, patch) => ({ id, ...patch, archived: !!patch.archived }));
  const scheduleCreate = overrides.scheduleCreate || vi.fn(async (payload) => ({ id: "sched-1", title: payload.title, date: payload.date, timeStart: payload.timeStart || null, timeEnd: payload.timeEnd || null }));
  const scheduleDelete = overrides.scheduleDelete || vi.fn(async () => ({ ok: true }));

  vi.doMock("../app/api/lib/services/canonical-goals.js", () => ({
    createGoal: goalCreate,
    updateGoal: goalUpdate,
    listGoals: vi.fn(),
    getGoalNotionPageId: vi.fn(),
    setGoalNotionPageId: vi.fn(),
  }));
  vi.doMock("../app/api/lib/services/canonical-schedule.js", () => ({
    createScheduleItem: scheduleCreate,
    deleteScheduleItem: scheduleDelete,
    listScheduleItems: vi.fn(),
    updateScheduleItem: vi.fn(),
    getScheduleNotionPageId: vi.fn(),
    setScheduleNotionPageId: vi.fn(),
  }));

  return { goalCreate, goalUpdate, scheduleCreate, scheduleDelete };
}

async function resetStore() {
  const mod = await import("../app/api/lib/services/life-horizon-actions.js");
  if (typeof mod.__resetIdempotencyStore === "function") {
    mod.__resetIdempotencyStore();
  }
}

describe("POST /api/life-horizon/actions — authentication", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.doUnmock("../app/api/lib/auth/resolve-user.js");
    vi.doUnmock("../app/api/lib/services/canonical-goals.js");
    vi.doUnmock("../app/api/lib/services/canonical-schedule.js");
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockSession(null);
    mockCanonicalServices();
    const { POST } = await import("../app/api/life-horizon/actions/route.js");
    const res = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: "day-2026-07-12-work_focus-goal",
          confirmed: true,
          payload: { text: "Ship Life Horizon" },
        },
      }),
    );
    expect(res.status).toBe(401);
  });
});

describe("POST /api/life-horizon/actions — confirmation gate", () => {
  beforeEach(async () => {
    vi.resetModules();
    mockSession(OWNER);
    mockCanonicalServices();
    await resetStore();
  });
  afterEach(() => {
    vi.doUnmock("../app/api/lib/auth/resolve-user.js");
    vi.doUnmock("../app/api/lib/services/canonical-goals.js");
    vi.doUnmock("../app/api/lib/services/canonical-schedule.js");
  });

  it("rejects a POST without confirmed=true with 400", async () => {
    const { POST } = await import("../app/api/life-horizon/actions/route.js");
    const res = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: "unconfirmed-key",
          // confirmed missing
          payload: { text: "Ship Life Horizon" },
        },
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/confirm/i);
  });

  it("rejects an explicit confirmed=false with 400", async () => {
    const { POST } = await import("../app/api/life-horizon/actions/route.js");
    const res = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: "explicit-false",
          confirmed: false,
          payload: { text: "Ship Life Horizon" },
        },
      }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects an unknown target with 400", async () => {
    const { POST } = await import("../app/api/life-horizon/actions/route.js");
    const res = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "notion",
          idempotencyKey: "bad-target",
          confirmed: true,
          payload: { text: "Ship" },
        },
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe("POST /api/life-horizon/actions — canonical service routing", () => {
  let spies;
  beforeEach(async () => {
    vi.resetModules();
    mockSession(OWNER);
    spies = mockCanonicalServices();
    await resetStore();
  });
  afterEach(() => {
    vi.doUnmock("../app/api/lib/auth/resolve-user.js");
    vi.doUnmock("../app/api/lib/services/canonical-goals.js");
    vi.doUnmock("../app/api/lib/services/canonical-schedule.js");
  });

  it("routes goal target through canonical goal service and returns the required envelope", async () => {
    const { POST } = await import("../app/api/life-horizon/actions/route.js");
    const res = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: "day-2026-07-12-work_focus-goal",
          confirmed: true,
          payload: { text: "Ship Life Horizon", column: "today" },
        },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("created");
    expect(typeof body.actionId).toBe("string");
    expect(body.actionId.length).toBeGreaterThan(0);
    expect(typeof body.undoToken).toBe("string");
    expect(body.undoToken.length).toBeGreaterThan(0);
    expect(body.canonicalId).toBe("goal-1");
    expect(spies.goalCreate).toHaveBeenCalledTimes(1);
    expect(spies.scheduleCreate).not.toHaveBeenCalled();
  });

  it("routes schedule target through canonical schedule service", async () => {
    const { POST } = await import("../app/api/life-horizon/actions/route.js");
    const res = await POST(
      makeRequest({
        body: {
          decisionId: "sleep_evening",
          target: "schedule",
          idempotencyKey: "day-2026-07-12-sleep_evening-schedule",
          confirmed: true,
          payload: { title: "傍晚放松", date: "2026-07-12", timeStart: "22:00", timeEnd: "22:30" },
        },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("created");
    expect(body.canonicalId).toBe("sched-1");
    expect(spies.scheduleCreate).toHaveBeenCalledTimes(1);
    expect(spies.goalCreate).not.toHaveBeenCalled();
  });

  it("returns the SAME action for a duplicate idempotencyKey (no double-write)", async () => {
    const { POST } = await import("../app/api/life-horizon/actions/route.js");
    const key = "dup-key-work_focus-goal";
    const first = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: key,
          confirmed: true,
          payload: { text: "Ship Life Horizon" },
        },
      }),
    );
    const second = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: key,
          confirmed: true,
          payload: { text: "Ship Life Horizon" },
        },
      }),
    );
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstBody = await first.json();
    const secondBody = await second.json();
    expect(secondBody.status).toBe("duplicate");
    expect(secondBody.actionId).toBe(firstBody.actionId);
    expect(secondBody.canonicalId).toBe(firstBody.canonicalId);
    expect(secondBody.undoToken).toBe(firstBody.undoToken);
    // The canonical goal service was called exactly once for the pair.
    expect(spies.goalCreate).toHaveBeenCalledTimes(1);
  });

  it("returns a retryable error shape when the canonical service fails (no fake success)", async () => {
    // Reset modules so the service module re-binds to the overridden mocks
    // below — the beforeEach hook already imported it against the success
    // default, and vi.doMock only affects fresh imports.
    vi.resetModules();
    mockSession(OWNER);
    const spiesFail = mockCanonicalServices({
      goalCreate: vi.fn(async () => { throw new Error("supabase: connection refused"); }),
    });
    await resetStore();
    const { POST } = await import("../app/api/life-horizon/actions/route.js");
    const res = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: "will-fail",
          confirmed: true,
          payload: { text: "Ship Life Horizon" },
        },
      }),
    );
    expect(res.status).toBeGreaterThanOrEqual(500);
    const body = await res.json();
    expect(body.status).toBe("error");
    expect(body.retryable).toBe(true);
    expect(body.actionId).toBeFalsy();
    expect(body.canonicalId).toBeFalsy();
    expect(spiesFail.goalCreate).toHaveBeenCalledTimes(1);
  });
});

describe("DELETE /api/life-horizon/actions — undo", () => {
  let spies;
  beforeEach(async () => {
    vi.resetModules();
    mockSession(OWNER);
    spies = mockCanonicalServices();
    await resetStore();
  });
  afterEach(() => {
    vi.doUnmock("../app/api/lib/auth/resolve-user.js");
    vi.doUnmock("../app/api/lib/services/canonical-goals.js");
    vi.doUnmock("../app/api/lib/services/canonical-schedule.js");
  });

  it("undoes ONLY the created goal action via the canonical goal service", async () => {
    const { POST, DELETE } = await import("../app/api/life-horizon/actions/route.js");
    const created = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: "undo-goal-key",
          confirmed: true,
          payload: { text: "Ship Life Horizon" },
        },
      }),
    );
    const createdBody = await created.json();

    const res = await DELETE(
      makeRequest({
        body: { actionId: createdBody.actionId, undoToken: createdBody.undoToken },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("deleted");
    // The undo went through the canonical goal service exactly once, on the
    // canonical id we just created — never any other row.
    expect(spies.goalUpdate).toHaveBeenCalledTimes(1);
    expect(spies.goalUpdate).toHaveBeenCalledWith("goal-1", expect.objectContaining({ archived: true }), expect.anything());
    expect(spies.scheduleDelete).not.toHaveBeenCalled();
  });

  it("undoes ONLY the created schedule action via the canonical schedule service", async () => {
    const { POST, DELETE } = await import("../app/api/life-horizon/actions/route.js");
    const created = await POST(
      makeRequest({
        body: {
          decisionId: "sleep_evening",
          target: "schedule",
          idempotencyKey: "undo-schedule-key",
          confirmed: true,
          payload: { title: "傍晚放松", date: "2026-07-12", timeStart: "22:00", timeEnd: "22:30" },
        },
      }),
    );
    const createdBody = await created.json();
    const res = await DELETE(
      makeRequest({
        body: { actionId: createdBody.actionId, undoToken: createdBody.undoToken },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("deleted");
    expect(spies.scheduleDelete).toHaveBeenCalledTimes(1);
    expect(spies.scheduleDelete).toHaveBeenCalledWith("sched-1", expect.anything());
    expect(spies.goalUpdate).not.toHaveBeenCalled();
  });

  it("rejects an undo whose undoToken does not match the stored action", async () => {
    const { POST, DELETE } = await import("../app/api/life-horizon/actions/route.js");
    const created = await POST(
      makeRequest({
        body: {
          decisionId: "work_focus",
          target: "goal",
          idempotencyKey: "wrong-token-key",
          confirmed: true,
          payload: { text: "Ship Life Horizon" },
        },
      }),
    );
    const createdBody = await created.json();
    const res = await DELETE(
      makeRequest({
        body: { actionId: createdBody.actionId, undoToken: "not-the-real-token" },
      }),
    );
    expect(res.status).toBe(403);
    expect(spies.goalUpdate).not.toHaveBeenCalled();
  });

  it("returns 404 when undoing an unknown actionId", async () => {
    const { DELETE } = await import("../app/api/life-horizon/actions/route.js");
    const res = await DELETE(
      makeRequest({ body: { actionId: "does-not-exist", undoToken: "irrelevant" } }),
    );
    expect(res.status).toBe(404);
    expect(spies.goalUpdate).not.toHaveBeenCalled();
    expect(spies.scheduleDelete).not.toHaveBeenCalled();
  });
});
