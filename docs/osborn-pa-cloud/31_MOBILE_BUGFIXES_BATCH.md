# 31 — Mobile Bugfix Batch (workbench layout / projects first-click / Invalid Date)

**Version:** 0.1.0
**Date:** 2026-05-16
**Status:** Approved (Osborn reported 2026-05-16, four issues — two truly working)
**Touches:** `components/TideCalendar.jsx`, `components/HumanerDiary.jsx`,
`components/MilestoneView.jsx`, `components/GanttView.jsx`,
new `components/ErrorBoundary.jsx`,
`__tests__/mobile-bugfixes-batch.test.js` (NEW)

---

## 0. TL;DR

User field-tested mobile and reported 5 things. 2 work fine, 3 need
fixes:

| # | Reported | Status | Fix |
|---|---|---|---|
| 1 | 工作台 — calendar on top, goals on bottom; user wants goals first on mobile | **Real bug** | CSS `order:` swap inside the existing `@media (max-width: 900px)` query — Goal section gets `order: 1`, Calendar section `order: 2`. DOM stays unchanged so desktop is untouched |
| 2 | 晨间 / 今日钥匙 / 目标 / 日程 — all working | ✅ no-op | — |
| 3 | 项目 — first click occasionally errors, then recovers | **Real bug** | Wrap `<GanttView />` + `<MilestoneView />` in a new `ErrorBoundary` so first-render hydration glitches don't blank the surface. Boundary shows "出错了 · 重试" with a reset button. Also add defensive null guards on `t.owner.split(...)` |
| 4 | 归档 — some tasks show "Invalid Date" and can't be archived | **Real bug** | `HumanerDiary.dateLabel()` and `MilestoneView.daysUntil()` were assuming "YYYY-MM-DD". When the field contains a full ISO datetime ("YYYY-MM-DDTHH:MM:SS.000Z" — happens for Notion entries originally stored with time), `new Date(d + "T00:00:00")` produced **Invalid Date**. Normalize input to date-only before parsing. |
| 5 | 每日摘要 + 知识库 列表 — working | ✅ no-op | — |

---

## 1. Bug-1: Workbench mobile order

### Before

```css
@media (max-width: 900px) {
  .life-os-workspace-stack {
    grid-template-columns: 1fr !important;
    height: auto !important;
  }
}
```

DOM order: Calendar → Goal. Mobile single-column = Calendar (top, ~936
px tall hour grid) → Goal (bottom, requires scroll). Bad UX: user
opens app and sees blank hour cells before they see what they need
to do today.

### After

```css
@media (max-width: 900px) {
  .life-os-workspace-stack {
    grid-template-columns: 1fr !important;
    height: auto !important;
  }
  .life-os-workspace-goal-section    { order: 1; }
  .life-os-workspace-calendar-section { order: 2; }
}
```

DOM unchanged → desktop layout untouched. Only the **visual** order
swaps on mobile. Both sections still rendered (not hidden), still
focus-trappable in the same DOM tab order — only the painted order
changes.

The Calendar section also gets a class name (`life-os-workspace-
calendar-section`) so the rule can target it; previously it had no
class.

## 2. Bug-3: Projects first-click error

### Root cause

`GanttView` does heavy first-render work:
- `prepare()` / `layout()` from `@chenglou/pretext` for SVG text measurement
- `useMemo(monthLabelWidths)` with a dep on `months`, which is recomputed every render → memo cache misses on every render
- Reads `t.owner.split("/")[0]` on line 85 — assumes `owner` is a string. If any task in `projects.json` ever lacks `owner`, this throws.

The "intermittent" nature points at a hydration-window race: the SSR
fallback returns `text.length * 8` while the client measures actual
pixel widths. SVG positions differ. If the user clicks on a milestone
SVG element exactly when React swaps to client-side render, the
`onClick` may fire against a stale DOM node.

### Fix

1. **New `ErrorBoundary` component** wrapping `<GanttView /><MilestoneView />` so any thrown error in the project surface is caught and rendered as a friendly "出错了 · 重试" card with a reset button (calls `setKey(k => k + 1)` to force the boundary's child tree to remount). After reset, the next render usually succeeds — matching the user's observation that "后续操作则恢复正常".

2. **Defensive null guards** on `t.owner.split(...)` — fall back to empty string if `owner` is missing.

## 3. Bug-4: "Invalid Date" — date-string normalisation

### Root cause

`HumanerDiary.dateLabel(d)` does:
```js
return new Date(d + "T00:00:00").toLocaleDateString("zh-CN", {...});
```

This works if `d === "2026-05-16"`. But if `d === "2026-05-16T07:00:00.000Z"`
(happens when Notion's date property is stored with time), the
concatenation produces `"2026-05-16T07:00:00.000ZT00:00:00"` →
`new Date(...)` → `Invalid Date` → `toLocaleDateString(...)` →
the literal string `"Invalid Date"` on screen.

Same bug class hides in:
- `MilestoneView.daysUntil(dateStr)` — `new Date(dateStr + "T00:00:00")` — would yield `NaN` for the day count
- `MilestoneView` filter at line 152 — `(a.date || "").localeCompare(b.date || "")` — works either way, no fix needed

### Fix

Add a shared `toLocalDateString(d)` helper that:
1. Returns `null` for falsy or non-string input
2. Slices the first 10 characters (always safe — "YYYY-MM-DD" is the prefix of any ISO date or datetime)
3. Validates the YYYY-MM-DD shape with a regex; returns `null` if it doesn't match

Then update:
- `HumanerDiary.dateLabel(d)` → uses the helper, returns the raw `d` if helper returns null (graceful degradation; no more "Invalid Date" surface)
- `MilestoneView.daysUntil(dateStr)` → uses the helper, returns `null` if input is unparseable
- `MilestoneView.CountdownBadge` → renders nothing if `daysUntil()` returns null

## 4. Test plan

### New file `__tests__/mobile-bugfixes-batch.test.js`

| Assertion | Why |
|---|---|
| Workbench `@media (max-width: 900px)` rule sets `order: 1` on Goal section and `order: 2` on Calendar section | Guards bug-1 |
| Calendar section now carries `className="life-os-workspace-calendar-section"` | Guards bug-1 wiring |
| `ErrorBoundary` component exists and wraps GanttView + MilestoneView | Guards bug-3 |
| `ErrorBoundary` renders fallback UI with retry button when child throws | Functional |
| `toLocalDateString("2026-05-16")` returns `"2026-05-16"` | Helper |
| `toLocalDateString("2026-05-16T07:00:00.000Z")` returns `"2026-05-16"` | Helper — the actual bug case |
| `toLocalDateString(null)` returns `null` | Helper |
| `toLocalDateString("not a date")` returns `null` | Helper |
| `HumanerDiary` imports + uses the helper for both today/yesterday compare and the long label | Guards bug-4 |
| `MilestoneView.daysUntil` is defensive to non-date input | Guards bug-4 |

### Manual

1. Open `osbornpa.com` on iPhone Safari → workbench shows goals first, calendar below
2. Tap 项目 tab once-twice rapidly → no white-screen; if first tap errors, a "重试" button appears
3. Open 归档 with at least one task whose `archivedAt` is a full ISO datetime → date header shows a real date (or falls back to the raw string), never "Invalid Date"

## 5. Rollback

Each fix is a single-file edit; revert independently if needed. No
schema, env, cron, or API impact.
