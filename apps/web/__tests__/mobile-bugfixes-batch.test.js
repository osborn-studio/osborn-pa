// __tests__/mobile-bugfixes-batch.test.js
// Coverage for the 2026-05-16 mobile bugfix batch (design doc 31).
//
// Three slices:
//   1. toLocalDateString() pure helper — defensive YYYY-MM-DD normaliser
//   2. Structural source guards: workbench mobile order swap (bug-1),
//      ErrorBoundary wiring around project view (bug-3), bug-4 helper
//      usage at all known leak sites
//   3. ErrorBoundary functional rendering (renders fallback + retry)

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

import { toLocalDateString } from '../lib/date-utils.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

// ── 1. toLocalDateString — pure helper ──────────────────────────────────────

describe('toLocalDateString — defensive YYYY-MM-DD normaliser', () => {
  it('passes through a clean date string unchanged', () => {
    expect(toLocalDateString('2026-05-16')).toBe('2026-05-16');
  });

  it('slices the YYYY-MM-DD prefix from an ISO datetime (the actual bug case)', () => {
    expect(toLocalDateString('2026-05-16T07:00:00.000Z')).toBe('2026-05-16');
    expect(toLocalDateString('2026-05-16T07:00:00+08:00')).toBe('2026-05-16');
  });

  it('returns null for null / undefined', () => {
    expect(toLocalDateString(null)).toBeNull();
    expect(toLocalDateString(undefined)).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(toLocalDateString('')).toBeNull();
  });

  it('returns null for non-string input (defensive)', () => {
    expect(toLocalDateString(42)).toBeNull();
    expect(toLocalDateString({})).toBeNull();
    expect(toLocalDateString([])).toBeNull();
  });

  it('returns null for strings that do not match YYYY-MM-DD shape', () => {
    expect(toLocalDateString('not a date')).toBeNull();
    expect(toLocalDateString('2026/05/16')).toBeNull();
    expect(toLocalDateString('20260516')).toBeNull();
    expect(toLocalDateString('2026-5-16')).toBeNull(); // strict two-digit
  });
});

// ── 2. Bug-1 — workspace mobile layout ──────────────────────────────────────

describe('TideCalendar workspace — mobile portrait keeps calendar focused', () => {
  const SRC = read('components/TideCalendar.jsx');

  it('calendar section now carries className="life-os-workspace-calendar-section"', () => {
    expect(SRC).toMatch(/className="life-os-workspace-calendar-section"/);
  });

  it('goal section still carries className="life-os-workspace-goal-section"', () => {
    expect(SRC).toMatch(/className="life-os-workspace-goal-section"/);
  });

  it('phone portrait hides the goal section instead of stacking it under the calendar', () => {
    const media = SRC.match(/@media \(max-width:\s*760px\) and \(orientation:\s*portrait\)[\s\S]*?@media/s)?.[0] || '';
    expect(media).toMatch(/\.life-os-workspace-goal-section\s*\{[^}]*display:\s*none/);
    expect(media).toMatch(/\.life-os-workspace-calendar-section\s*\{[^}]*height:\s*100%/);
  });

  it('phone portrait exposes a lightweight link to the dedicated goal board', () => {
    expect(SRC).toMatch(/className="life-os-workspace-mobile-goal-link"/);
    expect(SRC).toMatch(/href="\/goal"/);
  });

  it('phone landscape keeps a compact two-column workspace', () => {
    const media = SRC.match(/@media \(max-height:\s*520px\) and \(orientation:\s*landscape\)[\s\S]*?\/\*/s)?.[0] || '';
    expect(media).toMatch(/grid-template-columns:\s*minmax\(300px,\s*1fr\)\s*minmax\(260px,\s*\.9fr\)/);
    expect(media).toMatch(/\.life-os-workspace-goal-section\s*\{[^}]*display:\s*flex/);
  });

  it('DOM order in renderWorkspace is unchanged — Calendar first, Goal second (desktop integrity)', () => {
    const block = SRC.match(/const renderWorkspace[\s\S]*?\n\s{2,}\);/)?.[0] || '';
    const calIdx = block.indexOf('Calendar Skill');
    const goalIdx = block.indexOf('Goal Skill');
    expect(calIdx).toBeGreaterThan(-1);
    expect(goalIdx).toBeGreaterThan(-1);
    expect(calIdx).toBeLessThan(goalIdx);
  });
});

// ── 3. Bug-3 — ErrorBoundary around project view ────────────────────────────

