// __tests__/energy-review-service.test.js
// Phase 2 Energy/Review services (blueprint v2 §6/§7). Greenfield scope
// contract: every read/write REQUIRES userId — there is no global-read
// transition mode like the legacy canonical services.

import { describe, it, expect, vi, beforeEach } from "vitest";

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";

function makeFakeSupabase(rows = []) {
  const calls = { from: [], eq: [], upsert: null, onConflict: null, delete: false };
  const builder = {
    select() { return builder; },
    order() { return builder; },
    limit() { return builder; },
    gte() { return builder; },
    lte() { return builder; },
    eq(col, val) { calls.eq.push([col, val]); return builder; },
    upsert(payload, opts) { calls.upsert = payload; calls.onConflict = opts?.onConflict; return builder; },
    delete() { calls.delete = true; return builder; },
    single() { return Promise.resolve({ data: rows[0] ?? calls.upsert ?? null, error: null }); },
    then(resolve) { return resolve({ data: rows, error: null }); },
  };
  const sb = { from(t) { calls.from.push(t); return builder; } };
  return { sb, calls };
}

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getSupabase: () => globalThis.__fakeEnergySb,
}));

let energy, reviews;
let fake;

beforeEach(async () => {
  energy = await import("../app/api/lib/services/energy.js");
  reviews = await import("../app/api/lib/services/reviews.js");
  fake = makeFakeSupabase([]);
  globalThis.__fakeEnergySb = fake.sb;
});

describe("energy service", () => {
  it("list requires userId", async () => {
    await expect(energy.listEnergyEntries({}, {})).rejects.toThrow(/userId required/);
  });

  it("list always filters by user_id and date", async () => {
    await energy.listEnergyEntries({ date: "2026-07-04" }, { userId: OWNER });
    expect(fake.calls.eq).toContainEqual(["user_id", OWNER]);
    expect(fake.calls.eq).toContainEqual(["date", "2026-07-04"]);
  });

  it("upsert stamps user_id and uses the 4-column conflict key", async () => {
    await energy.upsertEnergyEntry(
      { date: "2026-07-04", kind: "energy", value: 7 },
      { userId: OWNER },
    );
    expect(fake.calls.upsert.user_id).toBe(OWNER);
    expect(fake.calls.upsert.slot).toBe("day");
    expect(fake.calls.onConflict).toBe("user_id,date,slot,kind");
  });

  it("upsert validates kind and value range", async () => {
    await expect(
      energy.upsertEnergyEntry({ date: "2026-07-04", kind: "vibes", value: 5 }, { userId: OWNER }),
    ).rejects.toThrow(/kind must be one of/);
    await expect(
      energy.upsertEnergyEntry({ date: "2026-07-04", kind: "mood", value: 11 }, { userId: OWNER }),
    ).rejects.toThrow(/0–10/);
    await expect(
      energy.upsertEnergyEntry({ date: "bad", kind: "mood", value: 5 }, { userId: OWNER }),
    ).rejects.toThrow(/YYYY-MM-DD/);
  });

  it.each([null, false, true, "", "5", NaN, Infinity, 0.5])("rejects non-domain value %s before storage", async value => {
    await expect(energy.upsertEnergyEntry({date: "2026-09-24", kind: "energy", value}, {userId: OWNER})).rejects.toMatchObject({statusCode: 400});
    expect(fake.calls.upsert).toBeNull();
  });
  it("stores genuine zero", async () => {
    await energy.upsertEnergyEntry({date: "2026-09-24", kind: "energy", value: 0}, {userId: OWNER});
    expect(fake.calls.upsert.value).toBe(0);
  });

  it("delete is double-scoped by id and user_id", async () => {
    await energy.deleteEnergyEntry("e-1", { userId: OWNER });
    expect(fake.calls.delete).toBe(true);
    expect(fake.calls.eq).toContainEqual(["id", "e-1"]);
    expect(fake.calls.eq).toContainEqual(["user_id", OWNER]);
  });
});

describe("reviews service", () => {
  it("list requires userId and validates period", async () => {
    await expect(reviews.listReviews({}, {})).rejects.toThrow(/userId required/);
    await expect(reviews.listReviews({ period: "month" }, { userId: OWNER })).rejects.toThrow(/period must be/);
  });

  it("upsert uses the (user, period, period_start) conflict key", async () => {
    await reviews.upsertReview(
      { period: "day", periodStart: "2026-07-04", content: { wins: ["shipped PR8"] } },
      { userId: OWNER },
    );
    expect(fake.calls.upsert.user_id).toBe(OWNER);
    expect(fake.calls.upsert.period).toBe("day");
    expect(fake.calls.upsert.period_start).toBe("2026-07-04");
    expect(fake.calls.onConflict).toBe("user_id,period,period_start");
  });

  it("upsert rejects non-object content and bad dates", async () => {
    await expect(
      reviews.upsertReview({ period: "day", periodStart: "2026-07-04", content: [1] }, { userId: OWNER }),
    ).rejects.toThrow(/JSON object/);
    await expect(
      reviews.upsertReview({ period: "week", periodStart: "07/04" }, { userId: OWNER }),
    ).rejects.toThrow(/YYYY-MM-DD/);
  });
});
