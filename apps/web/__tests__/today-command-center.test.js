// __tests__/today-command-center.test.js
// Task 9 — Stable Today command center (plan §Task 9, CTO Amendment #3).
// Source-contract tests: assert the fixed DOM order, real Chinese copy,
// links to /today/health + /workspace, accessible action buttons, and the
// loading / error / last-successful-brief states. TodayView / EnergyBudget /
// logic.js are intentionally retired — no dual Today implementations.

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");
const exists = (p) => existsSync(join(process.cwd(), p));

describe("Task 9 — retired Today implementations", () => {
  it("removes components/today/TodayView.jsx (superseded by TodayCommandCenter)", () => {
    expect(exists("components/today/TodayView.jsx")).toBe(false);
  });
  it("removes components/today/EnergyBudget.jsx (energy tracking moved into /review)", () => {
    expect(exists("components/today/EnergyBudget.jsx")).toBe(false);
  });
  it("removes components/today/logic.js (focus/resume heuristics no longer drive /today)", () => {
    expect(exists("components/today/logic.js")).toBe(false);
  });
});

describe("Task 9 — route composition", () => {
  const page = read("app/today/page.js");
  it("/today renders TodayCommandCenter, not TodayView", () => {
    expect(page).toMatch(/components\/today\/TodayCommandCenter/);
    expect(page).not.toMatch(/components\/today\/TodayView/);
  });
});

