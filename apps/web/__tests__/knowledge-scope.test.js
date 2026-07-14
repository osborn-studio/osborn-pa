// __tests__/knowledge-scope.test.js
// Phase 3 (design doc 37, blueprint v2 Phase 1) — verify the knowledge data
// layer honours { userId, scopeReads }: recordSavedUrl stamps user_id on
// insert; checkDuplicate / stats reads add .eq('user_id') only when
// scopeReads; applyReadScope is a no-op otherwise.

import { describe, it, expect, vi, beforeEach } from "vitest";

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";

function makeFakeSupabase(rows = []) {
  const calls = { from: [], eq: [], insertPayload: null };
  const builder = {
    select() { return builder; },
    order() { return builder; },
    gte() { return builder; },
    limit() { return builder; },
    insert(payload) { calls.insertPayload = payload; return builder; },
    update() { return builder; },
    delete() { return builder; },
    eq(col, val) { calls.eq.push([col, val]); return builder; },
    single() { return Promise.resolve({ data: rows[0] ?? null, error: null }); },
    maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }); },
    then(resolve) { return resolve({ data: rows, error: null, count: rows.length }); },
  };
  const sb = { from(t) { calls.from.push(t); return builder; } };
  return { sb, calls };
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => globalThis.__fakeSb,
}));

let checkDuplicate, recordSavedUrl, getUnreadStats, getWeeklyStats, applyReadScope, _resetClient;
let fake;

beforeEach(async () => {
  vi.stubEnv("SUPABASE_URL", "http://localhost");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  ({ checkDuplicate, recordSavedUrl, getUnreadStats, getWeeklyStats, applyReadScope, _resetClient } =
    await import("../app/api/lib/knowledge/supabase.js"));
  fake = makeFakeSupabase([]);
  globalThis.__fakeSb = fake.sb;
  _resetClient();
});

describe("applyReadScope", () => {
  it("no-op without scopeReads", () => {
    fake = makeFakeSupabase([]);
    const q = fake.sb.from("saved_urls").select();
    applyReadScope(q, { userId: OWNER, scopeReads: false });
    expect(fake.calls.eq).toEqual([]);
  });

  it("adds user_id filter with scopeReads + userId", () => {
    fake = makeFakeSupabase([]);
    const q = fake.sb.from("saved_urls").select();
    applyReadScope(q, { userId: OWNER, scopeReads: true });
    expect(fake.calls.eq).toEqual([["user_id", OWNER]]);
  });
});

describe("checkDuplicate scope", () => {
  it("no scope → url filter only (today behaviour)", async () => {
    await checkDuplicate("https://x.com/a");
    expect(fake.calls.eq).toEqual([["url", "https://x.com/a"]]);
  });

  it("scopeReads → also filters user_id", async () => {
    await checkDuplicate("https://x.com/a", { userId: OWNER, scopeReads: true });
    expect(fake.calls.eq).toContainEqual(["user_id", OWNER]);
  });
});

describe("recordSavedUrl scope", () => {
  it("stamps user_id when scope.userId set", async () => {
    fake = makeFakeSupabase([{ id: "k1" }]);
    globalThis.__fakeSb = fake.sb;
    _resetClient();
    await recordSavedUrl({ url: "https://x.com/a", title: "t" }, { userId: OWNER });
    expect(fake.calls.insertPayload.user_id).toBe(OWNER);
  });

  it("omits user_id without scope (column default applies)", async () => {
    fake = makeFakeSupabase([{ id: "k1" }]);
    globalThis.__fakeSb = fake.sb;
    _resetClient();
    await recordSavedUrl({ url: "https://x.com/a", title: "t" });
    expect(fake.calls.insertPayload.user_id).toBeUndefined();
  });
});

describe("stats scope", () => {
  it("getUnreadStats scoped reads filter user_id", async () => {
    await getUnreadStats({ userId: OWNER, scopeReads: true });
    expect(fake.calls.eq.filter(([c]) => c === "user_id").length).toBeGreaterThanOrEqual(2);
  });

  it("getWeeklyStats unscoped adds no filter", async () => {
    await getWeeklyStats();
    expect(fake.calls.eq).toEqual([]);
  });
});
