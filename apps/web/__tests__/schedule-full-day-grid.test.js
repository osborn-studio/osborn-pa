// __tests__/schedule-full-day-grid.test.js
// Regression guards for the 2026-05-13 "single-page 0:00-24:00" refactor.
//
// User requirement (paraphrased):
//   "I want to see the full 0:00–24:00 day on one page without internal
//    scrolling. The schedule tab matters most; the workbench second."
//
// Design (this file enforces):
//   * HOUR_START === 0 (was 6), HOUR_END === 24, TOTAL_HOURS === 24
//   * SLOT_H is no longer a module-level constant; instead the component
//     measures its grid container after layout and derives `slotH` so
//     24 * slotH ≈ container height. Clamped to [MIN_SLOT_H, MAX_SLOT_H].
//   * timeToY / yToTime accept slotH as a parameter (was implicit constant)
//   * gridH = TOTAL_HOURS * slotH (the state, not the constant)
//   * Schedule tab wraps renderSchedule in a flex column at
//     `height: calc(100vh - 106px)` so the surface gets a finite parent
//     and the 24h grid can size against it (same dimension as workbench
//     grid row, so Calendar inside fits identically in both contexts).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

const GRID = read('components/WeekGridView.jsx');
const TIDE = read('components/TideCalendar.jsx');

describe('WeekGridView — full 0:00-24:00 hour grid', () => {
  it('HOUR_START is 0 (the full day starts at midnight)', () => {
    expect(GRID).toMatch(/const HOUR_START\s*=\s*0;/);
  });

  it('HOUR_END is 24 (the grid covers the full day)', () => {
    expect(GRID).toMatch(/const HOUR_END\s*=\s*24;/);
  });

  it('TOTAL_HOURS is HOUR_END - HOUR_START (= 24, not 18)', () => {
    expect(GRID).toMatch(/const TOTAL_HOURS\s*=\s*HOUR_END\s*-\s*HOUR_START;/);
  });
});

describe('WeekGridView — responsive slotH (no module-level SLOT_H constant)', () => {
  it('introduces NATURAL_SLOT_H / MIN_SLOT_H / MAX_SLOT_H clamp constants', () => {
    expect(GRID).toMatch(/const NATURAL_SLOT_H\s*=/);
    expect(GRID).toMatch(/const MIN_SLOT_H\s*=/);
    expect(GRID).toMatch(/const MAX_SLOT_H\s*=/);
  });

  it('no in-code references to the old SLOT_H identifier (only the migration comment)', () => {
    // Strip the explanatory comment(s) introduced by this PR.
    const stripped = GRID.replace(/\/\/[^\n]*SLOT_H[^\n]*/g, '');
    expect(stripped).not.toMatch(/\bSLOT_H\b/);
  });

  it('slotH is component state (useState) seeded with NATURAL_SLOT_H', () => {
    expect(GRID).toMatch(/const \[slotH,\s*setSlotH\]\s*=\s*useState\(NATURAL_SLOT_H\)/);
  });

  it('measures grid container via useLayoutEffect + ResizeObserver + window resize', () => {
    expect(GRID).toMatch(/useLayoutEffect/);
    expect(GRID).toMatch(/ResizeObserver/);
    expect(GRID).toMatch(/addEventListener\(["']resize["']/);
  });

  it('clamps measured slotH into [MIN_SLOT_H, MAX_SLOT_H]', () => {
    expect(GRID).toMatch(/Math\.max\(MIN_SLOT_H,\s*Math\.min\(MAX_SLOT_H,/);
  });

  it('avoids sub-pixel re-render thrash (only updates when delta > 0.5px)', () => {
    expect(GRID).toMatch(/Math\.abs\(prev\s*-\s*next\)\s*>\s*0\.5/);
  });

  it('gridH is computed from the dynamic slotH state', () => {
    expect(GRID).toMatch(/const gridH\s*=\s*TOTAL_HOURS\s*\*\s*slotH;/);
  });
});

describe('WeekGridView — helpers accept slotH as a parameter', () => {
  it('timeToY signature is (t, slotH)', () => {
    expect(GRID).toMatch(/function timeToY\(t,\s*slotH\)/);
  });

  it('yToTime signature is (y, slotH, snap?, allowEnd?)', () => {
    expect(GRID).toMatch(/function yToTime\(y,\s*slotH,\s*snap[^)]*allowEnd[^)]*\)/);
  });

  it('component callers pass slotH at every call site (no bare timeToY/yToTime)', () => {
    // The deprecated 1-arg call form must not appear anywhere in the
    // component body. Quick regex: timeToY without slotH after the comma.
    expect(GRID).not.toMatch(/timeToY\([^,)]+\)\s*[^,)]/);
    // yToTime always has at least 2 args (y, slotH, ...).
    expect(GRID).not.toMatch(/yToTime\([^,)]+\)\s*[^,)]/);
  });
});

