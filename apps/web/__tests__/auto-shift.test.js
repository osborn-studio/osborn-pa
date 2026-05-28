// __tests__/auto-shift.test.js
// 测试 auto-shift 核心逻辑（不涉及 Notion API，纯函数测试）

import { describe, it, expect } from "vitest";

// ── 被测逻辑（从 route.js 提取为可测试的纯函数）─────────────────────────────
// 注意：这些函数和 auto-shift/route.js 的逻辑保持同步
// 如果 route.js 的逻辑变了，这里也要同步更新

function isLastDayOfMonth(date) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();
  const lastDay = new Date(year, month + 1, 0).getDate();
  return day === lastDay;
}

// 模拟顺延逻辑（daily type）
function simulateDailyShift(goals, { isMon = false, isFirst = false } = {}) {
  const shifted = [];
  for (const g of goals) {
    if (!g.done && !g.archived) {
      if (g.column === "tomorrow") {
        shifted.push({ ...g, column: "today" });
      } else if (g.column === "next_week" && isMon) {
        shifted.push({ ...g, column: "this_week" });
      } else if (g.column === "next_month" && isFirst) {
        shifted.push({ ...g, column: "this_month" });
      } else {
        shifted.push(g);
      }
    } else {
      shifted.push(g); // done 或 archived 不移动
    }
  }
  return shifted;
}

// ── isLastDayOfMonth 测试 ─────────────────────────────────────────────────────
// 用 new Date(y, m, d) 避免 "YYYY-MM-DD" 字符串被解析为 UTC 午夜导致时区偏移
describe("isLastDayOfMonth", () => {
  it("1月31日是月末", () => {
    expect(isLastDayOfMonth(new Date(2026, 0, 31))).toBe(true);
  });
  it("1月30日不是月末", () => {
    expect(isLastDayOfMonth(new Date(2026, 0, 30))).toBe(false);
  });
  it("2月28日在非闰年是月末", () => {
    expect(isLastDayOfMonth(new Date(2025, 1, 28))).toBe(true);
  });
  it("2月28日在闰年不是月末", () => {
    expect(isLastDayOfMonth(new Date(2024, 1, 28))).toBe(false);
  });
  it("2月29日在闰年是月末", () => {
    expect(isLastDayOfMonth(new Date(2024, 1, 29))).toBe(true);
  });
  it("4月30日是月末", () => {
    expect(isLastDayOfMonth(new Date(2026, 3, 30))).toBe(true);
  });
  it("4月29日不是月末", () => {
    expect(isLastDayOfMonth(new Date(2026, 3, 29))).toBe(false);
  });
});

// ── daily 顺延逻辑测试 ────────────────────────────────────────────────────────
describe("daily shift", () => {
  it("tomorrow 未完成 → today", () => {
    const goals = [{ id: "1", column: "tomorrow", done: false, archived: false }];
    const result = simulateDailyShift(goals);
    expect(result[0].column).toBe("today");
  });

  it("tomorrow 已完成不移动", () => {
    const goals = [{ id: "1", column: "tomorrow", done: true, archived: false }];
    const result = simulateDailyShift(goals);
    expect(result[0].column).toBe("tomorrow"); // 不移动
  });

  it("next_week → this_week 仅在周一", () => {
    const goals = [{ id: "1", column: "next_week", done: false, archived: false }];
    expect(simulateDailyShift(goals, { isMon: true })[0].column).toBe("this_week");
    expect(simulateDailyShift(goals, { isMon: false })[0].column).toBe("next_week");
  });

  it("next_month → this_month 仅在每月1日", () => {
    const goals = [{ id: "1", column: "next_month", done: false, archived: false }];
    expect(simulateDailyShift(goals, { isFirst: true })[0].column).toBe("this_month");
    expect(simulateDailyShift(goals, { isFirst: false })[0].column).toBe("next_month");
  });

  it("today/this_week/this_month/lifetime 不移动", () => {
    const cols = ["today", "this_week", "this_month", "this_year", "lifetime"];
    for (const col of cols) {
      const goals = [{ id: "1", column: col, done: false, archived: false }];
      expect(simulateDailyShift(goals)[0].column).toBe(col);
    }
  });

  it("archived 目标不移动", () => {
    const goals = [{ id: "1", column: "tomorrow", done: false, archived: true }];
    const result = simulateDailyShift(goals);
    expect(result[0].column).toBe("tomorrow");
  });
});

// ── VALID_COLUMNS 9列 ─────────────────────────────────────────────────────────
describe("VALID_COLUMNS", () => {
  const VALID_COLUMNS = ["inbox", "today", "tomorrow", "this_week", "next_week", "this_month", "next_month", "this_year", "lifetime"];

  it("包含全部 9 列", () => {
    expect(VALID_COLUMNS).toHaveLength(9);
  });

  it("包含所有必要列", () => {
    const required = ["inbox", "today", "tomorrow", "this_week", "next_week", "this_month", "next_month", "this_year", "lifetime"];
    for (const col of required) {
      expect(VALID_COLUMNS).toContain(col);
    }
  });

  it("不接受无效列名", () => {
    expect(VALID_COLUMNS.includes("garbage")).toBe(false);
    expect(VALID_COLUMNS.includes("next_year")).toBe(false);
    expect(VALID_COLUMNS.includes("")).toBe(false);
  });
});
