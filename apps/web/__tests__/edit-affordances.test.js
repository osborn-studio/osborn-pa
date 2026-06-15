// __tests__/edit-affordances.test.js
// Regression guards for the 2026-05-13 trio of edit-affordance bugs.
// Source-level structural tests (same pattern as workbench-height-align)
// so we do not need a React/DOM environment for the suite.
//
// Bug #1 — Goal Skill card title is editable (click → textarea → Enter saves)
// Bug #2 — Goal Skill `…` menu renders in a Portal so it cannot be clipped
//          by the column scroll or covered by sibling cards
// Bug #3 — Schedule events (WeekGridView grid + DailyScheduleView strip)
//          open an Edit modal on click, supporting title / category /
//          date / start / end time

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

const GOAL_BOARD = read('components/GoalBoard.jsx');
const TIDE = read('components/TideCalendar.jsx');
const WEEK_GRID = read('components/WeekGridView.jsx');
const DAILY = read('components/DailyScheduleView.jsx');

describe('Bug #1 — Inline editable goal title', () => {
  it('GoalBoard accepts an onRename prop', () => {
    expect(GOAL_BOARD).toMatch(
      /function GoalBoard\(\{[^}]*onRename[^}]*\}\)/,
    );
  });

  it('TideCalendar wires patchGoal({text}) through renameGoal → GoalBoard', () => {
    expect(TIDE).toMatch(/renameGoal\s*=\s*useCallback/);
    expect(TIDE).toMatch(/patchGoal\(id,\s*\{\s*text:\s*trimmed\s*\}\)/);
    expect(TIDE).toMatch(/onRename=\{renameGoal\}/);
  });

  it('GCard renders EditableTitle that toggles to a textarea', () => {
    expect(GOAL_BOARD).toMatch(/function EditableTitle\(/);
    expect(GOAL_BOARD).toMatch(/<EditableTitle\b/);
    expect(GOAL_BOARD).toMatch(/<textarea\b/);
  });

  it('EditableTitle commits on Enter, cancels on Escape, blur saves', () => {
    expect(GOAL_BOARD).toMatch(/e\.key\s*===\s*["']Enter["']/);
    expect(GOAL_BOARD).toMatch(/e\.key\s*===\s*["']Escape["']/);
    expect(GOAL_BOARD).toMatch(/onBlur=\{commit\}/);
  });

  it('drag is disabled while editing so accidental drag-start cannot fire', () => {
    expect(GOAL_BOARD).toMatch(/draggable=\{!editing\}/);
    expect(GOAL_BOARD).toMatch(/if \(editing\) \{ e\.preventDefault\(\); return; \}/);
  });
});

describe('Bug #2 — Goal card `…` menu via React Portal', () => {
  it('GoalBoard imports createPortal from react-dom', () => {
    expect(GOAL_BOARD).toMatch(/import\s*\{\s*createPortal\s*\}\s*from\s*["']react-dom["']/);
  });

  it('CardMenuPortal renders via createPortal anchored to the trigger', () => {
    expect(GOAL_BOARD).toMatch(/function CardMenuPortal\(/);
    expect(GOAL_BOARD).toMatch(/createPortal\(/);
    expect(GOAL_BOARD).toMatch(/getBoundingClientRect\(\)/);
  });

  it('the trigger button has aria-haspopup and aria-expanded', () => {
    expect(GOAL_BOARD).toMatch(/aria-haspopup=["']menu["']/);
    expect(GOAL_BOARD).toMatch(/aria-expanded=\{open\}/);
  });

  it('menu closes on ancestor scroll (capture phase) and resize', () => {
    expect(GOAL_BOARD).toMatch(/addEventListener\(["']scroll["']/);
    expect(GOAL_BOARD).toMatch(/capture:\s*true/);
    expect(GOAL_BOARD).toMatch(/addEventListener\(["']resize["']/);
  });

  it('Portal panel sits at z-index 9999, well above sibling cards', () => {
    expect(GOAL_BOARD).toMatch(/zIndex:\s*9999/);
  });

  it('Portal panel flips upward when it would overflow the viewport bottom', () => {
    // The position computation must consider both directions.
    expect(GOAL_BOARD).toMatch(/fitsBelow/);
    expect(GOAL_BOARD).toMatch(/window\.innerHeight/);
  });
});

describe('Bug #3a — WeekGridView event edit modal', () => {
  it('declares editModal state', () => {
    expect(WEEK_GRID).toMatch(/setEditModal/);
  });

  it('opens the modal from onPointerUp when no drag happened (mode === "move")', () => {
    // Must look up the event by id and set the modal.
    expect(WEEK_GRID).toMatch(/if \(mode === ["']move["']\)/);
    expect(WEEK_GRID).toMatch(/setEditModal\(ev\)/);
  });

  it('renders EditModal with title / date / start / end / category', () => {
    expect(WEEK_GRID).toMatch(/function EditModal\(/);
    expect(WEEK_GRID).toMatch(/<EditModal\b/);
    // Form fields by their state shape.
    expect(WEEK_GRID).toMatch(/title:\s*event\.title/);
    expect(WEEK_GRID).toMatch(/date:\s*event\.date/);
    expect(WEEK_GRID).toMatch(/timeStart:\s*event\.timeStart/);
    expect(WEEK_GRID).toMatch(/timeEnd:\s*event\.timeEnd/);
    expect(WEEK_GRID).toMatch(/category:\s*event\.category/);
    // Three category buttons (Work / Event / Family) via the existing CATS array.
    expect(WEEK_GRID).toMatch(/CATS\.map\(/);
  });

  it('saves only the diffed fields to patchEvent', () => {
    expect(WEEK_GRID).toMatch(/const patch = \{\};/);
    expect(WEEK_GRID).toMatch(/if \(cleanTitle !== event\.title\) patch\.title/);
    expect(WEEK_GRID).toMatch(/patchEvent\(id, patch\)/);
  });

  it('exposes delete and done actions inside the edit modal', () => {
    expect(WEEK_GRID).toMatch(/function EditModal\(\{[^}]*onDelete[^}]*onToggleDone[^}]*\}\)/);
    expect(WEEK_GRID).toMatch(/aria-label=\{event\.done \? ["']取消完成["'] : ["']标记完成["']\}/);
    expect(WEEK_GRID).toMatch(/onClick=\{\(\) => onToggleDone\(event\)\}/);
    expect(WEEK_GRID).toMatch(/onClick=\{\(\) => onDelete\(event\)\}/);
    expect(WEEK_GRID).toMatch(/>删除<\/button>/);
  });

  it('recurring schedule deletes expose Google Calendar style scopes', () => {
    expect(WEEK_GRID).toMatch(/function RecurrenceDeleteModal/);
    expect(WEEK_GRID).toMatch(/仅此日程/);
    expect(WEEK_GRID).toMatch(/此日程及后续/);
    expect(WEEK_GRID).toMatch(/整个重复系列/);
    expect(DAILY).toMatch(/function RecurrenceDeleteModal/);
    expect(DAILY).toMatch(/仅此日程/);
    expect(DAILY).toMatch(/此日程及后续/);
    expect(DAILY).toMatch(/整个重复系列/);
  });

  it('keeps schedule modals centered and scrollable inside the viewport', () => {
    expect(WEEK_GRID).toMatch(/const MODAL_OVERLAY = \{[\s\S]*alignItems:\s*["']center["']/);
    expect(WEEK_GRID).toMatch(/const MODAL_OVERLAY = \{[\s\S]*overflowY:\s*["']auto["']/);
    expect(WEEK_GRID).toMatch(/const MODAL_CARD = \{[\s\S]*maxHeight:\s*["']calc\(100vh - 32px\)["']/);
    expect(WEEK_GRID).toMatch(/const MODAL_CARD = \{[\s\S]*overflowY:\s*["']auto["']/);
    expect(WEEK_GRID).not.toMatch(/alignItems:\s*["']flex-end["']/);
    expect(WEEK_GRID).not.toMatch(/borderRadius:\s*["']14px 14px 0 0["']/);
  });
});

describe('Bug #3b — DailyScheduleView event edit modal', () => {
  it('EventBlock content area exposes onEdit click handler', () => {
    expect(DAILY).toMatch(/function EventBlock\(\{[^}]*onEdit[^}]*\}\)/);
    expect(DAILY).toMatch(/if \(typeof onEdit === ["']function["']\) onEdit\(event\)/);
  });

  it('declares editTarget state and renders EditSchModal', () => {
    expect(DAILY).toMatch(/setEditTarget/);
    expect(DAILY).toMatch(/function EditSchModal\(/);
    expect(DAILY).toMatch(/<EditSchModal\b/);
  });

  it('saveEdit routes through outbox → /api/notion-schedule PATCH', () => {
    expect(DAILY).toMatch(/saveEdit\s*=\s*useCallback/);
    expect(DAILY).toMatch(/outbox\.enqueue\(\{[\s\S]*entity:\s*["']schedule["'][\s\S]*op:\s*["']patch["']/);
    expect(DAILY).toMatch(/\/api\/notion-schedule\?id=/);
  });

  it('passes onEdit={setEditTarget} to every rendered EventBlock', () => {
    expect(DAILY).toMatch(/onEdit=\{setEditTarget\}/);
  });

  it('exposes delete and done actions inside the edit modal', () => {
    expect(DAILY).toMatch(/function EditSchModal\(\{[^}]*onDelete[^}]*onToggleDone[^}]*\}\)/);
    expect(DAILY).toMatch(/aria-label=\{event\.done \? ["']取消完成["'] : ["']标记完成["']\}/);
    expect(DAILY).toMatch(/onClick=\{\(\) => onToggleDone\(event\)\}/);
    expect(DAILY).toMatch(/onClick=\{\(\) => onDelete\(event\)\}/);
    expect(DAILY).toMatch(/>删除<\/button>/);
  });

  it('keeps daily schedule modals centered and scrollable inside the viewport', () => {
    expect(DAILY).toMatch(/const MODAL_OVERLAY = \{[\s\S]*alignItems:\s*["']center["']/);
    expect(DAILY).toMatch(/const MODAL_OVERLAY = \{[\s\S]*overflowY:\s*["']auto["']/);
    expect(DAILY).toMatch(/const MODAL_CARD = \{[\s\S]*maxHeight:\s*["']calc\(100vh - 32px\)["']/);
    expect(DAILY).toMatch(/const MODAL_CARD = \{[\s\S]*overflowY:\s*["']auto["']/);
    expect(DAILY).not.toMatch(/alignItems:\s*["']flex-end["']/);
    expect(DAILY).not.toMatch(/borderRadius:\s*["']14px 14px 0 0["']/);
  });
});
