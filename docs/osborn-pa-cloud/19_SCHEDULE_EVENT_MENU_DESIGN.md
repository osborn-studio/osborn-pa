# 19 Schedule Event Menu — Layout Swap + Overflow Menu + Schedule→Goal Link

**Version:** 0.1.0
**Date:** 2026-05-13
**Status:** Approved (Osborn requested 2026-05-13)
**Related:** `15_CHANGELOG.md`, `18_EDIT_AFFORDANCES_DESIGN.md` (the previous trio of edit fixes),
`apps/web/components/WeekGridView.jsx`, `apps/web/components/DailyScheduleView.jsx`,
`apps/web/app/api/notion-schedule/route.js`

---

## 0. TL;DR

Schedule event cards in the 日程 surface (both grid view `WeekGridView` and
strip view `DailyScheduleView`) get a major affordance upgrade aligning with
the Goal Skill UX and industry best practice (Google Calendar / Asana /
Linear / GitHub Issues):

1. **Layout swap** — `✓` checkbox moves from **right** to **left**; the right
   gains a **`…` overflow menu** (React Portal, same pattern as the goal
   card menu shipped 2026-05-13).
2. **Menu items** — Mark Complete · Edit · Add Linked Goal · Delete.
3. **核心新功能 · Add Linked Goal** — create a Goal Skill goal seeded from
   the schedule event. The new goal carries a soft-link reference in its
   `note` field so the user can see the connection in Goal Skill; the
   schedule event's `notes` field gets a mirror reference for symmetry.

All writes route through the existing outbox so the offline contract is
unchanged. No new tables, no new env vars.

---

## 1. Why this matters

The current `✓` button on the right-bottom of a schedule card means *"this
event is closed"* — it does NOT mean *"the underlying goal/intention is
done"*. Conflating these two states is the bug. A user who attended a
meeting (event closed) might still have an open follow-up goal (objective
unfinished); a user who completed a goal (e.g. shipped a feature) might
mark the goal done without there being any event to attend.

**Decoupling the two**:
- `✓` continues to mean *event executed* (card dims, no other side effects).
- Goal achievement happens in Goal Skill, never on the schedule card.
- A new **link** between an event and a goal lets the user express the
  connection explicitly, without forcing one to imply the other.

---

## 2. Industry best practice survey

| Product | Status affordance | More actions affordance | Quick-link to other entities |
|---|---|---|---|
| Google Calendar | "Mark done" checkbox in event popup | 3-dot menu inside the popup (Edit · Delete · Duplicate · Move) | Tasks integration via separate Tasks panel |
| Outlook Calendar | Right-click → context menu | Same | "Convert to Task" right-click action |
| Apple Calendar | n/a (calendar items have no done state) | Two-finger click → menu | n/a |
| Asana | `✓` on left of task card | `…` on right (always visible) | "Convert to project" / "Link to goal" |
| Linear | `○ ○● ●` cycle on left | `⋯` on right | "Add to project" inline picker |
| GitHub Issues | Open/Closed badge on left | `…` kebab on right of row | "Link issue" via slash command or sidebar |

**Convergent pattern**:
- Status indicator → left
- Overflow menu → right
- Linked-entity creation → menu item that opens an inline picker, not a
  separate page

Our design follows this convention exactly. The visual idiom is also
symmetric with the Goal Skill card (Bug #2 fix 2026-05-13: ✓ top-left,
`…` bottom-right via portal).

---

## 3. Scope

| In scope | Out of scope (deferred) |
|---|---|
| Layout swap in both grid + strip views | Drag handle UX changes |
| `…` overflow menu via React Portal | Recurring events (no recurrence_rule today) |
| Mark Complete (existing behaviour, new entry point) | Bulk select / multi-event edit |
| Add Linked Goal (NEW) — creates a goal in Goal Skill | Formal `goal_event_links` row in Supabase (Phase E task) |
| Delete event (NEW) — soft-archive in Notion + remove from Supabase canonical | Hard delete from history |
| Edit (re-uses existing modal from 2026-05-13 PR) | None |

---

## 4. UI design

### 4.1 Grid view (WeekGridView)

```
┌─────────────────────────────────┐
│ 14:00–15:00                     │
│ Title text                      │
│                                 │
│  ●                          ⋯   │  ← ✓ left-bottom, … right-bottom
└─────────────────────────────────┘
```

Both buttons appear only when card height > 50px (current threshold).
Below that, the card is too small for either; the user can still drag,
or click the body to open the edit modal (from 2026-05-13 fix).

Button geometry:
- `✓` — 16×16, `position: absolute; bottom: 6px; left: 4px`
- `⋯` — 16×16, `position: absolute; bottom: 6px; right: 4px`

### 4.2 Strip view (DailyScheduleView)

```
┌─────────────────────────────────────────────────────────────┐
│ ●  Title text                            🎤   ⋯             │
│    14:00–15:00  [Work]                                       │
└─────────────────────────────────────────────────────────────┘
```

Layout order from left: color strip → `✓` button → content → mic button → `⋯` button.