describe('TideCalendar project view — wrapped in ErrorBoundary (design doc 31, bug-3)', () => {
  const SRC = read('components/TideCalendar.jsx');

  it('imports ErrorBoundary', () => {
    expect(SRC).toMatch(/import\s+ErrorBoundary\s+from\s+["']\.\/ErrorBoundary["']/);
  });

  it('priority and project matrix surfaces are each inside <ErrorBoundary>', () => {
    // 2026-07-12 Task 2 — TideCalendar's AppHeaderNav mount contains a
    // `view === "priority"` / `view === "matrix"` ternary that computes the
    // active `currentPath`. Anchor the mount-block regex to the JSX mount
    // pattern `{view === "..." && (` so the header ternary is not captured.
    const priorityBlock = SRC.match(/\{view === "priority" && \([\s\S]*?<\/ErrorBoundary>/)?.[0] || '';
    const matrixBlock = SRC.match(/\{view === "matrix" && \([\s\S]*?<\/ErrorBoundary>/)?.[0] || '';

    expect(priorityBlock).toMatch(/<ErrorBoundary/);
    expect(priorityBlock).toMatch(/<GoalPriorityMatrix\b|renderGoalPrioritySurface\(\)/);
    expect(matrixBlock).toMatch(/<ErrorBoundary/);
    expect(matrixBlock).toMatch(/<ProjectPriorityMatrix\s*\/>/);
  });
});

describe('ErrorBoundary component', () => {
  const SRC = read('components/ErrorBoundary.jsx');

  it('is a class component (need lifecycle for error catching)', () => {
    expect(SRC).toMatch(/class\s+\w+\s+extends\s+Component/);
  });

  it('implements getDerivedStateFromError + componentDidCatch', () => {
    expect(SRC).toMatch(/static\s+getDerivedStateFromError/);
    expect(SRC).toMatch(/componentDidCatch/);
  });

  it('renders a 重试 button when an error is captured', () => {
    expect(SRC).toMatch(/重试/);
    expect(SRC).toMatch(/onClick=\{this\.reset\}/);
  });

  it('uses a retryKey to remount the subtree on reset', () => {
    expect(SRC).toMatch(/retryKey/);
    // The wrapper around children passes the key so React unmounts/remounts.
    expect(SRC).toMatch(/key=\{retryKey\}/);
  });

  it('supports a function-as-prop fallback for custom UI', () => {
    expect(SRC).toMatch(/typeof\s+fallback\s*===\s*["']function["']/);
  });
});

// ── 4. Bug-4 — toLocalDateString used at every known leak site ──────────────

describe('HumanerDiary — uses toLocalDateString for date safety (bug-4)', () => {
  const SRC = read('components/HumanerDiary.jsx');

  it('imports toLocalDateString from lib', () => {
    expect(SRC).toMatch(/import\s*\{[^}]*toLocalDateString[^}]*\}\s*from\s*["']\.\/lib["']/);
  });

  it('dateLabel() normalises the input before any new Date() call', () => {
    const block = SRC.match(/function dateLabel[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/toLocalDateString\(d\)/);
    // After normalisation, parsing should use the normalised value, not raw d.
    expect(block).toMatch(/new Date\(norm\s*\+\s*["']T00:00:00["']\)/);
  });

  it('dayMap groups by the normalised key so ISO datetimes and YYYY-MM-DD collapse to the same bucket', () => {
    const block = SRC.match(/const dayMap\s*=\s*useMemo[\s\S]*?\}, \[goals, archived, schedules\]\);/)?.[0] || '';
    expect(block).toMatch(/toLocalDateString\(g\.doneAt\)/);
    expect(block).toMatch(/toLocalDateString\(g\.archivedAt\)/);
    expect(block).toMatch(/toLocalDateString\(s\.date\)/);
  });
});

describe('MilestoneView — uses toLocalDateString for date safety (bug-4)', () => {
  const SRC = read('components/MilestoneView.jsx');

  it('imports toLocalDateString from lib', () => {
    expect(SRC).toMatch(/import\s*\{[^}]*toLocalDateString[^}]*\}\s*from\s*["']\.\/lib["']/);
  });

  it('daysUntil() returns null when input is unparseable (no NaN-based render)', () => {
    const block = SRC.match(/function daysUntil[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/toLocalDateString/);
    expect(block).toMatch(/return null/);
  });

  it('CountdownBadge hides when daysUntil returns null', () => {
    const block = SRC.match(/function CountdownBadge[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/days\s*===\s*null/);
    expect(block).toMatch(/return null/);
  });

  it('milestone card prints normalised date (or fallback) — never raw ISO datetime', () => {
    expect(SRC).toMatch(/toLocalDateString\(m\.date\)/);
  });
});

// ── 5. Bug-3 — GanttView null-safe owner access ─────────────────────────────

describe('GanttView — null-safe t.owner.split (bug-3)', () => {
  const SRC = read('components/GanttView.jsx');

  it('ownerOf treats missing owner as empty string', () => {
    // Must use `(t.owner || "")` rather than bare `t.owner.split(...)`.
    expect(SRC).toMatch(/\(t\.owner\s*\|\|\s*["']{2}\)\.split/);
  });

  it('saveOwner fallback is also null-safe', () => {
    expect(SRC).toMatch(/\(T_MAP\[id\]\?\.owner\s*\|\|\s*["']{2}\)\.split/);
  });
});