describe('WeekGridView — drag callbacks add slotH to their deps', () => {
  it('onPointerDown depends on [measureCols, slotH]', () => {
    expect(GRID).toMatch(/onPointerDown[\s\S]*?\}, \[measureCols, slotH\]\)/);
  });

  it('applyDragMove depends on [drag, slotH]', () => {
    expect(GRID).toMatch(/applyDragMove[\s\S]*?\}, \[drag, slotH\]\)/);
  });

  it('onGridClick depends on [drag, slotH]', () => {
    expect(GRID).toMatch(/onGridClick[\s\S]*?\}, \[drag, slotH\]\)/);
  });

  it('onGoalDrop depends on [linkGoalAsEvent, slotH]', () => {
    expect(GRID).toMatch(/onGoalDrop[\s\S]*?\}, \[linkGoalAsEvent, slotH\]\)/);
  });
});

describe('WeekGridView — cross-day drag rendering', () => {
  it('uses eventsForRenderedDate so the dragged card is rendered in the target date column before pointerup', () => {
    expect(GRID).toMatch(/function eventsForRenderedDate\(events,\s*date,\s*drag\)/);
    expect(GRID).toMatch(/drag\.curDate !== date/);
    expect(GRID).toMatch(/events\.find\(ev => ev\.id === drag\.id\)/);
    expect(GRID).toMatch(/const dayEvs = eventsForRenderedDate\(events,\s*date,\s*drag\);/);
  });

  it('does not duplicate the dragged card when it is still in its original date column', () => {
    expect(GRID).toMatch(/dayEvs\.some\(ev => ev\.id === dragged\.id\)/);
  });
});

describe('WeekGridView — end time clamping while dragging', () => {
  it('addHours clamps at 24:00 instead of wrapping late-day events to 00:xx', () => {
    expect(GRID).toMatch(/const total = Math\.min\(HOUR_END \* 60,\s*hh \* 60 \+ mm \+ h \* 60\);/);
    expect(GRID).not.toMatch(/Math\.floor\(total \/ 60\) % 24/);
  });
});

describe('Schedule tab — height-constrained surface so 24h can single-page fit', () => {
  it('renderSchedule wraps standalone content in life-os-schedule-surface with dynamic viewport height', () => {
    expect(TIDE).toMatch(/className=["']life-os-schedule-surface["']/);
    expect(TIDE).toMatch(/height:\s*embedded\s*\?\s*["']100%["']\s*:\s*["']calc\(100dvh\s*-\s*106px\)["'][^}]*flexDirection:\s*["']column["']/);
  });

  it('workspace embeds the schedule with parent-controlled height', () => {
    expect(TIDE).toMatch(/const renderSchedule = \(\{ embedded = false \} = \{\}\)/);
    expect(TIDE).toMatch(/\{renderSchedule\(\{ embedded:\s*true \}\)\}/);
  });

  it('toolbar row is flexShrink:0 so the calendar gets all remaining vertical space', () => {
    // The toolbar (Calendar label + view toggle buttons) must not absorb
    // grow space, otherwise the 24h grid loses room.
    expect(TIDE).toMatch(/life-os-schedule-surface[\s\S]*flexShrink:\s*0/);
  });

  it('inner calendar wrapper uses flex:1 + minHeight:0 so the grid can shrink', () => {
    expect(TIDE).toMatch(/flex:\s*1,\s*minHeight:\s*0,\s*display:\s*["']flex["'][^}]*flexDirection:\s*["']column["']/);
  });
});

describe('Schedule week toolbar — Today button is centered', () => {
  it('WeekGridView uses a 3-column toolbar with 今日 in the center column', () => {
    expect(GRID).toMatch(/gridTemplateColumns:\s*["']1fr auto 1fr["']/);
    expect(GRID).toMatch(/<button[\s\S]*?title=["']定位到今天所在周["'][\s\S]*?>今日<\/button>[\s\S]*?<div style=\{\{ display:\s*["']flex["'], justifyContent:\s*["']flex-end["'] \}\}>/);
  });

  it('WeekScheduleView uses the same centered 今日 toolbar structure', () => {
    const WEEK = read('components/WeekScheduleView.jsx');
    expect(WEEK).toMatch(/gridTemplateColumns:\s*["']1fr auto 1fr["']/);
    expect(WEEK).toMatch(/<button[\s\S]*?title=["']定位到今天所在周["'][\s\S]*?>今日<\/button>[\s\S]*?<div style=\{\{ display:\s*["']flex["'], justifyContent:\s*["']flex-end["'] \}\}>/);
  });
});
