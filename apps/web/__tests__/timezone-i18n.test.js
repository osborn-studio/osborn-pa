// __tests__/timezone-i18n.test.js
// Blueprint v2 PR6 — central timezone module. All "what day is it for
// this user" logic must flow through lib/i18n/timezone.js instead of
// inline `toLocaleDateString(..., { timeZone: "Asia/Shanghai" })` calls.

import { describe, it, expect } from "vitest";
import {
  DEFAULT_TIMEZONE,
  isValidTimezone,
  localDateISO,
  localWeekday,
  localHHMM,
  shiftedDateISO,
  addDaysToISODate,
  zoneOffsetISO,
  composeISO,
} from "../lib/i18n/timezone.js";

// 2026-03-21T20:30:00Z: Mar 21 in UTC/London, already Mar 22 04:30 in
// Shanghai, still Mar 21 13:30 in Los Angeles.
const T = new Date("2026-03-21T20:30:00Z");

describe("DEFAULT_TIMEZONE", () => {
  it("is Asia/Shanghai (owner continuity)", () => {
    expect(DEFAULT_TIMEZONE).toBe("Asia/Shanghai");
  });
});

describe("isValidTimezone", () => {
  it("accepts IANA names", () => {
    expect(isValidTimezone("Asia/Shanghai")).toBe(true);
    expect(isValidTimezone("America/New_York")).toBe(true);
    expect(isValidTimezone("UTC")).toBe(true);
  });
  it("rejects garbage and empties", () => {
    expect(isValidTimezone("Mars/Olympus_Mons")).toBe(false);
    expect(isValidTimezone("")).toBe(false);
    expect(isValidTimezone(null)).toBe(false);
    expect(isValidTimezone(undefined)).toBe(false);
  });
});

describe("localDateISO", () => {
  it("returns the wall-clock date in the given timezone", () => {
    expect(localDateISO("Asia/Shanghai", T)).toBe("2026-03-22");
    expect(localDateISO("America/Los_Angeles", T)).toBe("2026-03-21");
    expect(localDateISO("UTC", T)).toBe("2026-03-21");
  });
  it("defaults to DEFAULT_TIMEZONE", () => {
    expect(localDateISO(undefined, T)).toBe("2026-03-22");
  });
});

describe("localWeekday", () => {
  it("returns 0=Sunday..6=Saturday in the given timezone", () => {
    // 2026-03-22 is a Sunday, 2026-03-21 a Saturday.
    expect(localWeekday("Asia/Shanghai", T)).toBe(0);
    expect(localWeekday("America/Los_Angeles", T)).toBe(6);
  });
});

describe("localHHMM", () => {
  it("returns the wall-clock HH:MM in the given timezone", () => {
    expect(localHHMM("Asia/Shanghai", T)).toBe("04:30");
    expect(localHHMM("UTC", T)).toBe("20:30");
  });
  it("survives repeated calls (formatter cache)", () => {
    expect(localHHMM("Asia/Shanghai", T)).toBe("04:30");
    expect(localHHMM("Asia/Shanghai", T)).toBe("04:30");
  });
});

describe("shiftedDateISO", () => {
  it("shifts by days then formats in the timezone", () => {
    expect(shiftedDateISO("Asia/Shanghai", 0, T)).toBe("2026-03-22");
    expect(shiftedDateISO("Asia/Shanghai", 7, T)).toBe("2026-03-29");
    expect(shiftedDateISO("America/Los_Angeles", -30, T)).toBe("2026-02-19");
  });
});

describe("zoneOffsetISO", () => {
  it("returns fixed offsets", () => {
    expect(zoneOffsetISO("Asia/Shanghai", T)).toBe("+08:00");
    expect(zoneOffsetISO("UTC", T)).toBe("+00:00");
  });
  it("tracks DST", () => {
    // New York: EST (-05:00) in January, EDT (-04:00) in July.
    expect(zoneOffsetISO("America/New_York", new Date("2026-01-15T12:00:00Z"))).toBe("-05:00");
    expect(zoneOffsetISO("America/New_York", new Date("2026-07-15T12:00:00Z"))).toBe("-04:00");
  });
});

describe("composeISO", () => {
  it("composes wall-clock date+time with the zone's offset", () => {
    expect(composeISO("2026-03-22", "09:00", "Asia/Shanghai")).toBe("2026-03-22T09:00:00+08:00");
    expect(composeISO("2026-01-15", "09:00", "America/New_York")).toBe("2026-01-15T09:00:00-05:00");
    expect(composeISO("2026-07-15", "09:00", "America/New_York")).toBe("2026-07-15T09:00:00-04:00");
  });
  it("returns null without date or time", () => {
    expect(composeISO(null, "09:00")).toBeNull();
    expect(composeISO("2026-03-22", null)).toBeNull();
  });
});

describe("addDaysToISODate", () => {
  it("does pure date-string arithmetic, no timezone involved", () => {
    expect(addDaysToISODate("2026-03-21", 1)).toBe("2026-03-22");
    expect(addDaysToISODate("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDaysToISODate("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDaysToISODate("2026-03-08", 28)).toBe("2026-04-05");
  });
  it("returns empty string for invalid input", () => {
    expect(addDaysToISODate("", 1)).toBe("");
    expect(addDaysToISODate("not-a-date", 1)).toBe("");
  });
});
