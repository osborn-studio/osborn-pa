// __tests__/calendar-mobile-ux.test.js
// Coverage for the 2026-08-15 mobile schedule UX batch:
//
//   1. Mobile default view — narrow viewports start on the 3-day grid
//      (7 columns are unreadable at ~375px), set post-mount to avoid
//      SSR hydration drift (BottomNav philosophy).
//   2. Natural-flow layout — the desktop fixed-height app-shell
//      (calc(100vh - 106px) + overflow hidden) is released ≤760px so
//      phones get a single page scroll instead of nested scrollers.
//   3. Touch ergonomics — coarse-pointer cards allow scroll-through
//      (touchAction pan-y), tap opens the edit modal, drags require
//      real movement, pointercancel (browser scroll takeover) never
//      opens the edit modal, and buttons/handles enlarge on touch.
//   4. Bottom nav collision — .humaner-nav no longer docks fixed-bottom
//      ≤600px where BottomNav (.pa-bottom-nav, z-index 900) fully
//      covered it (module tabs were unreachable on phones).
//   5. Month view fits any width — no minWidth: 520 forced horizontal
//      scroll; 7 columns use minmax(0, 1fr) and cells collapse to dots.
//   6. Modals become bottom sheets on phones with 16px inputs (iOS
//      zoom guard) and ≥42px action buttons.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

const TIDE = read('components/TideCalendar.jsx');
const GRID = read('components/WeekGridView.jsx');
const MONTH = read('components/MonthCalendarView.jsx');
const DAILY = read('components/DailyScheduleView.jsx');
const WEEK_STRIP = read('components/WeekScheduleView.jsx');
const CSS = read('app/globals.css');
const HOOK = read('components/useCoarsePointer.js');

describe('mobile default view — 3-day grid on narrow screens', () => {
  it('switches the default calendar range to 3day on ≤760px viewports', () => {
    expect(TIDE).toContain('matchMedia?.("(max-width: 760px)")');
    expect(TIDE).toMatch(/setCalendarRange\("3day"\)/);
  });

  it('keeps the desktop week default in initial state (no SSR drift)', () => {
    expect(TIDE).toMatch(/useState\("week"\)/);
    // The mobile switch must live in an effect (post-mount), not in the
    // useState initializer.
    expect(TIDE).not.toMatch(/useState\(\(\) =>[^)]*matchMedia/);
  });

  it('does not re-shrink the grid below natural hour height on narrow screens', () => {
    // The slotH fit computation is height-constrained desktop logic; in
    // natural-flow mobile mode it would self-reference, so narrow screens
    // must bail out to NATURAL_SLOT_H.
    expect(GRID).toContain('matchMedia?.("(max-width: 760px)").matches');
    expect(GRID).toMatch(/prev === NATURAL_SLOT_H \? prev : NATURAL_SLOT_H/);
  });
});

describe('natural-flow layout — fixed app-shell released on phones', () => {
  it('overrides the fixed-height schedule surface ≤760px via CSS', () => {
    expect(TIDE).toMatch(/@media \(max-width: 760px\)\s*\{[^}]*\.life-os-schedule-surface\s*\{\s*height:\s*auto\s*!important;\s*overflow:\s*visible\s*!important;/s);
  });

  it('keeps the desktop inline height for the shell (regression guard)', () => {
    expect(TIDE).toMatch(/height:\s*"calc\(100vh - 106px\)"/);
  });

  it('lets the task panel flow naturally instead of a capped inner scroller', () => {
    expect(TIDE).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.calendar-task-panel\s*\{[^}]*max-height:\s*none;/);
    expect(TIDE).not.toMatch(/max-height:\s*240px/);
  });
});

