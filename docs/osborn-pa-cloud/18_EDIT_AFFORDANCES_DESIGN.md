# 18 Edit Affordances Design — Goal Title, Card Menu Portal, Schedule Edit Modal

**Version:** 0.1.0
**Date:** 2026-05-13
**Status:** Approved (Osborn requested fixes 2026-05-13)
**Related:** `15_CHANGELOG.md`, `apps/web/components/GoalBoard.jsx`, `apps/web/components/WeekGridView.jsx`, `apps/web/components/DailyScheduleView.jsx`

---

## 0. TL;DR

Three independent but related UI bugs in the Life OS surface, all fixed in one PR:

1. **Goal Skill card title is read-only** → click title to inline-edit, Enter to save, Esc to cancel.
2. **Goal Skill `…` context menu is covered by adjacent cards and clipped by column scroll** → render the menu in a React Portal anchored to the trigger via `getBoundingClientRect()`.
3. **Schedule events have no edit affordance** → tap (without drag) on an event opens an EditEventModal that supports title, category, date, start/end time, and delete.

All three fixes preserve existing keyboard, drag, and offline-write behaviour. Outbox (Phase B) handles every write so offline edits replay automatically.

---

## 1. Bug #1 — Inline editable goal title

### Symptom

The goal card renders the title as a static `<p>{g.text}</p>` inside `.goal-card-text-wrap` (`GoalBoard.jsx:319`). The user has no way to fix typos or rewrite the goal without deleting the card and re-creating it.

### Root cause

No edit affordance was ever wired into `GCard`. The legacy approach was "delete-and-recreate" which loses goal lineage (created_at, status history, linked events).

### Design

Replace the static `<p>` with an `EditableTitle` sub-component that:

| State | Render | Trigger |
|---|---|---|
| `view` (default) | `<p>` with same styles | click → `edit` |
| `edit` | `<textarea>` auto-sized, autoFocus, value preselected | Enter (no shift) → save; Esc → cancel; blur → save |

**Drag interlock**: the parent `<div draggable>` consumes the click for drag-start. Two safeguards:

1. `onClick` handler on the `<p>` calls `e.stopPropagation()` and toggles to edit mode.
2. While in edit mode, the parent `<div>` toggles `draggable={false}` so accidental drag-start cannot fire while the user is mid-edit. Restore `draggable={true}` on save/cancel.

**Save path**: `patchGoal(g.id, { text: newText.trim() })`. The existing `patchGoal` in `TideCalendar.jsx:190` already routes through outbox (Phase B), updates IDB optimistically (Phase A), and replays on reconnect. Empty trimmed text is rejected (revert to original).

**Cancelled handling**: Esc restores original text without firing any network call. `_dirty` bit is not touched.

### Edge cases

- Card is in `cancelled` status → editing still allowed (no semantic conflict).
- Card is being dragged → `setDragId(null)` clears drag state; while editing, drag is disabled so this is moot.
- Two simultaneous edits across devices (rare for single user) → outbox last-writer-wins, same as every other field; no special UX.

---

## 2. Bug #2 — Goal card `…` menu clipped and covered

### Symptom

Clicking the `…` button at the bottom-right of a goal card opens a context menu (移到日程 / 移动 / 状态 / 归档 / 删除). When this menu pops below a card:

1. If the card is at the top of the column, the menu extends below the next card and **is visually covered** by that card.
2. The column's `overflow: auto` (`lib.js:118 colBody`) **clips the menu** if it extends past the column's lower edge.

### Root cause

The menu (`cardMenu` in `lib.js:124`) uses `position: absolute` with `z-index: 50`. Both fail in this context:

- **Stacking context**: `z-index: 50` is local to the card's stacking context. Sibling cards rendered later in the DOM paint after it, so the next card visually overlays the menu.
- **Overflow clipping**: `position: absolute` is relative to the nearest positioned ancestor (`.goal-card-menu-trigger`). The column scroll container (`colBody`) has `overflow: auto`, which clips any descendant that extends past the column box.

### Design — React Portal

Render the menu through `ReactDOM.createPortal(menu, document.body)` so it escapes the column's stacking context and overflow:

- Position computed from `triggerRef.current.getBoundingClientRect()`:
  - `top` = `rect.bottom + window.scrollY + 4`
  - `right` = `window.innerWidth - rect.right - window.scrollX`
- `position: fixed`, `z-index: 9999`
- On `window.resize` or `scroll`, either recompute or close-on-scroll (we choose **close-on-scroll** — simpler, matches macOS native menu behaviour).
- Outside-click closes the menu via the existing `setMenu(null)` chain in `GoalBoard.jsx:140`; the document click listener already excludes elements with `data-cm` attribute, so we add `data-cm` to the Portal root.

### Implementation notes

- Portal only renders client-side. Guard with `typeof document !== "undefined"` for SSR safety.
- The trigger button stays in place (in-card). Only the dropdown panel moves to the Portal.
- ARIA: the trigger gets `aria-haspopup="menu"` and `aria-expanded={open}`. The Portal panel gets `role="menu"`.

### Edge case — viewport edge

If the trigger is near the bottom of the viewport, the menu would overflow downward. Flip to upward open: if `rect.bottom + MENU_HEIGHT > window.innerHeight`, set `top = rect.top + window.scrollY - MENU_HEIGHT - 4`. `MENU_HEIGHT` is `maxHeight: 280` from `lib.js` plus a small buffer.

---

## 3. Bug #3 — Schedule event has no edit affordance

### Symptom

