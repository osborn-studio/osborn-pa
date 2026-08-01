# 27 Header Navigation — Consistent Home Icon + Always-Visible Quick-Nav

**Version:** 0.1.0
**Date:** 2026-05-16
**Status:** Approved (Osborn requested 2026-05-16)
**Related:** `15_CHANGELOG.md`, `apps/web/components/TideCalendar.jsx`,
`apps/web/components/lib.js`, `/summary`, `/portal`, `/knowledge`.

---

## 0. TL;DR

The top-right header in TideCalendar (which mounts on `/`, `/morning`,
`/goal`, `/calendar`) currently gates `Sun / Board / Cal` behind
`isShellSurface` — so once the user is on a sub-route like `/morning`,
Goal Skill and Calendar Skill quick-links **disappear** and only an
`I.Wave` "back-home" arrow remains. Meanwhile, `/knowledge` has a
top-LEFT home icon (small house), `/portal` has a `←` arrow, `/summary`
has an `I.Wave` icon — five entries, four different idioms.

This PR:
1. Adds a shared **`I.Home` icon** to `lib.js` (house icon, same SVG
   that knowledge defined locally).
2. **TideCalendar**: pins the house icon top-LEFT on every surface,
   drops the `isShellSurface` conditional so `Sun / Board / Cal` show
   on every page, removes the now-redundant `I.Wave` back-home.
3. **`/summary` and `/portal`**: replace their ad-hoc back arrows with
   the shared `I.Home` for a single visual idiom.

Net effect: **every page has the same house icon top-left → /**, and
**Goal Skill / Calendar / Morning quick-links are accessible from any
sub-route**.

---

## 1. Why

Osborn's words (2026-05-16):

> *"原本第一个显示的是代表'晨间日程'的小太阳图标，点击后应直接跳转至
> 工作台按钮，但实际效果中'Goal Skill'和'Calendar'按钮均无法找到。"*
>
> *"进入知识库时，左上角设有类似小房子的主页图标提示用户返回首页，
> 而当前其他入口则缺失该功能。"*

Two concerns:
1. **Quick-nav vanishes on sub-routes.** When on `/morning`, the
   header drops Sun / Board / Cal because of the `isShellSurface`
   gate. User can't jump directly to Goal Skill or Calendar without
   navigating back to `/` first.
2. **Back-to-home affordance is inconsistent.** Knowledge has a
   house icon top-LEFT. Portal has a `←` top-LEFT. Summary has
   `I.Wave` top-LEFT. TideCalendar non-shell has `I.Wave` top-RIGHT.
   No two pages look the same.

---

## 2. Industry pattern

Modern apps converge on:
- **Persistent home icon** top-left (or wordmark that doubles as link to `/`)
- **Persistent navigation set** top-right (or sidebar), visible on every page in the app
- Current-page highlight via subtle visual cue (filled vs outlined)

GCal, Linear, Asana, GitHub all follow this. Our app currently violates
both rules.

---

## 3. Design

### 3.1 Shared `I.Home` icon

New entry in `apps/web/components/lib.js`'s `I` object:

```js
Home: () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
       stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
    <polyline points="9 22 9 12 15 12 15 22"/>
  </svg>
),
```

Identical to the one Knowledge already uses locally. Knowledge keeps
its local copy (no regression risk); future surfaces import from `lib`.

### 3.2 TideCalendar header — before / after

**Before** (top-right segment, `apps/web/components/TideCalendar.jsx`):
```jsx
{isShellSurface ? (
  <>
    <a href="/morning"  title="晨间曜市"><I.Sun /></a>
    <a href="/goal"     title="Goal Skill"><I.Board /></a>
    <a href="/calendar" title="Calendar Skill"><I.Cal /></a>
  </>
) : (
  <a href="/" title="OSBORN PA Shell"><I.Wave /></a>
)}
<button …gantt><I.Gantt /></button>
<button …diary><I.Archive /></button>
<a href="/summary"><I.Summary /></a>
<a href="/knowledge"><I.Book /></a>
<button …search><I.Search /></button>
<button …gear><I.Gear /></button>
```

**After**:
- **Top-LEFT (new)**: `<a href="/"><I.Home /></a>` inserted BEFORE the avatar.
- **Top-RIGHT**: `Sun / Board / Cal` always visible (drop the `isShellSurface` gate).
- The `I.Wave` non-shell fallback is **removed** — the top-left house icon serves the same purpose.

```jsx
{/* Top-LEFT: house icon, avatar, wordmark */}
<a href="/" aria-label="主页" title="主页"><I.Home /></a>
<a href="/portal" title="OSBORN Portal"><img /* avatar */ /></a>
<div>
  <h1>OSBORN PA</h1>
  <p>{date} · {surfaceLabel}</p>
</div>

