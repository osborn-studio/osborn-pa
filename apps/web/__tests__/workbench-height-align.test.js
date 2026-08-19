// __tests__/workbench-height-align.test.js
// Regression guard for the 2026-05-13 Workbench (工作台) bug where the
// right-hand GoalBoard rendered ~44px shorter than the left-hand
// Calendar grid because the parent grid used `minHeight` (so percentages
// could not cascade) and the Goal section was not a flex column (so
// GoalBoard's content-height cap leaked through).
//
// This test reads the renderWorkspace source as a string and asserts the
// structural invariants that keep the heights aligned. It does NOT spin
// up React — TideCalendar pulls Dexie, Supabase, Notion clients and the
// whole 16/17 doc Local-First stack. The structural assertions here are
// brittle on purpose: if a future refactor breaks any of them, the test
// fails loudly and the dev re-derives the same alignment chain.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(
  resolve(__dirname, '../components/TideCalendar.jsx'),
  'utf-8',
);

function extractRenderWorkspace(source) {
  // renderWorkspace is an arrow function with implicit return wrapped
  // in `()` — counting `(`/`)` rather than `{`/`}` because JSX uses
  // unbalanced braces (`style={{ ... }}`) inside the body.
  const startMarker = 'const renderWorkspace =';
  const start = source.indexOf(startMarker);
  expect(start, 'renderWorkspace function not found').toBeGreaterThan(-1);
  const openParen = source.indexOf('(', source.indexOf('=>', start));
  expect(openParen, 'renderWorkspace body opening paren not found').toBeGreaterThan(-1);
  let depth = 0;
  for (let i = openParen; i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')') {
      depth--;
      if (depth === 0) return source.slice(openParen, i + 1);
    }
  }
  throw new Error('renderWorkspace body did not close');
}

describe('Workbench height alignment — 2026-05-13 regression guard', () => {
  const fn = extractRenderWorkspace(SRC);

  it('the grid row uses explicit height, not minHeight — so % cascades to GoalBoard', () => {
    // The bug pre-fix used `minHeight: "calc(100vh - 106px)"` which left
    // the grid row auto-sized to its tallest content, blocking height:100%
    // cascade in the right section.
    expect(fn).toMatch(/height:\s*["']calc\(100dvh\s*-\s*106px\)["']/);
    // Direct `minHeight:` on the grid container would re-introduce the bug.
    expect(fn).not.toMatch(/minHeight:\s*["']calc\(100d?vh\s*-\s*106px\)["'][^,}]*,[^}]*gridTemplateColumns/s);
  });

  it('Goal Skill section is a flex column with the alignment classname', () => {
    expect(fn).toMatch(/className=["']life-os-workspace-goal-section["']/);
    expect(fn).toMatch(/aria-label=["']Goal Skill["']/);
    // The section must be a flex column so the GoalBoard tree can fill it.
    expect(fn).toMatch(/display:\s*["']flex["'][^}]*flexDirection:\s*["']column["']/);
  });

  it('scoped CSS overrides the GoalBoard height caps inside the workbench', () => {
    // Each level of the boardScroll → boardTrack → column chain needs an
    // override so columns stretch to the section's full height.
    expect(fn).toMatch(/\.life-os-workspace-goal-section\s*>\s*div:last-of-type\s*\{[^}]*flex:\s*1/);
    expect(fn).toMatch(/\.life-os-workspace-goal-section\s*>\s*div:last-of-type\s*\{[^}]*max-height:\s*none\s*!important/);
    // Inner column (.column has maxHeight: calc(100vh-150px) by default)
    // must be explicitly uncapped.
    expect(fn).toMatch(/>\s*div:last-of-type\s*>\s*div\s*>\s*div\s*\{[^}]*max-height:\s*none\s*!important/);
  });

  it('phone portrait keeps calendar focused and removes the embedded goal board', () => {
    // The previous mobile stack put two independent scroll regions in the
    // same vertical flow. Portrait phones now keep the workspace calendar
    // focused and link to the dedicated /goal surface instead.
    expect(fn).toMatch(/@media\s*\(max-width:\s*760px\) and \(orientation:\s*portrait\)[\s\S]*grid-template-columns:\s*1fr\s*!important/);
    expect(fn).toMatch(/@media\s*\(max-width:\s*760px\) and \(orientation:\s*portrait\)[\s\S]*\.life-os-workspace-goal-section\s*\{[^}]*display:\s*none\s*!important/);
    expect(fn).toMatch(/@media\s*\(max-width:\s*760px\) and \(orientation:\s*portrait\)[\s\S]*\.life-os-workspace-mobile-goal-link\s*\{[^}]*display:\s*flex\s*!important/);
  });

  it('phone landscape keeps a compact two-column layout', () => {
    expect(fn).toMatch(/@media\s*\(max-height:\s*520px\) and \(orientation:\s*landscape\)[\s\S]*grid-template-columns:\s*minmax\(300px,\s*1fr\)\s*minmax\(260px,\s*\.9fr\)\s*!important/);
    expect(fn).toMatch(/@media\s*\(max-height:\s*520px\) and \(orientation:\s*landscape\)[\s\S]*\.life-os-workspace-goal-section\s*\{[^}]*display:\s*flex\s*!important/);
  });
});
