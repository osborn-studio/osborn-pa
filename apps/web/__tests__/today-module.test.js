// __tests__/today-module.test.js
// Phase 2 Today 模块守卫 — 2026-07-12 Task 9 rewrote this file: `/today`
// is now driven by TodayCommandCenter (source of truth for the six fixed
// sections). TodayView / EnergyBudget / logic.js were retired per CTO
// Amendment #3, so this file no longer imports pickFocusThree / pickResumeGoal
// and no longer asserts an EnergyBudget dot row. The BottomNav mobile
// default-entry contract stays intact — Task 9 preserves the five canonical
// tabs and the "top-right Radar link only" treatment.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");
const readJSON = (p) => JSON.parse(read(p));

describe("Today route + composition", () => {
  it("exposes /today rendering the stable TodayCommandCenter", () => {
    const src = read("app/today/page.js");
    expect(src).toMatch(/components\/today\/TodayCommandCenter/);
    expect(src).not.toMatch(/components\/today\/TodayView/);
  });

  it("TodayCommandCenter carries the six fixed sections", () => {
    const src = read("components/today/TodayCommandCenter.jsx");
    expect(src).toMatch(/今日一件事/);
    expect(src).toMatch(/AI 今日决策/);
    expect(src).toMatch(/知识简报/);
    expect(src).toMatch(/建议依据/);
    expect(src).toMatch(/今日日程摘要/);
    expect(src).toMatch(/今日反馈/);
  });

  it("reads the daily decision from /api/life-horizon/daily-decision (POST)", () => {
    const src = read("components/today/TodayCommandCenter.jsx");
    expect(src).toMatch(/\/api\/life-horizon\/daily-decision/);
    expect(src).toMatch(/method:\s*['"]POST['"]/);
  });

  it("is timezone-parameterized (getTZ, not hardcoded)", () => {
    const src = read("components/today/TodayCommandCenter.jsx");
    expect(src).toMatch(/localDateISO\(getTZ\(\)\)/);
  });
});

describe("BottomNav", () => {
  const src = read("components/BottomNav.jsx");
  it("is CSS-media-query driven (no JS viewport probing)", () => {
    expect(src).toMatch(/className="pa-bottom-nav"/);
    expect(src).not.toMatch(/window\.innerWidth|matchMedia/);
  });
  it("covers the five mobile tabs (Today remains the default entry)", () => {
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
  // Decision: /review is URL-only, reachable ONLY via a small text link in
  // the TodayCommandCenter feedback footer — it is NOT a BottomNav tab. We
  // mirror that treatment exactly for /strategic-radar (a sibling link next
  // to the weekly review link) and deliberately leave BottomNav's five tabs
  // untouched. AppHeaderNav still carries the persistent top-right Radar
  // icon on desktop.
  const src = read("components/today/TodayCommandCenter.jsx");

  it("TodayCommandCenter links to /strategic-radar next to the weekly review link", () => {
    expect(src).toMatch(/href="\/strategic-radar"/);
    expect(src).toMatch(/radarLink/);
  });

  it("the radar link lives in the feedback footer alongside weeklyReviewLink", () => {
    const reviewIdx = src.indexOf("weeklyReviewLink");
    const radarIdx = src.indexOf("radarLink");
    expect(reviewIdx).toBeGreaterThan(-1);
    expect(radarIdx).toBeGreaterThan(-1);
    // both links sit in the same footer row of the feedback card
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