The existing mic button (voice reschedule) keeps its place to preserve
muscle memory. The body click-to-edit remains active when the user clicks
the title/time area (Bug #3 fix from 2026-05-13).

### 4.3 Overflow menu

Same React Portal pattern as `CardMenuPortal` from `GoalBoard.jsx`:

```
┌─────────────────────┐
│ ✓ 标记完成 / 取消    │
│ 🎯 添加关联目标       │  ← NEW
│ ─────────────       │
│ ✎ 编辑              │
│ 🗑 删除              │  ← destructive, last, red
└─────────────────────┘
```

- Width 165px, max-height 280px, padding 3px 0
- Items follow `S.mi` style (12px, padding 6 10) for non-destructive,
  red color for delete
- Trigger has `aria-haspopup="menu"` `aria-expanded={open}`
- Panel has `role="menu"`, closes on outside-click and any ancestor scroll
- Position computed from trigger rect; flips upward when overflowing

### 4.4 Add Linked Goal — inline composer

Click "添加关联目标" → small modal overlays the page:

```
┌────────────────────────────────┐
│ 🎯 为日程添加关联目标            │
│                                │
│ 来自：14:00 与投资人晨会         │
│                                │
│ 目标内容：                       │
│ ┌────────────────────────────┐ │
│ │ 与投资人晨会                 │ │  ← prefilled from event.title
│ └────────────────────────────┘ │
│                                │
│ 归类列：                          │
│ [今天] [明天] [本周] [本月] ... │  ← row of column chips
│                                │
│  [取消]    [创建目标]            │
└────────────────────────────────┘
```

- Title input default = event.title; user can edit
- Column chips show all 8 horizons (today / tomorrow / this_week /
  next_week / this_month / next_month / this_year / lifetime); default
  selection based on event.date:
  - same day as today → `today`
  - within next 6 days → `this_week`
  - within next 30 days → `this_month`
  - else → `this_year`
- Save → POST `/api/notion-goals`
  ```json
  {
    "text": "<goal text>",
    "column": "<chosen column>",
    "source": "schedule_link",
    "note": "关联日程: ${event.title} | ${event.date} ${event.timeStart || ''} | ${event.id}"
  }
  ```
- After success: optimistic toast "🎯 已添加关联目标"; the Goal Board
  refreshes on next visit (its repo will pick up the new row via the
  existing fetchNotionGoals → repo cache invalidation).
- Mirror reference on the event: optionally PATCH event with
  `notes: prev + '\n关联目标: ${goal.text} | ${goal.id}'`. We DO this so
  the bidirectional view is consistent even before Phase E lights up
  `goal_event_links`.

### 4.5 Delete event — confirm dialog

Click "删除" → browser-native `confirm("删除「${event.title}」？此操作无法撤销。")`:
- Cancel → no-op
- OK → DELETE `/api/notion-schedule?id=${id}`
  - Server: if `LOCAL_FIRST_CANONICAL=enabled`, delete from
    Supabase `calendar_events` table (and best-effort archive in Notion
    via `notion_page_id`)
  - Otherwise: archive the Notion page directly via existing `repo.remove`
- Client: optimistic local removal from the events array
- No outbox path for delete in v1 — destructive action, user-confirmed,
  failures surface via toast

---

## 5. Backend changes

### 5.1 `DELETE /api/notion-schedule?id=<id>` (new)

Add a `DELETE` export to `apps/web/app/api/notion-schedule/route.js`.

Logic:
```js
export async function DELETE(request) {
  if (!auth(request)) return unauthorized();
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "missing_id" }, { status: 400 });

  if (isCanonicalEnabled()) {
    // Phase C path: delete from Supabase canonical, mirror archive to Notion.
    const notionPageId = await getScheduleNotionPageId(id);
    await deleteScheduleItemCanonical(id);
    if (notionPageId) await mirrorScheduleArchive(notionPageId).catch(() => {});
    return NextResponse.json({ ok: true });
  }
  // Notion-only path: archive directly.
  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return notionUnavailable("Notion Schedule DB 未配置");
  const repo = createNotionScheduleRepository();
  await repo.remove(id);
  return NextResponse.json({ ok: true });
}
```

`deleteScheduleItemCanonical(id)` in `canonical-schedule.js`:
```js
export async function deleteScheduleItem(id) {
  const sb = getSupabaseClient();
  const { error } = await sb.from("calendar_events").delete().eq("id", id);
  if (error) throw new Error(`supabase: ${error.message}`);
  return { ok: true };
}
```

`mirrorScheduleArchive(notionPageId)`:
```js
async function mirrorScheduleArchive(notionPageId) {
  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return;
  await n.client.pages.update({ page_id: notionPageId, archived: true });
}
```

### 5.2 No schema changes

- No new tables
- No new env vars
- `createSchedulePatchPayload` / `createGoalPayload` SDK signatures unchanged

---

## 6. Frontend changes

### 6.1 New shared sub-components

Both schedule views need the same overflow menu. Extract to a shared file
`apps/web/components/schedule/EventActionMenu.jsx` (new dir):
- `EventActionMenu({ open, anchorRef, onClose, onMarkDone, onUnmark, onAddGoal, onEdit, onDelete, eventDone })`
- Uses `createPortal` + position calculation lifted from `CardMenuPortal`
- Items: Mark Complete (toggles based on `eventDone`), Add Linked Goal,
  Edit, Delete

And `apps/web/components/schedule/AddLinkedGoalModal.jsx` (new):
- `AddLinkedGoalModal({ event, columns, defaultColumn, onSave, onClose })`
- Renders the inline composer described in §4.4

### 6.2 `WeekGridView.jsx` changes

- Add `menuOpenId` state, `addGoalEvent` state
- Pass `triggerRef` per card (use a Map keyed by event id, or React `key`)
- Move existing `✓` button from right-bottom to left-bottom
- Add new `…` button at right-bottom that toggles `menuOpenId === ev.id`
- Render `EventActionMenu` adjacent to the events grid (just once, outside
  the per-event loop, anchored to the open trigger)
- Wire `onMarkDone/Unmark` → existing `toggleDone(ev)`
- Wire `onAddGoal` → `setAddGoalEvent(ev)` opens the modal
- Wire `onEdit` → `setEditModal(ev)` (existing from 2026-05-13)
- Wire `onDelete` → confirm + DELETE call + optimistic local removal

### 6.3 `DailyScheduleView.jsx` changes

- `EventBlock` gains `onMenu` and `onMarkDone` props (replacing the
  current `onToggleDone` button location)
- Move `✓` button to left of content (between color strip and content)
- Add `…` button at right of content (where ✓ was)
- Parent `DailyScheduleView` manages `menuOpenId`, `addGoalEvent` state
- Re-use `EventActionMenu` and `AddLinkedGoalModal` from the shared dir

### 6.4 `TideCalendar.jsx` plumbing

- New `addLinkedGoalForEvent(event, { text, column })` callback:
  - POST `/api/notion-goals` with source `schedule_link` and the note
  - PATCH the event's notes to include backref (best-effort, errors ignored)
  - Trigger `fetchNotionGoals(true)` to update Goal Board cache
  - Toast "🎯 已添加关联目标"

Pass via `renderSchedule()` → `<WeekGridView onAddLinkedGoal={...} />`
and `<DailyScheduleView onAddLinkedGoal={...} />`.

---

## 7. Test plan

### 7.1 Structural (vitest)

New file `apps/web/__tests__/schedule-event-menu.test.js` — source-level
regression guards (same pattern as our 2026-05-13 fixes):

| Assertion | Asserts |
|---|---|
| WeekGridView source has `✓` at bottom-left + `…` at bottom-right | layout swap |
| WeekGridView imports `EventActionMenu` and `AddLinkedGoalModal` | shared components in use |
| EventActionMenu uses `createPortal` from `react-dom` | portal pattern |
| `EventActionMenu` has Mark Complete / Add Goal / Edit / Delete items | menu coverage |
| `AddLinkedGoalModal` has title input + column chips + Save / Cancel | UI shape |
| TideCalendar defines `addLinkedGoalForEvent` and passes via `renderSchedule` | plumbing |
| `/api/notion-schedule` has `DELETE` export | backend coverage |
| `canonical-schedule.js` has `deleteScheduleItem` export | canonical path |

### 7.2 Manual verification (after Vercel deploy)

1. Open 日程安排 grid view → tall event card → `✓` at bottom-left
   dims the card; `…` at bottom-right opens menu
2. Menu → "添加关联目标" → modal opens prefilled with event title →
   pick column → Save → toast appears; switch to 工作台 → goal card
   shows up in the chosen column
3. Menu → "删除" → confirm dialog → OK → event disappears; refresh →
   stays gone (Notion archived)
4. Menu → "编辑" → same modal as the existing edit flow
5. Strip view (DailyScheduleView) same four actions

### 7.3 Offline path

- Mark complete / edit / add goal all go through outbox (unchanged)
- Delete is online-only in v1 (will simply fail with a toast if offline)
- Future PR can add outbox `op: "delete"`

---

## 8. Risk & rollback

| Risk | Mitigation |
|---|---|
| Outbox doesn't support delete in v1 | UI shows error toast on failure; user retries when online |
| `goal_event_links` formal row not created | Soft link in `note` fields is enough for UI; formal link is a future Phase E task |
| Layout swap regresses pixel-perfect alignment in DailyScheduleView | Visual width unchanged; only icon positions moved |
| Confirm dialog uses browser-native `confirm()` (not Tailwind-styled) | Acceptable for v1; user research will tell us if a custom dialog is needed |

**Rollback**: `git revert <merge>` cleanly undoes all changes — no schema
migration, no new env vars, single PR.

---

## 9. Out of scope (explicit non-goals)

- Bidirectional `goal_event_links` row creation — Phase E task
- Recurring event deletion semantics
- Goal-from-event AI suggestion (e.g. "looks like this event maps to your
  Q2 goal X") — future
- Bulk operations
