// __tests__/daily-summary-standalone.test.js
// Coverage for the 2026-05-16 conversion of 每日摘要 from an accordion
// SummaryPanel into a standalone page at /summary.
// Design doc: 26_DAILY_SUMMARY_STANDALONE_PAGE_DESIGN.md.
//
// Three slices:
//   1. deriveCounts() — pure helper unit test
//   2. /summary page source structural guards
//   3. TideCalendar.jsx + HumanerDiary.jsx structural guards (decoupling)

import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

import { deriveCounts } from '../lib/summary.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');
const exists = (rel) => existsSync(resolve(__dirname, '..', rel));

// ── 1. deriveCounts — pure helper ───────────────────────────────────────────

describe('deriveCounts — landscape-at-a-glance helper', () => {
  it('distinguishes empty lists from unavailable inputs', () => {
    expect(deriveCounts([])).toEqual({ tp: 0, td: 0, tm: 0, wk: 0 });
    expect(deriveCounts(null)).toEqual({ tp: null, td: null, tm: null, wk: null });
    expect(deriveCounts(undefined)).toEqual({ tp: null, td: null, tm: null, wk: null });
    expect(deriveCounts('not an array')).toEqual({ tp: null, td: null, tm: null, wk: null });
  });

  it('excludes archived goals from every bucket', () => {
    const goals = [
      { id: '1', column: 'today',    done: false, archived: true  },
      { id: '2', column: 'today',    done: false, archived: false },
      { id: '3', column: 'this_week',done: false, archived: true  },
    ];
    expect(deriveCounts(goals)).toEqual({ tp: 1, td: 0, tm: 0, wk: 0 });
  });

  it('today: tp = pending, td = done', () => {
    const goals = [
      { id: '1', column: 'today', done: false },
      { id: '2', column: 'today', done: false },
      { id: '3', column: 'today', done: true },
      { id: '4', column: 'today', done: true },
      { id: '5', column: 'today', done: true },
    ];
    expect(deriveCounts(goals)).toEqual({ tp: 2, td: 3, tm: 0, wk: 0 });
  });

  it('tomorrow + this_week count only pending', () => {
    const goals = [
      { id: 'a', column: 'tomorrow', done: false },
      { id: 'b', column: 'tomorrow', done: true  }, // done → not counted in tm
      { id: 'c', column: 'this_week', done: false },
      { id: 'd', column: 'this_week', done: false },
      { id: 'e', column: 'this_week', done: true  },
    ];
    const c = deriveCounts(goals);
    expect(c.tm).toBe(1);
    expect(c.wk).toBe(2);
  });

  it('ignores other columns (next_week, lifetime, etc) — only the 3 surfaces matter', () => {
    const goals = [
      { id: '1', column: 'next_week', done: false },
      { id: '2', column: 'lifetime', done: false },
      { id: '3', column: 'next_month', done: false },
    ];
    expect(deriveCounts(goals)).toEqual({ tp: 0, td: 0, tm: 0, wk: 0 });
  });
});

// ── 2. /summary page structural guards ──────────────────────────────────────

