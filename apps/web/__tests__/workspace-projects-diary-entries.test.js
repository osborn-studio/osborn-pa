// __tests__/workspace-projects-diary-entries.test.js
// Bug-fix follow-up to PR #14 (header nav cleanup, 2026-05-16):
//   1. The Workspace entry vanished from the header — there was no
//      Wave icon left after dropping the `isShellSurface ?` fallback.
//   2. The Gantt (项目) and Diary (日记) buttons called setView('gantt'/
//      'diary') which only renders inside the shell. Clicking from a
//      sub-route (/morning, /goal, /calendar) silently did nothing
//      because those surfaces have no `view === 'gantt'` render branch.
//
// This guard pins the contract going forward:
//   * A dedicated Workspace link → "/" with title="工作台" exists in the
//     header quick-nav (the first slot).
//   * Gantt and Diary buttons are now <a href="/?view=gantt"> and
//     <a href="/?view=diary"> respectively, so they navigate to the
//     shell first AND signal the right view via URL param.
//   * TideCalendar reads `?view=` from window.location on mount and
//     uses it as the initial view (shell surface only). The whitelist
//     is exactly: workspace | board | schedule | gantt | diary.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TIDE = readFileSync(resolve(__dirname, '..', 'components/TideCalendar.jsx'), 'utf-8');

describe('Workspace entry restored to header (Bug #1)', () => {
  it('header has <a href="/"> with <I.Wave /> labelled 工作台', () => {
    expect(TIDE).toMatch(/<a href=["']\/["'][^>]*title=["']工作台["'][^>]*aria-label=["']工作台["'][^>]*>\s*<I\.Wave\s*\/>\s*<\/a>/);
  });

  it('Workspace link appears BEFORE the Sun (晨间要事) link in the quick-nav', () => {
    // Restrict to the right-side <div> of the header so we don't pick up
    // unrelated <a href="/"> matches elsewhere.
    const headerBlock = TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '';
    // Among quick-nav links (right side), the Workspace link is the one
    // whose adjacent label/title is 工作台 + I.Wave. Find that line's index.
    const workspaceIdx = headerBlock.search(/<a href=["']\/["'][^>]*title=["']工作台["']/);
    const sunIdx = headerBlock.search(/<a href=["']\/morning["']/);
    expect(workspaceIdx).toBeGreaterThan(-1);
    expect(sunIdx).toBeGreaterThan(-1);
    expect(workspaceIdx).toBeLessThan(sunIdx);
  });
});

describe('Projects entry is now a link, works from any surface (Bug #2a)', () => {
  // 2026-05-17 — the project surface was renamed from "项目" (Gantt + Milestone)
  // to "轻重缓急" (ProjectPriorityMatrix) when the priority-matrix feature shipped
  // (commits a0f3912..1368c8f). The link still uses ?view=gantt so deep links
  // from /morning, /goal, /calendar continue to work without redirect.
  it('Project surface opens via <a href="/?view=gantt">, not a button + setView', () => {
    expect(TIDE).toMatch(/<a href=["']\/\?view=gantt["'][^>]*title=["']轻重缓急["'][^>]*aria-label=["']轻重缓急["'][^>]*>\s*<I\.Gantt\s*\/>/);
  });

  it('the old `setView("gantt")` button form is gone', () => {
    expect(TIDE).not.toMatch(/<button[^>]*onClick=\{\(\)\s*=>\s*setView\(["']gantt["']\)/);
  });

  it('Link carries aria-label="轻重缓急" for screen readers', () => {
    expect(TIDE).toMatch(/href=["']\/\?view=gantt["'][^>]*aria-label=["']轻重缓急["']/);
  });

  it('Project quick-nav sits between Goal Skill and Calendar Skill', () => {
    const headerBlock = TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '';
    const goalIdx = headerBlock.indexOf('title="Goal Skill"');
    const priorityIdx = headerBlock.indexOf('title="轻重缓急"');
    const calIdx = headerBlock.indexOf('title="Calendar Skill"');
    expect(goalIdx).toBeGreaterThan(-1);
    expect(priorityIdx).toBeGreaterThan(goalIdx);
    expect(calIdx).toBeGreaterThan(priorityIdx);
  });
});

describe('Diary entry is now a link, works from any surface (Bug #2b)', () => {
  it('Diary opens via <a href="/?view=diary">, not a button + setView', () => {
    expect(TIDE).toMatch(/<a href=["']\/\?view=diary["'][^>]*title=["']日记["'][^>]*>\s*<I\.Archive\s*\/>/);
  });

  it('the old `setView("diary")` button form is gone', () => {
    expect(TIDE).not.toMatch(/<button[^>]*onClick=\{\(\)\s*=>\s*setView\(["']diary["']\)/);
  });

  it('Diary link carries aria-label="日记" for screen readers', () => {
    expect(TIDE).toMatch(/href=["']\/\?view=diary["'][^>]*aria-label=["']日记["']/);
  });
});

describe('TideCalendar reads ?view= from URL on shell mount', () => {
  it('defines a SHELL_VIEW_VALUES whitelist covering exactly the 5 shell views', () => {
    expect(TIDE).toMatch(/const SHELL_VIEW_VALUES\s*=\s*new Set\(\[/);
    expect(TIDE).toMatch(/SHELL_VIEW_VALUES[\s\S]*?workspace[\s\S]*?board[\s\S]*?schedule[\s\S]*?gantt[\s\S]*?diary/);
  });

  it('declares a readShellViewFromUrl() helper that reads window.location.search', () => {
    expect(TIDE).toMatch(/function readShellViewFromUrl\(\)/);
    expect(TIDE).toMatch(/new URLSearchParams\(window\.location\.search\)\.get\(["']view["']\)/);
  });

  it('guards against SSR (typeof window === "undefined") so Next.js prerender does not crash', () => {
    const block = TIDE.match(/function readShellViewFromUrl[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/typeof window === ["']undefined["']/);
  });

  it('shell surface initialView prefers ?view= over the default "workspace"', () => {
    // The ternary chain should fall through to readShellViewFromUrl() || "workspace"
    // for the shell branch.
    expect(TIDE).toMatch(/\(readShellViewFromUrl\(\)\s*\|\|\s*["']workspace["']\)/);
  });

  it('only validated values are accepted (no view-param injection of arbitrary strings)', () => {
    const block = TIDE.match(/function readShellViewFromUrl[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/SHELL_VIEW_VALUES\.has\(v\)/);
  });
});

describe('Backward compatibility — existing quick-nav links unchanged', () => {
  it('Sun (晨间要事) still links to /morning', () => {
    expect(TIDE).toMatch(/<a href=["']\/morning["'][^>]*>\s*<I\.Sun\s*\/>/);
  });

  it('Board (Goal Skill) still links to /goal', () => {
    expect(TIDE).toMatch(/<a href=["']\/goal["'][^>]*>\s*<I\.Board\s*\/>/);
  });

  it('Calendar still links to /calendar', () => {
    expect(TIDE).toMatch(/<a href=["']\/calendar["'][^>]*>\s*<I\.Cal\s*\/>/);
  });

  it('Summary / Knowledge / Settings buttons preserved', () => {
    expect(TIDE).toMatch(/<a href=["']\/summary["']/);
    expect(TIDE).toMatch(/<a href=["']\/knowledge["']/);
    expect(TIDE).toMatch(/aria-label=["']设置["']/);
  });

  it('top-LEFT 🏠 house link is still there', () => {
    expect(TIDE).toMatch(/<a href=["']\/["'][^>]*aria-label=["']主页["'][^>]*>\s*<I\.Home\s*\/>/);
  });
});
