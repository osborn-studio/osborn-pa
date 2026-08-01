// __tests__/schedule-event-menu.test.js
// Regression guards for the 2026-05-13 schedule event menu redesign
// (design doc 19_SCHEDULE_EVENT_MENU.md). Source-level structural
// assertions only — same pattern as the earlier 2026-05-13 fixes.
//
// Bug brief:
//   * The bottom-right ✓ button on schedule cards was conflating
//     "event executed" with "goal achieved".
//   * No way to delete an event from the UI; ✓ was the only affordance.
//   * No "Add linked Goal" inversion of the existing goal→schedule flow.
//
// Fix:
//   * Layout swap: ✓ moves to bottom-left, `…` overflow menu appears at
//     bottom-right (both views).
//   * Menu items: Mark Complete · Add Linked Goal · Edit · Delete.
//   * Add Linked Goal modal creates a Goal Skill goal seeded from the
//     event, with `note` carrying a back-reference; event's `notes` get
//     a mirror reference.
//   * Backend gains DELETE /api/notion-schedule?id=… and a canonical
//     deleteScheduleItem export.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

const MENU = read('components/schedule/EventActionMenu.jsx');
const ADD_GOAL_MODAL = read('components/schedule/AddLinkedGoalModal.jsx');
const WEEK_GRID = read('components/WeekGridView.jsx');
const DAILY = read('components/DailyScheduleView.jsx');
const WEEK_STRIP = read('components/WeekScheduleView.jsx');
const TIDE = read('components/TideCalendar.jsx');
const ROUTE = read('app/api/notion-schedule/route.js');
const CANON = read('app/api/lib/services/canonical-schedule.js');

