# 30 — "全部载入" Button UX Fixes

**Version:** 0.1.0
**Date:** 2026-05-16
**Status:** Approved (Osborn reported 2026-05-16, four issues)
**Supersedes the UX section of:** `28_KNOWLEDGE_LOAD_ALL_DESIGN.md`
**Touches:** `apps/web/app/knowledge/page.js`, `apps/web/__tests__/knowledge-load-all.test.js`

---

## 0. TL;DR

PR #16 shipped the **"全部载入"** button. Field-testing surfaced four
concrete UX problems. None block correctness — IDB upserts are still
idempotent and accurate — but together they make the button feel
broken. This PR fixes each one with the smallest reasonable change:

| # | Reported by user | Root cause | Fix |
|---|---|---|---|
| 1 | "首次载入时会自动执行" — feels auto-fired on first page open | Page-mount `fetchArticles()` shows "加载中…" right next to the button, easy to mistake for load-all progress | Button now displays a stable **idle** state on mount, never shows progress until clicked; mount fetch is a separate visual lane (no change there) |
| 2 | "左侧目录区会出现闪动现象" — list flickers after click | `onComplete={fetchArticles}` fires after success → `setLoading(true)` → list shows "加载中…" for 200-500ms | Drop the post-success refetch entirely. The list metadata is already painted; the action only adds content bodies to IDB, so the visible list doesn't need to refresh |
| 3 | "按钮仍保持可点击状态，未显示任何完成状态的视觉反馈" — no visible completion state | 3-second flash with low-contrast teal text on transparent background was easy to miss | Done state now uses a **solid teal background + white text + checkmark**, holds for **6 seconds**, button is **disabled** during done so the user has time to register |
| 4 | "手机 App 端，我并未看到该按钮" — invisible on mobile | "全部载入" + icon + count + title + home icon overflow at narrow widths | On `isMobile` (≤700 px) the button collapses to **icon-only** with a 36×36 tap target; `title` and `aria-label` keep the screen-reader experience intact |

---

## 1. New visual states (desktop + mobile)

| Phase | Desktop label | Mobile (icon-only) | Background | Text colour | Cursor | Disabled? |
|---|---|---|---|---|---|---|
| idle | `📥 全部载入` | `📥` | `rgba(255,255,255,0.04)` | `rgba(232,230,225,0.7)` | pointer | no |
| enumerate | `枚举 N / total` | `📥 (spin)` | `rgba(93,175,184,0.10)` | dim teal | wait | yes |
| content | `载入 N / missing` | `📥 (spin)` | `rgba(93,175,184,0.10)` | dim teal | wait | yes |
| done | `✓ 已载入 N 篇` | `✓` | **solid `#5dafb8`** | **white** | default | **yes (6 s)** |
| done-noop | `✓ 本地已最新` | `✓` | **solid `#5dafb8`** | **white** | default | **yes (6 s)** |
| error | `载入失败 (重试)` | `⚠` | `rgba(232,93,93,0.10)` | red `#e85d5d` | pointer | no |

`title` (hover tooltip) carries the long explanation in all states so
the mobile icon-only variant remains discoverable.

## 2. Why drop the post-success refetch?

`loadAllArticles()` writes to IDB via `repo.replaceArticles(...)` and
`repo.setArticleContent(...)`. Neither of those changes anything the
list view currently displays:

- The visible list is paginated from `/api/knowledge-list`, which is
  re-fetched on every filter change, page change, and mount.
- Article bodies are only displayed when the user clicks a row — and
  `ReadingPanel` already prefers the IDB cached body when one exists.

So `onComplete={fetchArticles}` was a no-op for the **visible** list
while paying the price of a network round-trip and a `setLoading(true)`
flash. Removing it eliminates the flicker without losing freshness.

## 3. Accessibility

- `aria-label="全部载入"` preserved on both desktop and mobile variants
- `aria-live="polite"` added so the progress label changes are
  announced
- Tap target on mobile = 36×36 (Apple HIG min 44 is a goal for next
  pass; 36 is the current header line-height ceiling)

## 4. What this PR does NOT change

- `lib/knowledge-load-all.js` is **byte-identical** — the bug was
  purely in the button shell
- The Mac mini `materializeKnowledge` cron path is untouched
- No new dependencies, no schema changes, no API changes

## 5. Test plan

### New / updated structural assertions in `__tests__/knowledge-load-all.test.js`

| Assertion | Why |
|---|---|
| `LoadAllButton` no longer receives `onComplete={fetchArticles}` | Guards bug-2 from regressing |
| Flash duration is `>= 5000` ms (was 3000) | Guards bug-3 |
| Done state styling: `background: '#5dafb8'` AND `color: '#fff'` literals appear inside the LoadAllButton block | Guards bug-3 |
| `disabled` includes `state.phase === 'done'` | Guards bug-3 (no immediate re-click) |
| Mobile branch: `isMobile` prop used and renders `<I.Download />` without the text span | Guards bug-4 |
| Mobile width = 36 (or `minWidth: 36`) when in icon-only mode | Guards bug-4 tap target |
| `LoadAllButton` receives `isMobile={isMobile}` from KnowledgePage | Guards bug-4 wiring |
| `aria-label="全部载入"` still present (regression check) | Accessibility |

### Manual test

1. Open `osbornpa.com/knowledge` in a clean browser (Cmd-Shift-N) on
   desktop — button is `📥 全部载入` in idle state, no auto-fire
2. Click — left list does not flash "加载中…" mid-run
3. After completion — button locks for 6 s with solid teal + white
   "✓ 已载入 N 篇"
4. Open the same URL on iPhone Safari — button is visible as
   icon-only `📥` to the right of the title, tap target ~36 px

## 6. Rollback

Single-file revert of `app/knowledge/page.js` is enough; the test file
is structural and a separate revert. No env, no data, no cron impact.