describe('touch ergonomics — WeekGridView on coarse pointers', () => {
  it('detects coarse pointers via a hydration-safe shared hook', () => {
    expect(HOOK).toContain('(hover: none) and (pointer: coarse)');
    expect(HOOK).toMatch(/useState\(false\)/);
    GRID.split('\n').forEach(() => {});
    expect(GRID).toMatch(/import useCoarsePointer from "\.\/useCoarsePointer"/);
    expect(TIDE).toMatch(/import useCoarsePointer from "\.\/useCoarsePointer"/);
  });

  it('cards let scroll pass through and open the edit modal on tap', () => {
    expect(GRID).toMatch(/touchAction:\s*isCoarse \? "pan-y" : "none"/);
    expect(GRID).toMatch(/onPointerDown=\{isCoarse \? undefined : e => onPointerDown\(e, ev, "move"\)\}/);
    expect(GRID).toMatch(/onClick=\{isCoarse[\s\S]*?setEditModal\(ev\)/);
  });

  it('requires real movement before a drag suppresses the tap-to-edit', () => {
    expect(GRID).toMatch(/moved:\s*false/);
    expect(GRID).toMatch(/Math\.abs\(e\.clientX - drag\.startClientX\) \+ Math\.abs\(e\.clientY - drag\.startClientY\) > 6/);
    expect(GRID).toMatch(/if \(!drag\.moved\) \{\s*const ev = events\.find\(e => e\.id === id\);/);
  });

  it('pointercancel clears drag state without opening the edit modal', () => {
    expect(GRID).toMatch(/const onPointerCancel = useCallback\(/);
    expect(GRID).toMatch(/onPointerCancel=\{onPointerCancel\}/);
    expect(GRID).not.toMatch(/onPointerCancel=\{onPointerUp\}/);
    // The cancel handler must not reference setEditModal.
    const cancelFn = GRID.match(/const onPointerCancel = useCallback\(\(\) => \{[\s\S]*?\}, \[drag\]\);/);
    expect(cancelFn).toBeTruthy();
    expect(cancelFn[0]).not.toContain('setEditModal');
  });

  it('enlarges touch targets on coarse pointers', () => {
    // Event card ✓/⋯ buttons: 24px on touch vs 16px on desktop.
    expect(GRID).toMatch(/width:\s*isCoarse \? 24 : 16/);
    // Resize handles grow from 6px to 14px so a finger can grab them.
    expect(GRID).toMatch(/height:\s*isCoarse \? 14 : 6/);
    // Toolbar buttons reach a 34px minimum height.
    expect(GRID).toMatch(/minHeight:\s*isCoarse \? 34 : undefined/);
    expect(TIDE).toMatch(/height:\s*isCoarse \? 34 : 26/);
    expect(MONTH).toMatch(/minHeight:\s*isCoarse \? 34 : undefined/);
    expect(WEEK_STRIP).toMatch(/minHeight:\s*isCoarse \? 34 : undefined/);
  });

  it('auto-scrolls to the current hour once on phones', () => {
    expect(GRID).toMatch(/autoScrolledRef/);
    expect(GRID).toMatch(/window\.scrollY !== 0/);
    expect(GRID).toMatch(/window\.scrollTo\(0, Math\.max\(0, top\)\)/);
  });
});

describe('bottom nav collision — module tabs reachable on phones', () => {
  it('no longer docks .humaner-nav to the bottom on ≤600px', () => {
    // Extract the ≤600px media block and assert the fixed-bottom rule
    // is gone (it was fully covered by .pa-bottom-nav, z-index 900).
    const block = CSS.match(/@media \(max-width: 600px\)\s*\{([\s\S]*?)\n\}/);
    expect(block).toBeTruthy();
    expect(block[1]).not.toMatch(/\.humaner-nav\s*\{[^}]*position:\s*fixed/s);
    expect(block[1]).toMatch(/\.humaner-main\s*\{[^}]*padding-bottom:\s*calc\(68px/s);
  });

  it('keeps bottom clearance for BottomNav across the whole ≤767px range', () => {
    const block = CSS.match(/@media \(max-width: 767px\)\s*\{([\s\S]*?)\n\}/);
    expect(block).toBeTruthy();
    expect(block[1]).toMatch(/\.humaner-main\s*\{[^}]*padding-bottom:\s*calc\(68px \+ env\(safe-area-inset-bottom/s);
  });
});

describe('month view fits any screen width', () => {
  it('drops the forced 520px minimum width (no horizontal scroll)', () => {
    expect(MONTH).not.toContain('minWidth: 520');
    expect(MONTH).toMatch(/repeat\(7, minmax\(0, 1fr\)\)/);
  });

  it('collapses event chips to dots on narrow screens', () => {
    expect(MONTH).toMatch(/className="mc-ev-text"/);
    expect(CSS).toMatch(/@media \(max-width: 600px\)\s*\{[^}]*\.mc-ev-text\s*\{\s*display:\s*none;/s);
  });
});

describe('schedule modals become mobile bottom sheets', () => {
  it('globals.css defines the shared modal classes', () => {
    expect(CSS).toMatch(/\.wk-modal-overlay\s*\{\s*align-items:\s*flex-end/s);
    expect(CSS).toMatch(/\.wk-modal-card\s*\{[^}]*border-radius:\s*14px 14px 0 0/s);
    expect(CSS).toMatch(/\.wk-modal-card input,\s*\.wk-modal-card select\s*\{\s*font-size:\s*16px/s);
    expect(CSS).toMatch(/\.wk-btn\s*\{\s*min-height:\s*42px/s);
    expect(CSS).toMatch(/\.wk-modal-date\s*\{\s*flex-basis:\s*100%/);
  });

  it('both grid and strip view modals carry the classes', () => {
    for (const [name, src] of [['grid', GRID], ['strip', DAILY]]) {
      expect(src.match(/className="wk-modal-overlay"/g)?.length, name).toBeGreaterThanOrEqual(2);
      expect(src.match(/className="wk-modal-card"/g)?.length, name).toBeGreaterThanOrEqual(2);
      expect(src.match(/className="wk-modal-row"/g)?.length, name).toBeGreaterThanOrEqual(2);
      expect(src.match(/className="wk-modal-date"/g)?.length, name).toBeGreaterThanOrEqual(2);
      expect(src.match(/className="wk-btn"/g)?.length, name).toBeGreaterThanOrEqual(4);
    }
  });
});