describe('Shared EventActionMenu', () => {
  it('imports createPortal from react-dom and renders to document.body', () => {
    expect(MENU).toMatch(/import\s*\{\s*createPortal\s*\}\s*from\s*['"]react-dom['"]/);
    expect(MENU).toMatch(/createPortal\(/);
    expect(MENU).toMatch(/document\.body/);
  });

  it('positions via getBoundingClientRect and flips upward on viewport overflow', () => {
    expect(MENU).toMatch(/getBoundingClientRect\(\)/);
    expect(MENU).toMatch(/fitsBelow/);
    expect(MENU).toMatch(/window\.innerHeight/);
  });

  it('closes on ancestor scroll (capture phase) and resize', () => {
    expect(MENU).toMatch(/addEventListener\(['"]scroll['"]/);
    expect(MENU).toMatch(/capture:\s*true/);
    expect(MENU).toMatch(/addEventListener\(['"]resize['"]/);
  });

  it('panel has role="menu", trigger contract documented in design doc', () => {
    expect(MENU).toMatch(/role=["']menu["']/);
    expect(MENU).toMatch(/zIndex:\s*9999/);
  });

  it('renders the four required items: mark / add goal / edit / delete', () => {
    expect(MENU).toMatch(/标记完成/);
    expect(MENU).toMatch(/取消完成/);
    expect(MENU).toMatch(/添加关联目标/);
    expect(MENU).toMatch(/编辑/);
    expect(MENU).toMatch(/删除/);
  });

  it('delete item uses destructive red colour', () => {
    expect(MENU).toMatch(/color:\s*['"]#e85d5d['"][^}]*}[\s\S]*onClick=\{\(\)\s*=>\s*\{\s*onDelete/);
  });
});

describe('AddLinkedGoalModal', () => {
  it('uses COLS for the column chips and offers every goal horizon', () => {
    expect(ADD_GOAL_MODAL).toMatch(/import\s*\{\s*COLS\s*\}\s*from\s*['"]\.\.\/lib['"]/);
    expect(ADD_GOAL_MODAL).toMatch(/COLS\.map\(/);
  });

  it('prefills title from event.title and computes default column from event.date', () => {
    expect(ADD_GOAL_MODAL).toMatch(/event\?\.title/);
    expect(ADD_GOAL_MODAL).toMatch(/defaultColumnFor\(event\?\.date\)/);
  });

  it('save delivers { text, column } and Enter (no shift) submits', () => {
    expect(ADD_GOAL_MODAL).toMatch(/onSave\(\{\s*text:[^,]+,\s*column[\s\S]*?\}\)/);
    expect(ADD_GOAL_MODAL).toMatch(/e\.key\s*===\s*['"]Enter['"]/);
  });

  it('disables save button when title is empty', () => {
    expect(ADD_GOAL_MODAL).toMatch(/disabled=\{!canSave\}/);
  });
});

describe('WeekGridView — layout swap + menu wiring', () => {
  it('imports the shared menu and add-goal modal', () => {
    expect(WEEK_GRID).toMatch(/import EventActionMenu from ['"]\.\/schedule\/EventActionMenu['"]/);
    expect(WEEK_GRID).toMatch(/import AddLinkedGoalModal from ['"]\.\/schedule\/AddLinkedGoalModal['"]/);
  });

  it('declares menuOpenId, addGoalEvent, and menuTriggerRefs state', () => {
    expect(WEEK_GRID).toMatch(/setMenuOpenId/);
    expect(WEEK_GRID).toMatch(/setAddGoalEvent/);
    expect(WEEK_GRID).toMatch(/menuTriggerRefs/);
  });

  it('✓ button moves to LEFT (bottom: 6, left: 4) and dims the card only', () => {
    // The CSS for the left-bottom checkbox.
    expect(WEEK_GRID).toMatch(/bottom:\s*6,\s*left:\s*4/);
    // The title clarifies the semantic split — event vs goal.
    expect(WEEK_GRID).toMatch(/标记完成（仅事件执行）/);
  });

  it('NEW `…` button at bottom-right with proper ARIA + ref plumbing', () => {
    expect(WEEK_GRID).toMatch(/bottom:\s*6,\s*right:\s*4/);
    expect(WEEK_GRID).toMatch(/aria-label=["']更多操作["']/);
    expect(WEEK_GRID).toMatch(/aria-haspopup=["']menu["']/);
    expect(WEEK_GRID).toMatch(/menuTriggerRefs\.current\[ev\.id\]/);
  });

  it('renders one shared EventActionMenu instance gated by menuOpenId', () => {
    expect(WEEK_GRID).toMatch(/<EventActionMenu/);
    expect(WEEK_GRID).toMatch(/onDelete=\{\(\)\s*=>\s*deleteEvent\(ev\)\}/);
  });

  it('declares deleteEvent that confirms + DELETE /api/notion-schedule', () => {
    expect(WEEK_GRID).toMatch(/const deleteEvent\s*=\s*useCallback/);
    expect(WEEK_GRID).toMatch(/window\.confirm\(/);
    expect(WEEK_GRID).toMatch(/method:\s*['"]DELETE['"]/);
  });

  it('accepts an onAddLinkedGoal prop and passes it to AddLinkedGoalModal save', () => {
    expect(WEEK_GRID).toMatch(/function WeekGridView\(\{[^}]*onAddLinkedGoal[^}]*\}\)/);
    expect(WEEK_GRID).toMatch(/onAddLinkedGoal\(ev,\s*\{\s*text,\s*column\s*\}\)/);
  });
});

describe('DailyScheduleView — layout swap + menu wiring', () => {
  it('imports the shared menu and modal', () => {
    expect(DAILY).toMatch(/import EventActionMenu from ['"]\.\/schedule\/EventActionMenu['"]/);
    expect(DAILY).toMatch(/import AddLinkedGoalModal from ['"]\.\/schedule\/AddLinkedGoalModal['"]/);
  });

  it('EventBlock accepts onMenuOpen + menuOpen + menuTriggerRef props', () => {
    expect(DAILY).toMatch(/function EventBlock\(\{[^}]*onMenuOpen[^}]*menuOpen[^}]*menuTriggerRef[^}]*\}\)/);
  });

  it('✓ button title clarifies it means "event execution only"', () => {
    expect(DAILY).toMatch(/标记完成（仅事件执行）/);
  });

  it('declares deleteEvent and menuOpenId state', () => {
    expect(DAILY).toMatch(/const deleteEvent\s*=\s*useCallback/);
    expect(DAILY).toMatch(/method:\s*['"]DELETE['"]/);
    expect(DAILY).toMatch(/setMenuOpenId/);
  });

  it('renders <EventActionMenu> + <AddLinkedGoalModal> at the root', () => {
    expect(DAILY).toMatch(/<EventActionMenu\b[\s\S]*?onDelete=\{\(\)\s*=>\s*deleteEvent\(ev\)\}/);
    expect(DAILY).toMatch(/<AddLinkedGoalModal/);
  });

  it('accepts onAddLinkedGoal prop on the component signature', () => {
    expect(DAILY).toMatch(/function DailyScheduleView\(\{[^}]*onAddLinkedGoal[^}]*\}\)/);
  });
});

describe('WeekScheduleView propagates onAddLinkedGoal to DailyScheduleView', () => {
  it('forwards the prop to the inner DailyScheduleView', () => {
    expect(WEEK_STRIP).toMatch(/function WeekScheduleView\(\{[^}]*onAddLinkedGoal[^}]*\}\)/);
    expect(WEEK_STRIP).toMatch(/onAddLinkedGoal=\{onAddLinkedGoal\}/);
  });
});

describe('TideCalendar — addLinkedGoalForEvent plumbing', () => {
  it('declares addLinkedGoalForEvent that POSTs to the canonical goals API with schedule_link source', () => {
    expect(TIDE).toMatch(/addLinkedGoalForEvent\s*=\s*useCallback/);
    expect(TIDE).toMatch(/source:\s*['"]schedule_link['"]/);
    expect(TIDE).toMatch(/const GOALS_API = ["']\/api\/life\/goals["']/);
    expect(TIDE).toMatch(/const goalRes = await fetch\(GOALS_API/);
  });

  it('writes a back-reference to the event notes via PATCH /api/notion-schedule', () => {
    expect(TIDE).toMatch(/关联目标/);
    expect(TIDE).toMatch(/method:\s*['"]PATCH['"][\s\S]*?\/api\/notion-schedule\?id=/);
  });

  it('refreshes goals after creation so Goal Board reflects the new card', () => {
    // After successful creation, addLinkedGoalForEvent re-calls fetchNotionGoals.
    expect(TIDE).toMatch(/addLinkedGoalForEvent[\s\S]{0,2000}fetchNotionGoals\(true\)/);
  });

  it('passes onAddLinkedGoal to both grid and strip schedule views', () => {
    expect(TIDE).toMatch(/<WeekGridView\b[^>]*onAddLinkedGoal=\{addLinkedGoalForEvent\}/);
    expect(TIDE).toMatch(/<WeekScheduleView\b[^>]*onAddLinkedGoal=\{addLinkedGoalForEvent\}/);
  });
});

describe('Backend — DELETE /api/notion-schedule', () => {
  it('exports a DELETE method that respects the canonical flag', () => {
    expect(ROUTE).toMatch(/export\s+async\s+function\s+DELETE\(/);
    expect(ROUTE).toMatch(/isCanonicalEnabled\(\)/);
  });

  it('archives the Notion mirror page when the canonical row had one', () => {
    expect(ROUTE).toMatch(/archived:\s*true/);
  });

  it('returns 400 when id missing, 404 when not found', () => {
    expect(ROUTE).toMatch(/missing_id/);
    expect(ROUTE).toMatch(/not_found/);
  });
});

describe('Backend — canonical-schedule.deleteScheduleItem', () => {
  it('exports deleteScheduleItem that hard-deletes the Supabase row', () => {
    // Phase 3 scoping added an optional scope param — accept both signatures.
    expect(CANON).toMatch(/export\s+async\s+function\s+deleteScheduleItem\(id(,\s*scope\s*=\s*\{\})?\)/);
    expect(CANON).toMatch(/\.from\(["']calendar_events["']\)/);
    expect(CANON).toMatch(/\.delete\(\)/);
    expect(CANON).toMatch(/\.eq\(["']id["'],\s*id\)/);
  });

  it('throws err.statusCode = 404 when no row matched', () => {
    expect(CANON).toMatch(/err\.statusCode\s*=\s*404/);
  });
});