describe('/summary page — standalone briefing surface', () => {
  it('the page file exists at app/summary/page.js', () => {
    expect(exists('app/summary/page.js')).toBe(true);
  });

  const SRC = read('app/summary/page.js');

  it('is a "use client" component with a default export', () => {
    expect(SRC).toMatch(/^['"]use client['"];/m);
    expect(SRC).toMatch(/export default function SummaryPage\(/);
  });

  it('exports deriveCounts so tests + other surfaces can reuse it', () => {
    // Accept either `export function deriveCounts(` or `export { deriveCounts }`
    // (we extracted the helper to lib/summary.js so vitest can import it
    // without a JSX transform; the page re-exports for backward compat).
    expect(SRC).toMatch(/export\s+(?:function\s+deriveCounts\(|\{[^}]*deriveCounts[^}]*\})/);
  });

  it('uses goalRepo for IDB-first reads (Local-First parity with TideCalendar)', () => {
    expect(SRC).toMatch(/import goalRepo from ['"]\.\.\/\.\.\/lib\/local\/repos\/goal['"]/);
    expect(SRC).toMatch(/goalRepo\.getCachedGoals\(\)/);
  });

  it('background-refreshes from /api/notion-goals', () => {
    expect(SRC).toMatch(/fetch\(['"]\/api\/notion-goals['"]/);
    expect(SRC).toMatch(/goalRepo\.replaceGoals/);
  });

  it('calls the API with the session only — no NEXT_PUBLIC_INBOX_TOKEN, no bearer (P0-c §3.3)', () => {
    expect(SRC).not.toContain('NEXT_PUBLIC_INBOX_TOKEN');
    expect(SRC).not.toMatch(/Authorization/);
    expect(SRC).toMatch(/credentials:\s*['"]same-origin['"]/);
  });

  it('does NOT inline goal titles — no .map over goals to render <li>/divs', () => {
    // Critical contract from §2: counts only, no list of goal cards.
    // The danger pattern is iterating goals and rendering g.text or g.title.
    expect(SRC).not.toMatch(/\.map\([^)]*=>\s*<[^>]*>[^<]*\{g\.text/);
    expect(SRC).not.toMatch(/\.map\([^)]*=>\s*<[^>]*>[^<]*\{g\.title/);
    expect(SRC).not.toContain('g.text');
  });

  it('renders navigation CTAs to /goal and /calendar (the surfaces that DO have details)', () => {
    expect(SRC).toMatch(/href=["']\/goal["']/);
    expect(SRC).toMatch(/href=["']\/calendar["']/);
  });

  it('declares aria-label for the main region + navigation', () => {
    expect(SRC).toMatch(/aria-label=["']每日摘要["']/);
  });

  it('footer documents "this is a live view, not archived" so future devs know', () => {
    expect(SRC).toMatch(/不会归档|不会写入|live|实时摘要/);
  });
});

// ── 3. TideCalendar.jsx — SummaryPanel + showSummary deleted ────────────────

describe('TideCalendar.jsx — SummaryPanel removed', () => {
  const SRC = read('components/TideCalendar.jsx');

  it('no `function SummaryPanel(` function remains', () => {
    expect(SRC).not.toMatch(/^function SummaryPanel\(/m);
  });

  it('no `<SummaryPanel ` JSX usage remains (mount call removed)', () => {
    expect(SRC).not.toMatch(/<SummaryPanel\b/);
  });

  it('no `setShowSummary(` or `[showSummary, setShowSummary]` state remains', () => {
    expect(SRC).not.toMatch(/setShowSummary\(/);
    // Match the destructured state declaration form directly — robust to
    // unrelated other useState(false) calls living nearby.
    expect(SRC).not.toMatch(/\[showSummary,\s*setShowSummary\]/);
  });

  it('header has an <a href="/summary"> link (replaces the toggle button)', () => {
    // 2026-07-12 Task 2 — the top-right nav cluster (including the /summary
    // link) moved from TideCalendar.jsx into the shared AppHeaderNav.jsx.
    const NAV = read('components/AppHeaderNav.jsx');
    expect(NAV).toMatch(/<a href=["']\/summary["'][^>]*><I\.Summary\s*\/><\/a>/);
  });

  it('the new link carries aria-label="每日摘要"', () => {
    const NAV = read('components/AppHeaderNav.jsx');
    expect(NAV).toMatch(/<a href=["']\/summary["'][^>]*aria-label=["']每日摘要["']/);
  });

  it('any remaining "SummaryPanel" references are inside comments (audit trail), not code', () => {
    const lines = SRC.split('\n');
    const codeReferences = lines.filter((rawLine) => {
      if (!rawLine.includes('SummaryPanel')) return false;
      const t = rawLine.trim();
      // JS line comment OR continued block comment OR JSX comment opener
      if (t.startsWith('//')) return false;
      if (t.startsWith('*')) return false;
      if (t.startsWith('{/*')) return false;
      return true;
    });
    expect(codeReferences).toEqual([]);
  });
});

// ── 4. HumanerDiary.jsx — archive history decoupled ─────────────────────────

describe('HumanerDiary.jsx — archive history must not surface daily summary', () => {
  const SRC = read('components/HumanerDiary.jsx');

  it('does not import or reference any summary symbol', () => {
    expect(SRC).not.toMatch(/SummaryPanel/);
    expect(SRC).not.toMatch(/dailySummary/i);
    expect(SRC).not.toMatch(/import.*from\s+['"].*summary/i);
  });

  it('explicit scope guard comment present (so future devs don\'t mix surfaces)', () => {
    expect(SRC).toMatch(/SCOPE GUARD/);
    expect(SRC).toMatch(/每日摘要|\/summary/);
  });
});