{/* Top-RIGHT: always-visible quick-nav */}
<a href="/morning"  title="晨间曜市"><I.Sun /></a>
<a href="/goal"     title="Goal Skill"><I.Board /></a>
<a href="/calendar" title="Calendar Skill"><I.Cal /></a>
<button …gantt><I.Gantt /></button>          {/* shell-internal — kept */}
<button …diary><I.Archive /></button>         {/* shell-internal — kept */}
<a href="/summary"><I.Summary /></a>
<a href="/knowledge"><I.Book /></a>
<button …search><I.Search /></button>
<button …gear><I.Gear /></button>
```

**Behaviour on each surface after the change:**

| Surface | Top-LEFT | Top-RIGHT quick-nav |
|---|---|---|
| `/` (shell) | 🏠 [avatar] | ☀️ 📋 📅 📊 📚 (+ Gantt/Diary/Search/Gear) |
| `/morning` | 🏠 [avatar] | ☀️ 📋 📅 📊 📚 … |
| `/goal` | 🏠 [avatar] | ☀️ 📋 📅 📊 📚 … |
| `/calendar` | 🏠 [avatar] | ☀️ 📋 📅 📊 📚 … |

User can hop between Morning / Goal / Calendar from anywhere; can
always click 🏠 to land on `/`; avatar continues to mean "Portal".

### 3.3 `/summary` and `/portal`

Replace their ad-hoc back icons:

- `/summary`: `<I.Wave />` → `<I.Home />` (top-LEFT, same position)
- `/portal`:  `←`         → `<I.Home />` (top-LEFT, same position; uses shared `I.Home` via inline SVG to keep portal dependency-free)

`/knowledge` keeps its existing local `I.Home` — same visual, no change.

### 3.4 Gantt + Diary

User did not request changes to these. They're shell-internal tabs
that only work when `view === "gantt"` / `view === "diary"` toggles on
TideCalendar's main render. **Kept in top-right for now**; converting
them to standalone routes (`/projects`, `/diary`) is **out of scope**
for this PR.

### 3.5 Current-page indicator (deferred)

A visual cue for "you are here" (e.g., filled icon variant or border)
would be nice but is **deferred**. The fix this PR ships is the
availability gap, not the visual feedback gap.

---

## 4. Implementation outline

### 4.1 `lib.js`

Add `Home: () => <svg>…</svg>` inside the `I` object. One line; alphabetical placement adjacent to `Grip` / `Plus`.

### 4.2 `TideCalendar.jsx`

- Insert `<a href="/" aria-label="主页" title="主页"><I.Home /></a>` as the very first child of the top-left `<div>` (before the avatar).
- Replace the `isShellSurface ? <Sun/Board/Cal> : <Wave>` ternary with the three `<a>` tags unconditionally.

### 4.3 `app/summary/page.js`

- Replace `<I.Wave />` inside the back-link with `<I.Home />`.
- `title` stays "返回主页".

### 4.4 `app/portal/page.js`

- Replace the inline `←` text node with an inline `<svg>` of the house path (portal doesn't import from `lib.js` and we keep it that way to preserve its current zero-imports-from-components-lib stance).

---

## 5. Test plan

New `apps/web/__tests__/header-nav-cleanup.test.js`:

| Group | Assertions |
|---|---|
| `I.Home` shared icon | `lib.js` source exposes `I.Home` as JSX function with house SVG path |
| TideCalendar home link | Top-left has `<a href="/"` with `<I.Home />` and `aria-label="主页"` |
| Always-visible quick-nav | No `isShellSurface ?` conditional wrapping `<a href="/morning">` / `<a href="/goal">` / `<a href="/calendar">` |
| Wave fallback removed | The `<a href="/" title="OSBORN PA Shell"><I.Wave /></a>` line is gone |
| /summary uses I.Home | Source uses `<I.Home />`, not `<I.Wave />`, in the top-left back link |
| /portal uses house SVG | Inline `←` arrow gone; an SVG `<path d="M3 9l9-7..."/>` appears (house path signature) |
| Backward compat | Knowledge's own `I.Home` local definition still exists (no regression on that page) |

### 5.2 Manual verification (after deploy)

1. Open `osbornpa.com/` → top-left shows 🏠 then avatar then wordmark; top-right shows ☀️ 📋 📅 + others
2. Click ☀️ → goes to `/morning`; top-left still shows 🏠 + avatar; top-right STILL shows ☀️ 📋 📅 (so Goal Skill and Calendar are reachable from here)
3. Click 📋 → goes to `/goal`; same persistent set; click 🏠 → returns to `/`
4. Open `/knowledge` → top-left small house (unchanged, kept its local icon)
5. Open `/portal` → top-left is now a house icon, not `←`
6. Open `/summary` → top-left is a house icon, not the wave

---

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| User muscle memory expects `←` on Portal | House icon's `title="主页"` makes the intent obvious; tooltip on hover |
| Top-right grows to 9 icons → still cluttered | Future PR can extract Gantt + Diary to standalone routes; this PR fixes the most acute gap (availability of Sun/Board/Cal) |
| Adding house in top-left pushes wordmark right | Minor visual shift; matches the Knowledge layout users already know |
| Click 📋 while on `/goal` → "do nothing" link | Acceptable; same as clicking Logo while on Home; future PR can add `aria-current="page"` highlight |

---

## 7. Rollback

`git revert <merge>` — pure JSX rearrangement, no schema, no data, no
env. House icon entry in `lib.js` is harmless if reverted (no users
of `I.Home` outside this PR's scope).

---

## 8. Out of scope (explicit non-goals)

- Converting Gantt + Diary to standalone routes (`/projects`, `/diary`)
- Current-page visual highlight (`aria-current="page"` + styling)
- Mobile-specific nav redesign (hamburger menu, bottom-tab)
- Reordering icons by frequency-of-use
- Removing the Search button on non-shell surfaces where it doesn't apply
