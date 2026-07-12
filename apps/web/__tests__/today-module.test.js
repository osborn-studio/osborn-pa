// __tests__/today-module.test.js
// Phase 2 Today 模块守卫（blueprint v2 §7）。结构断言 + 纯函数测试。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pickFocusThree, pickResumeGoal } from "../components/today/logic.js";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");
const readJSON = (p) => JSON.parse(read(p));

describe("Today route + composition", () => {
  it("exposes /today rendering TodayView", () => {
    const src = read("app/today/page.js");
    expect(src).toMatch(/components\/today\/TodayView/);
  });

  it("TodayView carries the four blueprint sections + quick review", () => {
    const src = read("components/today/TodayView.jsx");
    expect(src).toMatch(/focusTitle/);
    expect(src).toMatch(/timelineTitle/);
    expect(src).toMatch(/EnergyBudget/);
    expect(src).toMatch(/resumeTitle/);
    expect(src).toMatch(/reviewTitle/);
  });

  it("reads from canonical /api/life routes", () => {
    const src = read("components/today/TodayView.jsx");
    expect(src).toMatch(/\/api\/life\/goals/);
    expect(src).toMatch(/\/api\/life\/calendar\?date=/);
    expect(src).toMatch(/\/api\/life\/reviews\?period=day/);
  });

  it("is timezone-parameterized (getTZ, not hardcoded)", () => {
    const src = read("components/today/TodayView.jsx");
    expect(src).toMatch(/localDateISO\(getTZ\(\)\)/);
  });
});

describe("EnergyBudget", () => {
  it("upserts to /api/life/energy on tap with slot=day", () => {
    const src = read("components/today/EnergyBudget.jsx");
    expect(src).toMatch(/\/api\/life\/energy/);
    expect(src).toMatch(/slot: 'day'/);
    expect(src).toMatch(/method: 'POST'/);
  });
});

describe("BottomNav", () => {
  const src = read("components/BottomNav.jsx");
  it("is CSS-media-query driven (no JS viewport probing)", () => {
    expect(src).toMatch(/className="pa-bottom-nav"/);
    expect(src).not.toMatch(/window\.innerWidth|matchMedia/);
  });
  it("covers the five mobile tabs", () => {
    for (const href of ["/today", "/calendar", "/goal", "/knowledge", "/settings/account"]) {
      expect(src).toContain(`href: '${href}'`);
    }
  });
  it("hides on auth flows", () => {
    expect(src).toMatch(/\/login.*\/register.*\/auth|HIDDEN_PREFIXES/s);
  });
  it("globals.css hides it at desktop widths", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(/\.pa-bottom-nav\s*\{\s*display:\s*none/);
    expect(css).toMatch(/@media \(max-width: 767px\)/);
  });
  it("is mounted in the root layout", () => {
    expect(read("app/layout.js")).toMatch(/<BottomNav \/>/);
  });
});

describe("Strategic radar navigation wiring (Phase D, Item 1)", () => {
  // Decision: /review is URL-only, reachable ONLY via a small text link in the
  // TodayView "Quick review" section — it is NOT a BottomNav tab. We mirror that
  // treatment exactly for /strategic-radar (a sibling link next to the weekly
  // review link) and deliberately leave BottomNav's five tabs untouched.
  const src = read("components/today/TodayView.jsx");

  it("TodayView links to /strategic-radar next to the weekly review link", () => {
    expect(src).toMatch(/href="\/strategic-radar"/);
    expect(src).toMatch(/radarLink/);
  });

  it("the radar link lives in the quick review section alongside weeklyReviewLink", () => {
    const reviewIdx = src.indexOf("weeklyReviewLink");
    const radarIdx = src.indexOf("radarLink");
    expect(reviewIdx).toBeGreaterThan(-1);
    expect(radarIdx).toBeGreaterThan(-1);
    // both links sit in the same footer row of the review card
    expect(Math.abs(radarIdx - reviewIdx)).toBeLessThan(400);
  });

  it("today.radarLink i18n key exists in both locales", () => {
    for (const f of ["messages/en.json", "messages/zh-CN.json"]) {
      const msgs = readJSON(f);
      expect(msgs.today.radarLink, `missing today.radarLink in ${f}`).toBeTruthy();
    }
  });

  it("BottomNav is deliberately unchanged — no /strategic-radar tab", () => {
    const nav = read("components/BottomNav.jsx");
    expect(nav).not.toMatch(/strategic-radar/);
    // still exactly the five canonical tabs
    for (const href of ["/today", "/calendar", "/goal", "/knowledge", "/settings/account"]) {
      expect(nav).toContain(`href: '${href}'`);
    }
  });
});

describe("pickFocusThree", () => {
  const g = (id, column, { done = false, archived = false, status = "todo", updatedAt = "2026-07-04" } = {}) =>
    ({ id, text: id, column, done, archived, status, updatedAt });

  it("prefers today column, in_progress first", () => {
    const out = pickFocusThree([
      g("a", "today"),
      g("b", "today", { status: "in_progress" }),
      g("c", "today"),
      g("d", "today"),
    ]);
    expect(out).toHaveLength(3);
    expect(out[0].id).toBe("b");
  });

  it("backfills from this_week and skips done/archived", () => {
    const out = pickFocusThree([
      g("a", "today", { done: true }),
      g("b", "today", { archived: true }),
      g("c", "this_week"),
      g("d", "next_week"),
    ]);
    expect(out.map((x) => x.id)).toEqual(["c"]);
  });
});

describe("pickResumeGoal", () => {
  it("returns the most recently updated in_progress goal", () => {
    const out = pickResumeGoal([
      { id: "old", status: "in_progress", updatedAt: "2026-07-01" },
      { id: "new", status: "in_progress", updatedAt: "2026-07-04" },
      { id: "todo", status: "todo", updatedAt: "2026-07-05" },
    ]);
    expect(out.id).toBe("new");
  });
  it("null when nothing is in progress", () => {
    expect(pickResumeGoal([{ id: "t", status: "todo" }])).toBeNull();
  });
});
