# 22 Settings Dropdown Menu

**Version:** 0.1.0
**Date:** 2026-05-14
**Status:** Approved (Osborn requested 2026-05-14)
**Related:** `15_CHANGELOG.md`, `apps/web/components/TideCalendar.jsx` (gear button + SettingsPanel),
prior portal patterns in `GoalBoard.jsx` (CardMenuPortal, Bug #2 fix 2026-05-13) and
`components/schedule/EventActionMenu.jsx` (PR #6, 2026-05-13).

---

## 0. TL;DR

Clicking the ⚙️ gear button in the top-right header currently expands an
**accordion-style panel** that pushes the rest of the page down by up to
45vh. Convert it to a **dropdown floating menu** anchored to the button —
same content, just rendered via React Portal so it floats over the page
instead of inflating the layout.

No content changes. No behavior changes. Just rendering.

---

## 1. Why

The accordion is disruptive:
- Opening it shifts the user's read position by ~300-400px
- On smaller laptops it covers a meaningful portion of the calendar
- Closing it shifts everything back, creating visual whiplash
- It doesn't follow industry convention — every modern app (GCal,
  Linear, Asana, GitHub) uses a click-anchored dropdown for header
  settings buttons

We already shipped two production-tested portal-dropdown components
this week — `CardMenuPortal` in GoalBoard and `EventActionMenu` in the
schedule surface. Reusing that exact pattern keeps the code base
consistent and the user's mental model unified ("gear button works like
my goal card menu and event menu").

---

## 2. Industry pattern

| Product | Gear / settings UX |
|---|---|
| Google Calendar | dropdown anchored to gear; right-aligned; click outside closes |
| Linear | dropdown ditto |
| Asana | dropdown ditto |
| GitHub (Notifications, account dropdowns) | dropdown ditto |
| Slack (gear in channel) | dropdown ditto |

Convergent answer: **click-anchored, right-aligned, floats over content,
closes on outside-click + Escape**.

---

## 3. Design

### 3.1 Component contract

Rename `SettingsPanel` → `SettingsDropdown`. Same prop signature:
`{ tz, inboxToken, onTzChange, onClose, anchorRef }`. New prop
`anchorRef` is a React ref to the gear button DOM element.

### 3.2 Anchoring math

Identical to `CardMenuPortal`:
- Compute `r = anchorRef.current.getBoundingClientRect()`
- `MENU_W = 360` (settings has substantial content, wider than card menus)
- `MENU_MAX_H = Math.min(window.innerHeight * 0.7, 540)` — caps at 70vh or 540px
- `fitsBelow = r.bottom + MENU_MAX_H + BUFFER < window.innerHeight`
- `top = fitsBelow ? r.bottom + 6 : Math.max(8, r.top - MENU_MAX_H - 6)`
- `right = Math.max(8, window.innerWidth - r.right)` (right-align to the button)

### 3.3 Close triggers

| Trigger | Behavior |
|---|---|
| Click outside the dropdown (capture phase document listener) | close |
| Press Escape | close |
| Window resize | close (re-positioning mid-interaction is jarring) |
| Window/ancestor scroll | close (same reasoning) |
| Click gear button again | toggle off |

The dropdown panel itself carries `data-settings-dropdown` so the
outside-click listener can distinguish "click inside menu" from "click
elsewhere".

### 3.4 Z-index + portal

`createPortal(panel, document.body)` with `position: fixed; z-index: 9999` —
same level as the existing card / event menus. The panel renders
**above the header**, **above any modal backdrop**, and is unaffected by
parent overflow-clip.

### 3.5 Internal layout

Same as today's panel — no content changes:
- 🌐 Timezone row (label + dropdown)
- 📅 日历订阅 block with 4 feed rows (chip + label + URL + copy)
- "保存" button at bottom

Visual touch-ups for the dropdown form factor:
- Drop the `borderBottom` (no longer joining a stacked layout)
- Add subtle dropdown shadow: `box-shadow: 0 8px 24px rgba(0,0,0,0.45)`
- Round all corners (no longer flush against header)
- Internal scroll if content > `MENU_MAX_H`

### 3.6 Accessibility

- Gear button gains `aria-haspopup="menu"` and `aria-expanded={open}`
- Dropdown panel carries `role="menu"`
- Escape key closes (focus restoration optional — gear button stays
  focusable via normal tab order)
- The four copy buttons inside remain real `<button>` elements with
  accessible names

---

## 4. Implementation outline

### 4.1 Refactor `SettingsPanel` in-place

The function body of the existing `SettingsPanel` is mostly preserved.
What changes:
1. Wrap the existing root `<div style={S.panel}>` inside
   `createPortal(...)`.
2. Add `useLayoutEffect` to compute `coords` from `anchorRef`.
3. Add `useEffect` for outside-click + scroll + resize listeners + Escape.
4. Replace `S.panel` accordion style with a dropdown style object
   (white-background card, rounded, shadow, fixed-positioned).
5. Rename: `SettingsPanel` → `SettingsDropdown`.

### 4.2 Update call site

```jsx
const gearRef = useRef(null);

<button
  ref={gearRef}
  style={S.hBtn}
  onClick={() => setShowSettings(!showSettings)}
  aria-haspopup="menu"
  aria-expanded={showSettings}
><I.Gear /></button>

{showSettings && (
  <SettingsDropdown
    anchorRef={gearRef}
    tz={tz}
    inboxToken={inboxToken}
    onTzChange={handleTzChange}
    onClose={() => setShowSettings(false)}
  />
)}
```

No other render-tree changes. The portal handles the rest.

### 4.3 Style object

```js
const settingsDropdownStyle = (coords) => ({
  position: "fixed",
  top: coords.top,
  right: coords.right,
  width: coords.width,
  maxHeight: coords.maxH,
  overflowY: "auto",
  background: "var(--bg-2)",
  border: "1px solid var(--border-glow)",
  borderRadius: "var(--radius-lg)",
  padding: "12px 14px",
  zIndex: 9999,
  boxShadow: "0 8px 24px rgba(0,0,0,.5), 0 0 1px rgba(78,205,196,.15)",
});
```

---

## 5. Tests

### 5.1 Structural source-level

Add a new test `__tests__/settings-dropdown.test.js`:

| Group | Assertions |
|---|---|
| SettingsDropdown contract | Component renamed; accepts `anchorRef`; imports `createPortal`, `useLayoutEffect` |
| Portal anchoring | Uses `getBoundingClientRect()`; computes coords with viewport-overflow flip; right-aligned |
| Close triggers | document click listener, Escape handler, window resize + scroll (capture phase), call `onClose` |
| ARIA on the gear button | `aria-haspopup="menu"`, `aria-expanded={…}` |
| Backward compat | Same 4 calendar feeds still inside; copy buttons still work |
| Hook order safety (React #310 regression guard) | No new useState/useCallback added after early returns |

### 5.2 Manual

1. Click ⚙️ → menu drops below the button, right-aligned with it, floating over the page
2. Click outside → closes
3. Press Escape → closes
4. Scroll window → closes
5. Resize window → closes
6. Reopen, hover into menu → menu stays open (hoverable interactive surface)
7. Try opening on a viewport so short that menu overflows bottom → flips upward
8. Inside menu, change TZ → save → still works
9. Inside menu, copy a calendar URL → still works, "已复制" feedback for 2s

---

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Window resize while the menu is open causes content reflow | Closed on resize (§3.3). User reopens cleanly. |
| Menu height > viewport on tiny phones | `overflowY: auto` inside; capped at `min(70vh, 540px)` |
| Anchor button moves (e.g. category-tab toggle shifts layout) | Closed on scroll (capture phase catches column-body scroll) |
| New hook calls trigger React #310 | The existing `hooks-before-early-return.test.js` guard auto-detects |
| Existing accordion styles `S.panel` still used by SearchPanel + SummaryPanel | Leave `S.panel` untouched — only Settings switches to dropdown |

---

## 7. Out of scope

- Converting SearchPanel and SummaryPanel to dropdowns (different UX
  surfaces; require explicit user request)
- Animated open/close transitions (CSS transition out of scope; we can
  add `opacity`/`scale` later if desired)
- Keyboard navigation (arrow keys to move focus between menu items)
- Persisted dropdown position across sessions