describe("Task 9 — TodayCommandCenter fixed DOM order", () => {
  const src = read("components/today/TodayCommandCenter.jsx");

  it("declares the client boundary", () => {
    expect(src.trimStart().startsWith("'use client'")).toBe(true);
  });

  it("uses the canonical /today H1 copy 今日简报", () => {
    expect(src).toMatch(/今日简报/);
  });

  it("renders the six sections in fixed order: focus → decisions → knowledge → evidence → schedule summary → feedback", () => {
    const anchors = [
      "今日一件事",
      "AI 今日决策",
      "知识简报",
      "建议依据",
      "今日日程摘要",
      "今日反馈",
    ];
    let cursor = -1;
    for (const label of anchors) {
      const idx = src.indexOf(label);
      expect(idx, `missing section anchor "${label}"`).toBeGreaterThan(-1);
      expect(idx, `section "${label}" appears out of order`).toBeGreaterThan(cursor);
      cursor = idx;
    }
  });

  it("has NO time-of-day reordering branch (no greetingMorning / hour comparisons)", () => {
    expect(src).not.toMatch(/greetingMorning|greetingAfternoon|greetingEvening/);
    expect(src).not.toMatch(/hour\s*[<>]=?\s*\d+/);
    expect(src).not.toMatch(/localHHMM\s*\(/);
  });

  it("links to /today/health and /workspace from the summary/evidence surfaces", () => {
    expect(src).toMatch(/href="\/today\/health"/);
    expect(src).toMatch(/href="\/workspace"/);
  });

  it("keeps the /review + /strategic-radar links reachable from the feedback footer", () => {
    expect(src).toMatch(/href="\/review"/);
    expect(src).toMatch(/href="\/strategic-radar"/);
  });

  it("uses the OSBORN PA JARVIS dark tokens (var(--*)), no purple gradient", () => {
    // Only check style-value contexts — the file's own doc comment can
    // legitimately mention "no purple" without triggering the guard.
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(codeOnly).toMatch(/var\(--bg-0\)|var\(--bg-1\)|var\(--bg-2\)/);
    expect(codeOnly).toMatch(/var\(--text\)/);
    expect(codeOnly).toMatch(/var\(--primary\)/);
    expect(codeOnly).not.toMatch(/#667eea|#764ba2/);
    expect(codeOnly).not.toMatch(/linear-gradient\([^)]*(?:#7|#8|#9)/i);
    expect(codeOnly).not.toMatch(/color:\s*(?:'|")?(?:purple|violet)/i);
  });

  it("fetches the daily decision from /api/life-horizon/daily-decision (POST)", () => {
    expect(src).toMatch(/\/api\/life-horizon\/daily-decision/);
    expect(src).toMatch(/method:\s*['"]POST['"]/);
  });

  it("reuses KnowledgeBriefing for the knowledge brief section", () => {
    expect(src).toMatch(/from\s+["']\.\.\/KnowledgeBriefing["']/);
    expect(src).toMatch(/<KnowledgeBriefing/);
  });

  it("renders loading, error, and last-successful states with a manual retry", () => {
    expect(src).toMatch(/status\s*===\s*['"]loading['"]/);
    expect(src).toMatch(/status\s*===\s*['"]error['"]/);
    expect(src).toMatch(/lastSuccessful|lastSuccess|lastGoodDecision/);
    expect(src).toMatch(/生成失败|简报生成失败/);
    expect(src).toMatch(/重试/);
  });

  it("shows an explicit setup action when today-goal is missing (not blank space)", () => {
    expect(src).toMatch(/尚未设置今日目标/);
    expect(src).toMatch(/href="\/goal"|href="\/workspace"/);
  });

  it("wraps the layout in a desktop two-column / mobile single-column grid (same fixed order)", () => {
    expect(src).toMatch(/gridTemplateColumns|grid-template-columns/);
    expect(src).toMatch(/@media[^{]*max-width|matchMedia|isMobile/);
    expect(src).toMatch(/\.today-command-center-grid\s*>\s*div\s*\{[\s\S]*?min-width:\s*0/);
  });

  it("carries aria labels on every action button for WCAG AA", () => {
    // Every <button> intended as an action must expose an aria-label. We
    // scan each <button …>…</button> block instead of just the opening tag
    // to sidestep JSX expressions like `onClick={() => …}` whose `>`
    // characters would otherwise short-circuit a naive regex.
    const blocks = src.split(/<button\b/).slice(1);
    expect(blocks.length).toBeGreaterThan(0);
    for (const raw of blocks) {
      const end = raw.indexOf("</button>");
      const chunk = end >= 0 ? raw.slice(0, end) : raw;
      expect(chunk, `button missing aria-label: <button${chunk.slice(0, 120)}…`).toMatch(/aria-label=/);
    }
  });
});

describe("Task 9 — KnowledgeBriefing header semantics", () => {
  const src = read("components/KnowledgeBriefing.jsx");

  it("keeps expand and speech actions as sibling buttons", () => {
    expect(src).toMatch(/data-knowledge-briefing-header/);
    expect(src).toMatch(/aria-expanded=\{expanded\}/);
    expect(src).toMatch(/aria-label="停止朗读"/);
    expect(src).toMatch(/overflowWrap:\s*"anywhere"/);
  });
});

describe("Task 9 — DecisionCard contract", () => {
  const src = read("components/today/DecisionCard.jsx");

  it("declares the client boundary", () => {
    expect(src.trimStart().startsWith("'use client'")).toBe(true);
  });

  it("exports a default component that destructures { decision, onAddGoal, onAddSchedule, onFeedback, busyAction }", () => {
    expect(src).toMatch(/export\s+default\s+function\s+DecisionCard\s*\(\s*\{[^}]*decision[^}]*\}/);
    expect(src).toMatch(/onAddGoal/);
    expect(src).toMatch(/onAddSchedule/);
    expect(src).toMatch(/onFeedback/);
    expect(src).toMatch(/busyAction/);
  });

  it("renders the 依据 / 置信度 / 数据完整度 labels + the four action buttons", () => {
    expect(src).toMatch(/依据/);
    expect(src).toMatch(/置信度/);
    // Four action buttons: 加入今日目标 / 加入日程 / 已执行 / 忽略
    for (const label of ["加入今日目标", "加入日程", "已执行", "忽略"]) {
      expect(src, `missing action button "${label}"`).toMatch(new RegExp(label));
    }
  });

  it("disables the action row when busyAction matches the decision id", () => {
    expect(src).toMatch(/busyAction/);
    expect(src).toMatch(/disabled=/);
  });

  it("uses only JARVIS tokens (no purple gradient)", () => {
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(codeOnly).toMatch(/var\(--/);
    expect(codeOnly).not.toMatch(/#667eea|#764ba2/);
    expect(codeOnly).not.toMatch(/color:\s*(?:'|")?(?:purple|violet)/i);
  });
});

describe("Task 9 — TodayEvidencePanel contract", () => {
  const src = read("components/today/TodayEvidencePanel.jsx");

  it("declares the client boundary", () => {
    expect(src.trimStart().startsWith("'use client'")).toBe(true);
  });

  it("summarises contributing signals, missing signals, and the last successful generation timestamp", () => {
    expect(src).toMatch(/建议依据/);
    expect(src).toMatch(/生成时间|上次成功|更新时间/);
    expect(src).toMatch(/依据有限|数据完整度/);
  });

  it("never renders raw sample keys (rawSamples / hrvSamples / heartRateSamples)", () => {
    for (const forbidden of ["rawSamples", "hrvSamples", "heartRateSamples", "rawSleepSegments"]) {
      expect(src, `evidence panel must not read ${forbidden}`).not.toMatch(new RegExp(forbidden));
    }
  });
});

describe("Task 9 — BottomNav mobile default-entry semantics preserved", () => {
  const nav = read("components/BottomNav.jsx");
  it("still ships the five canonical mobile tabs with /today as the default entry", () => {
    for (const href of ["/today", "/calendar", "/goal", "/knowledge", "/settings/account"]) {
      expect(nav).toContain(`href: '${href}'`);
    }
  });
  it("still relies on the CSS media query (no JS viewport probing)", () => {
    expect(nav).toMatch(/className="pa-bottom-nav"/);
    expect(nav).not.toMatch(/window\.innerWidth|matchMedia/);
  });
});