In both `WeekGridView` and `DailyScheduleView`, the only way to change an event's title, category, date, or time is to delete the event and recreate it (or use the voice reschedule hint in `DailyScheduleView`, which only changes time). There is no UI for editing title or category at all.

### Root cause

`WeekGridView` event card has `onPointerDown` for drag/resize but no click → edit path. `DailyScheduleView`'s `EventBlock` has `✓` and voice-reschedule buttons but no edit button or click target.

### Design — `EditEventModal`

Reuse the existing `AddModal` form layout (already wired with title input, date, timeStart, timeEnd, category buttons). Two extensions:

1. **`EditEventModal`** — same fields as `AddModal`, prefilled from the event, plus a **Delete** button on the left. Save calls `patchEvent`, Delete calls `DELETE /api/notion-schedule?id=…`.
2. **Click detection in `WeekGridView`** — `onPointerUp` already computes `changed = curDate !== origDate || curTs !== origTs || curTe !== origTe`. When `!changed` AND `drag.mode === "move"`, treat as click → open `EditEventModal(ev)`.
3. **Click handler in `DailyScheduleView`** — add an `onClick` to `EventBlock`'s content wrapper that opens the modal (excluding the `✓` button and mic button via `e.target.closest(...)` checks).

### Why "no-movement pointerup = edit" is safe

`onPointerUp` fires after every pointer interaction including those with zero displacement. The existing `changed` flag is the perfect signal:

| Pointer down → up | `changed` | Action |
|---|---|---|
| Same position, < 200ms | false | **Open edit modal** (NEW) |
| Same position, > 200ms hold | false | Open edit modal (same as click — no separate long-press handler needed for now) |
| Moved > snap threshold (15 min in y or new date column in x) | true | Commit drag/resize as today |

No risk of false-positive edits because:
- Resize handles (`resize-top`, `resize-bottom`) start in their own `mode`, so even a zero-displacement pointerup with `mode !== "move"` doesn't open the modal.
- The 200ms `dragJustEnded.current` window already prevents the grid-blank-area `onGridClick` handler from firing a stray AddModal, which protects against double-modal scenarios.

### Modal fields & save semantics

| Field | Source | Save target (`patchEvent`) |
|---|---|---|
| title | text input | `{ title }` |
| category | 3 buttons (Work/Event/Family) | `{ category }` |
| date | `<input type="date">` | `{ date }` |
| timeStart | `<input type="time">` | `{ timeStart }` |
| timeEnd | `<input type="time">` | `{ timeEnd }` |
| (notes) | optional textarea, lower priority — ship if trivial | `{ notes }` |

`patchEvent` already uses `createSchedulePatchPayload` from `@osborn-pa/sdk` (`packages/sdk/src/index.js:115`) which validates all these fields. No backend change required.

### Delete path

`DELETE /api/notion-schedule?id=${id}` already exists. The EditEventModal's Delete button calls it after a confirm dialog ("删除日程？此操作无法撤销") to prevent accidental loss.

---

## 4. Test plan

### Unit / structural (vitest)

| File | Asserts |
|---|---|
| `__tests__/goal-card-edit.test.js` | The GCard source contains `<EditableTitle>` element or a click-to-edit handler bound to the title `<p>`; `patchGoal` is called with `{text: …}` on save. |
| `__tests__/goal-menu-portal.test.js` | The GCard source imports `createPortal` from `react-dom` and the menu panel renders via portal (regex match on the source). The trigger button has `aria-haspopup="menu"`. |
| `__tests__/schedule-edit-modal.test.js` | `WeekGridView.jsx` source defines `EditEventModal`, opens it from `onPointerUp` when `!changed`, and `EditEventModal` exposes title / category / date / timeStart / timeEnd inputs + Delete button. |
| `__tests__/workbench-height-align.test.js` (existing) | Still green after refactor. |

These are source-level structural tests (the same pattern as the 2026-05-13 workbench-height fix). They guard against regressions without requiring a DOM environment in vitest.

### Manual verification (after Vercel deploy)

1. **Bug #1**: open 工作台 → Goal Skill → click a card title → textarea opens → type new text → press Enter → Notion goal page reflects the new title within ~3s.
2. **Bug #2**: open 工作台 → Goal Skill → on a top-of-column card, click `…` → menu opens above the next card and above the column scroll edge; scroll the column → menu closes; resize window → menu closes.
3. **Bug #3-a**: open 日程安排 (grid view) → click an event without dragging → modal opens with prefilled fields → change category → Save → event color updates and stays after refresh.
4. **Bug #3-b**: open 日程安排 (strip view, DailyScheduleView) → click an event card body → modal opens → change date and time → Save → event moves; click again → Delete → event disappears after confirm.

### Offline guardrails

Phase B outbox catches every write. Toggle DevTools offline, edit a title / drag an event / use the edit modal — all changes persist locally and replay on reconnect. No new offline logic in this PR.

---

## 5. Out of scope (deferred)

- Bulk edit (multi-select goal cards or events) — not in user's request.
- Undo/redo stack — handled platform-wide later via outbox snapshots.
- Goal description / note editing — separate field, separate PR; Bug #1 only covers `text` (title).
- Recurring event editing — would change `recurrence_rule` semantics; out of scope here.

---

## 6. Rollback

Single PR. Each fix lives in one file change:
- Bug #1 → `apps/web/components/GoalBoard.jsx` only.
- Bug #2 → `apps/web/components/GoalBoard.jsx` only.
- Bug #3 → `apps/web/components/WeekGridView.jsx` + `apps/web/components/DailyScheduleView.jsx`.

`git revert <merge>` cleanly undoes all three. Outbox, repos, and APIs are unchanged.
