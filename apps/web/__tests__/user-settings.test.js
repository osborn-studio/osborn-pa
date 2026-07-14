// __tests__/user-settings.test.js
// Blueprint v2 PR6 — server-side user settings reader. Routes ask
// getUserTimezone(userId) / getOwnerTimezone() instead of hardcoding
// Asia/Shanghai; values come from the user_settings table (0015) with
// DEFAULT_TIMEZONE as the safe fallback.

import { describe, it, expect, vi, beforeEach } from "vitest";

const rowsByUser = new Map();
const calls = { selects: 0 };

function fakeBuilder(userId) {
  return {
    _userId: userId,
    select() { return this; },
    eq(col, val) {
      if (col === "user_id") this._userId = val;
      return this;
    },
    maybeSingle() {
      calls.selects += 1;
      const value = rowsByUser.get(this._userId);
      return Promise.resolve({ data: value === undefined ? null : { value }, error: null });
    },
  };
}

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getSupabase: () => ({ from: () => fakeBuilder(null) }),
}));

let getUserTimezone, getOwnerTimezone, _resetSettingsCache;

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";
const USER = "2b0c5b10-839f-432b-84b2-bd2bb457c5ef";

beforeEach(async () => {
  ({ getUserTimezone, getOwnerTimezone, _resetSettingsCache } =
    await import("../app/api/lib/user-settings.js"));
  _resetSettingsCache();
  rowsByUser.clear();
  calls.selects = 0;
  vi.stubEnv("OWNER_USER_ID", OWNER);
});

describe("getUserTimezone", () => {
  it("returns the stored timezone", async () => {
    rowsByUser.set(USER, "America/New_York");
    expect(await getUserTimezone(USER)).toBe("America/New_York");
  });

  it("falls back to DEFAULT_TIMEZONE when unset", async () => {
    expect(await getUserTimezone(USER)).toBe("Asia/Shanghai");
  });

  it("falls back when the stored value is not a valid IANA name", async () => {
    rowsByUser.set(USER, "Mars/Olympus_Mons");
    expect(await getUserTimezone(USER)).toBe("Asia/Shanghai");
  });

  it("falls back for null userId without querying", async () => {
    expect(await getUserTimezone(null)).toBe("Asia/Shanghai");
    expect(calls.selects).toBe(0);
  });

  it("caches per user within the TTL", async () => {
    rowsByUser.set(USER, "Asia/Tokyo");
    await getUserTimezone(USER);
    await getUserTimezone(USER);
    expect(calls.selects).toBe(1);
  });
});

describe("getOwnerTimezone", () => {
  it("resolves via OWNER_USER_ID", async () => {
    rowsByUser.set(OWNER, "Asia/Shanghai");
    expect(await getOwnerTimezone()).toBe("Asia/Shanghai");
  });

  it("falls back when OWNER_USER_ID is unset", async () => {
    vi.stubEnv("OWNER_USER_ID", "");
    expect(await getOwnerTimezone()).toBe("Asia/Shanghai");
  });
});
