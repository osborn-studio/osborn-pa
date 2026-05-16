# 26 Daily Summary — Standalone Page (no goal-list nesting, no archive coupling)

**Version:** 0.1.0
**Date:** 2026-05-16
**Status:** Approved (Osborn requested 2026-05-16)
**Related:** `15_CHANGELOG.md`, `apps/web/components/TideCalendar.jsx`
(SummaryPanel + showSummary state), `apps/web/components/HumanerDiary.jsx`
(archive history).

---

## 0. TL;DR

The "每日摘要" (Daily Summary) icon in the top-right header currently
toggles an **accordion-style panel** that lists individual goals
("today / tomorrow / this week"). This:

1. Inherits the accordion-pushdown problem we already fixed for
   Settings (PR #10) — content shifts page layout
2. Conflates "summary view" with "project management": users see
   individual goal cards like `青绿间度假改造项目` mixed into what
   should be a high-level briefing
3. Has potential to leak into archive history

Convert Daily Summary into a **standalone page route** at `/summary`.
Header button becomes a link, not a toggle. The new page renders
**high-level counts only** — no individual goal listing, no
project-management-style cards. Archive history (`HumanerDiary`)
explicitly stays decoupled.

---

## 1. Why

Osborn's exact words (2026-05-16):

> *"每日摘要板块不应设计为手风琴式的下拉菜单，而应作为一个独立入口，
> 指向独立页面，其下方不应再关联其他内容。例如，在每日摘要下直接展示
> '青绿间度假改造项目'属于项目管理范畴，这是不合理的。此外，每日摘要
> 也不应出现在归档历史中。"*

Three concerns mapped to fixes:

| Concern | Fix |
|---|---|
| Accordion dropdown is wrong UX | Convert to standalone page route |
| Goal items (project management content) listed inline | Page shows COUNTS only — not individual goals |
| Daily Summary could pollute archive history | Add explicit guard + comment in HumanerDiary; design contract forbids |

The fourth note ("若尚未出现相关入口尚可接受" for project entries) means:
**not** in scope to build a project-detail view for "青绿间改造项目" now.
That's a separate future feature.

---

## 2. Information hierarchy

The new `/summary` page is a **briefing**, not a **list**. Think of it
like a status dashboard:

```
┌──────────────────────────────────────────┐
│  📊 OSBORN · 每日摘要                     │
│  2026-05-16 周六                          │
│                                           │
│  🟢 今日                                  │
│     8 项待办 · 3 项已完成                 │
│                                           │
│  🟣 明日                                  │
│     5 项已安排                            │
│                                           │
│  🟡 本周                                  │
│     12 项规划中                           │
│                                           │
│  ─────────────────────────                │
│                                           │
│  [→ 查看目标看板]   [→ 查看日程]          │
└──────────────────────────────────────────┘
```

**Explicitly NOT shown:**
- Individual goal titles (would conflate with project management)
- Goal cards / inline edit affordances (those belong in Goal Skill)
- Archive entries (those belong in HumanerDiary)
- Per-project breakdown (separate future feature)

**Shown:**
- Page title + date
- Three count rows (today / tomorrow / this_week)
- Two navigation CTAs to the surfaces that DO have the detail

This matches the "外挂硬盘" philosophy from `project_humaner_philosophy`:
the summary tells you the **landscape** at a glance — what's there, not
what each thing is.

---

## 3. Route + component

### 3.1 New file: `apps/web/app/summary/page.js`

Client component. Reuses the existing goal data pipeline:
- IDB cache via `goalRepo.getCachedGoals()` for instant render (local-first)
- Background fetch of `/api/notion-goals` for freshness
- Falls back to demo data only when both fail (parity with TideCalendar)

```jsx
'use client';
import { useEffect, useState } from 'react';
import { S, I } from '../../components/lib';
import goalRepo from '../../lib/local/repos/goal';

export default function SummaryPage() {
  const [counts, setCounts] = useState({ tp: 0, td: 0, tm: 0, wk: 0 });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    (async () => {
      // IDB-first
      const cached = await goalRepo.getCachedGoals().catch(() => []);
      if (cached?.length) {
        setCounts(deriveCounts(cached));
        setLoaded(true);
      }
      // Refresh from network
      const inboxToken = process.env.NEXT_PUBLIC_INBOX_TOKEN;
      if (!inboxToken) { setLoaded(true); return; }
      try {
        const res = await fetch('/api/notion-goals', {
          headers: { Authorization: `Bearer ${inboxToken}` },
        });
        if (res.ok) {
          const goals = await res.json();
          goalRepo.replaceGoals(goals || []).catch(() => {});
          setCounts(deriveCounts(goals));
        } else if (!cached?.length) {
          setError('Notion 加载失败');
        }
      } catch {
        if (!cached?.length) setError('Notion 连接失败');
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  /* render counts + 2 CTAs */
}

function deriveCounts(goals) {
  const active = goals.filter((g) => !g.archived);
  return {
    tp: active.filter((g) => g.column === 'today' && !g.done).length,
    td: active.filter((g) => g.column === 'today' && g.done).length,
    tm: active.filter((g) => g.column === 'tomorrow' && !g.done).length,
    wk: active.filter((g) => g.column === 'this_week' && !g.done).length,
  };
}
```

### 3.2 Header button — `TideCalendar.jsx`

Current:
```jsx
<button style={S.hBtn} onClick={() => setShowSummary(!showSummary)} title="每日摘要"><I.Summary /></button>
```

After:
```jsx
<a href="/summary" style={{ ...S.hBtn, textDecoration: 'none' }} title="每日摘要" aria-label="每日摘要"><I.Summary /></a>
```

Same pattern as the `<a href="/knowledge">` button shipped earlier.

### 3.3 Deletions in `TideCalendar.jsx`

- The `SummaryPanel` function (lines 67-86) — no longer needed
- The `showSummary` / `setShowSummary` state declaration
- The `{showSummary && <SummaryPanel … />}` render call

### 3.4 Archive guard — `HumanerDiary.jsx`

`HumanerDiary` already reads from `goals`, `archived`, `schedules`
only — no summary entries. Add an inline comment so future devs don't
accidentally introduce one:

```jsx
// SCOPE: this view shows historical goal + schedule entries only.
// Daily Summary is a LIVE view (see /summary) and must NOT be
// surfaced here — it has no persistent records to archive.
```

Plus a vitest assertion that the file does NOT import any
summary-related symbol (`SummaryPanel`, `dailySummary`, etc).

---

## 4. Test plan

New `apps/web/__tests__/daily-summary-standalone.test.js`:

| Group | Assertions |
|---|---|
| Standalone route exists | `apps/web/app/summary/page.js` is present and exports default function; uses `'use client'` |
| Page shows counts only | Source does NOT contain `g.text` or `.map(g => ` for goal-list rendering inside the summary block |
| Page has navigation CTAs | Source includes links to `/goal` and `/` (workspace) or `/calendar` |
| TideCalendar gear → standalone link | `<a href="/summary"` present; `setShowSummary` and `SummaryPanel` symbols REMOVED |
| Archive history decoupled | `HumanerDiary.jsx` does not reference summary symbols |
| ARIA / a11y | Header summary link has `aria-label="每日摘要"` |
| `deriveCounts` helper | Exposed for unit test: filters archived; correct counts per column |

---

## 5. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Users muscle-memory expects a popover | Page navigation is faster on most modern browsers (instant route change); the panel pattern is reused by Settings dropdown, so users still have that mental model |
| Page needs goal data → slower than in-process panel | IDB cache + background fetch (same pattern as TideCalendar). First paint is instant on revisits. |
| Future feature creep — adding goal cards back into /summary | Design doc explicitly forbids; tests guard against it (no `.map(g => ` for goals) |
| Removing SummaryPanel breaks code paths I missed | Vitest + structural test ensure no remaining `showSummary` / `SummaryPanel` references |
| Mobile: page navigation looks heavier than a panel | Use the same JarvisHud minimalist styling — single screen, no chrome |

---

## 6. Rollback

`git revert <merge>` cleanly restores the accordion. Pure UI/route change; no schema, no data, no env.

If the rollback happens AFTER users have bookmarked `/summary`, the
page just 404s briefly until the next deploy. No data loss.

---

## 7. Out of scope (explicit non-goals)

- **Project management view** for "青绿间度假改造项目" — Osborn
  explicitly accepted "若尚未出现相关入口尚可接受" (missing entries OK)
- **AI-generated narrative summary** — could be a future addition;
  v1 ships with simple counts
- **Per-week / per-month historical summary trend** — different page
- **Email / push notification digest** — different surface
- **Summary content embedded into HumanerDiary timeline** — explicit non-goal
