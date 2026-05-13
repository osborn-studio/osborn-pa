# 20 Schedule Full-Day Grid — 0:00-24:00 Single Page

**Version:** 0.1.0
**Date:** 2026-05-13
**Status:** Approved (Osborn requested 2026-05-13)
**Related:** `16_LOCAL_FIRST_ARCHITECTURE.md`, `apps/web/components/WeekGridView.jsx`,
`apps/web/components/TideCalendar.jsx`

---

## 0. TL;DR

User wants the **full 0:00–24:00 day on one screen** in the 日程 tab,
and ideally also in 工作台. The previous grid spanned `06:00–24:00` at
a fixed `SLOT_H = 52px` (18 × 52 = 936px) and forced internal scroll on
typical laptops.

Two coordinated changes:

1. **`HOUR_START = 0`**, `TOTAL_HOURS = 24` — the grid now covers the
   full day.
2. **`SLOT_H` becomes responsive state (`slotH`)** — measured from the
   actual grid container at layout time so `24 × slotH ≈ container
   height`. Clamped to `[MIN_SLOT_H = 18px, MAX_SLOT_H = 80px]` so very
   small screens still scroll and very large screens don't stretch each
   row to absurd heights.

A small wrapper in `renderSchedule()` adds `height: calc(100vh - 106px)`
so the standalone Schedule tab (which lives under a content-height
`<main>`) gets the same finite parent the Workbench grid row already
provided. With both surfaces feeding the same height budget to
WeekGridView, 24h fits on one page in both.

---

## 1. Why the change

| Constraint | Old (6:00–24:00 @ 52px) | New (0:00–24:00 @ ~slotH) |
|---|---|---|
| Calendar lifespan | 18 hours visible, midnight-to-6am invisible | 24 hours visible |
| Total grid height | Fixed 936px | `24 × slotH`, fits container |
| 1080-height laptop fit | overflow (936 > avail ~750) | fits exactly |
| 1440-height laptop fit | overflow + lots of empty bottom | fits exactly |
| 1080-portrait iPad fit | overflow | fits exactly (slotH ≈ 27px) |
| 480-height tiny mobile | overflow | hits MIN_SLOT_H floor, then scrolls |
| Daily summary at a glance | partial (missed late-night) | complete |

The old "skip 0-6am" design assumed nobody schedules at those hours.
But schedule-skipping that part of the timeline also hides the visual
"I have nothing in the early morning" signal, which is itself useful
information.

---

## 2. Implementation

### 2.1 Module-level constants (`WeekGridView.jsx`)

```js
const HOUR_START  = 0;     // was 6
const HOUR_END    = 24;
const TOTAL_HOURS = 24;    // was 18

const NATURAL_SLOT_H = 52;  // unchanged "natural" pixel target
const MIN_SLOT_H     = 18;  // smallest legible row
const MAX_SLOT_H     = 80;  // cap so big monitors don't stretch
```

`SLOT_H` (the constant) is removed. Helpers `timeToY` and `yToTime`
become pure 2-arg functions that take the current slotH:

```js
function timeToY(t, slotH) { ... }
function yToTime(y, slotH, snap = 30, allowEnd = false) { ... }
```

### 2.2 Component state (`WeekGridView.jsx`)

```js
const [slotH, setSlotH] = useState(NATURAL_SLOT_H);
const slotHRef = useRef(NATURAL_SLOT_H);
useEffect(() => { slotHRef.current = slotH; }, [slotH]);

useLayoutEffect(() => {
  const measure = () => {
    const gridEl = gridRef.current;
    if (!gridEl) return;
    const available = gridEl.clientHeight - HEADER_H;
    if (available <= 0) return;
    const fitted = available / TOTAL_HOURS;
    const next = Math.max(MIN_SLOT_H, Math.min(MAX_SLOT_H, fitted));
    setSlotH(prev => Math.abs(prev - next) > 0.5 ? next : prev);
  };
  measure();
  let ro;
  if (typeof ResizeObserver !== 'undefined' && gridRef.current) {
    ro = new ResizeObserver(measure);
    ro.observe(gridRef.current);
  }
  window.addEventListener('resize', measure);
  return () => {
    if (ro) ro.disconnect();
    window.removeEventListener('resize', measure);
  };
}, []);
```

