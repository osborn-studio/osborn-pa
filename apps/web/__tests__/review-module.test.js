// __tests__/review-module.test.js
// Phase 2 Review 周报模块守卫（blueprint v2 §7）。纯函数 + 结构断言。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { weekStartISO, weekDaysISO, buildEnergyMatrix, summarizeWeek } from "../components/review/logic.js";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");

describe("weekStartISO", () => {
  // 2026-07-04 是周六（UTC/上海同日），本周周一是 2026-06-29。
  const SAT = new Date("2026-07-04T10:00:00Z");
  it("returns Monday of the current week", () => {
    expect(weekStartISO("Asia/Shanghai", 0, SAT)).toBe("2026-06-29");
    expect(weekStartISO("UTC", 0, SAT)).toBe("2026-06-29");
  });
  it("weekOffset shifts by whole weeks", () => {
    expect(weekStartISO("Asia/Shanghai", -1, SAT)).toBe("2026-06-22");
  });
  it("Monday maps to itself, Sunday maps back to the past Monday", () => {
    expect(weekStartISO("UTC", 0, new Date("2026-06-29T08:00:00Z"))).toBe("2026-06-29");
    expect(weekStartISO("UTC", 0, new Date("2026-07-05T08:00:00Z"))).toBe("2026-06-29");
  });
});

describe("weekDaysISO", () => {
  it("returns 7 consecutive days from Monday", () => {
    const days = weekDaysISO("2026-06-29");
    expect(days).toHaveLength(7);
    expect(days[0]).toBe("2026-06-29");
    expect(days[6]).toBe("2026-07-05");
  });
});

describe("buildEnergyMatrix", () => {
  it("maps kind → date → value", () => {
    const m = buildEnergyMatrix([
      { kind: "energy", date: "2026-07-01", value: 7 },
      { kind: "mood", date: "2026-07-01", value: 5 },
    ]);
    expect(m.energy["2026-07-01"]).toBe(7);
    expect(m.mood["2026-07-01"]).toBe(5);
  });
  it("averages multiple slots on the same day", () => {
    const m = buildEnergyMatrix([
      { kind: "focus", date: "2026-07-02", slot: "morning", value: 4 },
      { kind: "focus", date: "2026-07-02", slot: "evening", value: 9 },
    ]);
    expect(m.focus["2026-07-02"]).toBe(7); // round(6.5)
  });
  it("tolerates junk rows", () => {
    expect(buildEnergyMatrix([null, {}, { kind: "energy" }])).toEqual({});
  });
});

describe("summarizeWeek", () => {
  const weekStart = "2026-06-29";
  it("counts goals done within the week and events in range", () => {
    const out = summarizeWeek({
      weekStart,
      goals: [
        { done: true, doneAt: "2026-07-01" },
        { done: true, doneAt: "2026-06-28" }, // 上周 — 不算
        { done: false, doneAt: null },
        { done: true, doneAt: "2026-07-05T23:00:00+08:00" }, // ISO datetime 也算
      ],
      events: [{ date: "2026-06-29" }, { date: "2026-07-06" }],
    });
    expect(out.goalsDone).toBe(2);
    expect(out.eventsCount).toBe(1);
  });
});

describe("Review route + composition", () => {
  it("exposes /review rendering ReviewView", () => {
    expect(read("app/review/page.js")).toMatch(/components\/review\/ReviewView/);
  });
  it("ReviewView carries the four sections and week nav", () => {
    const src = read("components/review/ReviewView.jsx");
    expect(src).toMatch(/summaryTitle/);
    expect(src).toMatch(/energyTrendTitle/);
    expect(src).toMatch(/dailyTitle/);
    expect(src).toMatch(/weeklyTitle/);
    expect(src).toMatch(/setWeekOffset/);
  });
  it("reads canonical /api/life routes with the week window", () => {
    const src = read("components/review/ReviewView.jsx");
    expect(src).toMatch(/\/api\/life\/energy\?from=/);
    expect(src).toMatch(/period=week/);
    expect(src).toMatch(/period=day/);
  });
  it("uses the owner session instead of the public capture token", () => {
    const src = read("components/review/ReviewView.jsx");
    expect(src).not.toMatch(/NEXT_PUBLIC_INBOX_TOKEN/);
    expect(src).not.toMatch(/Authorization/);
  });
  it("Today links to the weekly review", () => {
    // 2026-07-12 Task 9: TodayView retired; the /review link moved to the
    // TodayCommandCenter feedback footer alongside /strategic-radar.
    expect(read("components/today/TodayCommandCenter.jsx")).toMatch(/href="\/review"/);
  });
});