The `slotHRef` mirror exists so any future rAF / DOM-event handler that
needs the latest slotH without re-binding can read `slotHRef.current`.
(Current drag math closes over `slotH` from state via useCallback deps;
the ref is reserved for things that genuinely can't re-bind.)

### 2.3 Helper-call updates

Every in-component reference rewrites:
- `timeToY(t)` → `timeToY(t, slotH)`
- `yToTime(y, snap)` → `yToTime(y, slotH, snap)`
- `yToTime(y, snap, allowEnd)` → `yToTime(y, slotH, snap, allowEnd)`
- `* SLOT_H` → `* slotH` (event card heights, hour-row heights, grid-line tops, etc.)
- `gridH = TOTAL_HOURS * SLOT_H` → `gridH = TOTAL_HOURS * slotH`

Callbacks (`onPointerDown`, `applyDragMove`, `onGridClick`, `onGoalDrop`)
add `slotH` to their useCallback deps so they re-bind when slotH changes.
Since slotH only changes on resize (not during a drag), this is harmless
for steady-state perf.

### 2.4 Schedule tab height (`TideCalendar.jsx`)

`renderSchedule()` now wraps in:

```jsx
<div className="life-os-schedule-surface" style={{
  height: "calc(100vh - 106px)",   // same as the workbench grid row
  display: "flex", flexDirection: "column", overflow: "hidden",
}}>
  <div style={{ flexShrink: 0, /* toolbar row */ }}>...</div>
  <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
    {/* WeekGridView or WeekScheduleView */}
  </div>
</div>
```

The toolbar row is `flexShrink: 0` so it can't steal vertical space from
the grid. The inner wrapper uses `flex: 1; min-height: 0` so the grid
can shrink-to-fit inside the surface.

When rendered inside the Workbench split, this wrapper sits inside the
Calendar Skill `<section>` whose height is already `calc(100vh - 106px)`
(from the workbench-height-align fix). The nested `height` calc matches
the parent, so the wrapper fills exactly — no double-constraint conflict.

---

## 3. SLOT_H derivation cheat sheet

Assuming `chrome = 106px` (page header) + `toolbar = 32px` + `HEADER_H = 44px`
≈ 182px reserved before the hour grid:

| Viewport height | Available for grid | slotH (24-hour fit) | Behaviour |
|---|---|---|---|
| 1440 (5K iMac) | 1258 px | 52 px (MAX is 80, fitted = 52) | Natural, single page |
| 1200 (16" MBP) | 1018 px | 42 px | Single page |
| 1080 (1080p) | 898 px | 37 px | Single page |
| 900 (13" MBP) | 718 px | 30 px | Single page |
| 810 (iPad portrait) | 628 px | 26 px | Single page |
| 640 (small laptop) | 458 px | 19 px | Just above MIN, single page |
| 480 (small phone) | 298 px | 18 px (clamped) → 432 px total | Falls back to scroll |

So roughly 600px viewport height is the threshold below which 24h still
needs internal scroll. Above that, single-page fit is automatic.

---

## 4. Backward compatibility

- Saved events store `timeStart` / `timeEnd` as `"HH:MM"` strings —
  unchanged.
- Drag math (`onPointerDown`, `applyDragMove`, `onPointerUp`) still
  operates in the same coordinate system; only the px-per-hour factor
  changed, and it's now read from state.
- Workbench layout (`renderWorkspace`) unchanged.
- Mobile media query (≤900px) unchanged — already collapses workbench
  to single column with `height: auto`.
- Outbox / repos / APIs untouched.

---

## 5. Test strategy

New `apps/web/__tests__/schedule-full-day-grid.test.js` — 20 source-level
structural assertions:

| Group | Asserts |
|---|---|
| Full-day constants | HOUR_START=0, HOUR_END=24, TOTAL_HOURS=24 |
| Responsive slotH | NATURAL/MIN/MAX constants exist; no stray SLOT_H identifier; useLayoutEffect + ResizeObserver + window.resize; clamped to [MIN_SLOT_H, MAX_SLOT_H]; 0.5-px hysteresis |
| Helper signature | `timeToY(t, slotH)`, `yToTime(y, slotH, snap?, allowEnd?)` |
| Drag deps | onPointerDown / applyDragMove / onGridClick / onGoalDrop all include slotH |
| Schedule surface | `.life-os-schedule-surface` class with calc(100vh - 106px), toolbar flexShrink:0, inner wrapper flex:1+minHeight:0 |

Full suite: **340/340 green** (20 new + 320 existing).

---

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Drag math drifts mid-drag if user resizes window | slotH update is excluded by 0.5px hysteresis; user-visible drift is one frame's worth at most |
| Sub-pixel slotH (e.g. 30.7px) causes blurry hour lines on retina | Browsers anti-alias correctly; visual diff negligible at modern DPR |
| 18px slotH on small phones makes hours unreadable | Falls back to scroll naturally (clamped at MIN_SLOT_H, total height exceeds container) |
| Schedule tab on a 480px-height phone clips fixed-height workbench-style | Schedule tab uses `overflow: hidden` on the surface; inner grid uses `overflow: auto`, so the user can scroll internally |
| Test brittleness — useCallback dep arrays are exact-match | Tests use forgiving regexes (`}\s*,\s*\[measureCols,\s*slotH\]`) |

---

## 7. Out of scope (deferred)

- Per-user "preferred slotH" setting (some users like dense, others
  spacious) — could be a future preference toggle
- Show/hide nighttime hours toggle — explicitly rejected this session;
  user wants the full day visible
- Variable slot density (small for 0–6am, large for 9–17) — too complex
  for the value
- Print view / export — out of scope
