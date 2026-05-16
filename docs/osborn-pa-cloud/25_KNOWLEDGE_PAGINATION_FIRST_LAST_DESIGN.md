# 25 Knowledge Pagination — First / Last Page Buttons

**Version:** 0.1.0
**Date:** 2026-05-16
**Status:** Approved (Osborn requested 2026-05-16)
**Related:** `15_CHANGELOG.md`, `apps/web/app/knowledge/page.js`

---

## 0. TL;DR

Knowledge list pagination currently shows `‹  3/12  ›` (single chevrons
for prev/next + page indicator). Add two more buttons flanking the
existing ones: `«` (jump to first page) and `»` (jump to last page).

Final layout: `«  ‹  3/12  ›  »`.

Pure UI addition: 2 new SVG icons in `I`, 2 new buttons in the pager
block, no state changes, no API changes.

---

## 1. Why

Navigating large knowledge libraries (hundreds of clipped articles) to
the beginning or end of the list requires N clicks today. The "first /
last" pair is universal across products — Google Search results, GitHub
pull requests list, Notion table view, every admin grid. Single clicks
beat tap-and-hold or URL hacking.

---

## 2. Icon design

Lucide / Feather convention is `chevrons-left` / `chevrons-right` —
**two chevrons** in the same direction, side-by-side. Matches the
"double arrow" idiom in iOS Media Player (`⏮ ⏭`), Foobar2000, VLC.

| Button | Icon | SVG polyline |
|---|---|---|
| First | `«` (two chevrons left) | `11 17 6 12 11 7` + `18 17 13 12 18 7` |
| Last  | `»` (two chevrons right) | `13 17 18 12 13 7` + `6 17 11 12 6 7` |

Both 16×16, same `strokeWidth: 2`, same `currentColor` as existing
`I.Left` / `I.Right`. The visual delta vs single chevrons is the
**second stroke** beside the first.

---

## 3. Layout + behaviour

Current pager:
```
[‹]   3/12   [›]
```

After:
```
[«]   [‹]   3/12   [›]   [»]
```

| Button | onClick | Disabled when |
|---|---|---|
| `«` First | `setPage(1)` | `page <= 1` |
| `‹` Prev | `setPage(p => Math.max(1, p-1))` | `page <= 1` |
| `›` Next | `setPage(p => Math.min(pages, p+1))` | `page >= pages` |
| `»` Last | `setPage(pages)` | `page >= pages` |

Disabled state matches existing pattern: `opacity: page-condition ? .3 : 1`.

No keyboard shortcut binding in this PR (Home/End on the table would
be a separate UX consideration).

---

## 4. Implementation outline

```jsx
// apps/web/app/knowledge/page.js

const I = {
  // …existing…
  Left:  () => <svg …><polyline points="15 18 9 12 15 6"/></svg>,
  Right: () => <svg …><polyline points="9 18 15 12 9 6"/></svg>,
  // NEW (2026-05-16):
  First: () => <svg …><polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/></svg>,
  Last:  () => <svg …><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>,
};

// In the pager block:
<div style={S.pager}>
  <button style={{…S.pgBtn, opacity: page <= 1 ? .3 : 1}} disabled={page <= 1} onClick={() => setPage(1)}><I.First /></button>
  <button style={{…S.pgBtn, opacity: page <= 1 ? .3 : 1}} disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p-1))}><I.Left /></button>
  <span style={S.pgInfo}>{page}/{pages}</span>
  <button style={{…S.pgBtn, opacity: page >= pages ? .3 : 1}} disabled={page >= pages} onClick={() => setPage(p => Math.min(pages, p+1))}><I.Right /></button>
  <button style={{…S.pgBtn, opacity: page >= pages ? .3 : 1}} disabled={page >= pages} onClick={() => setPage(pages)}><I.Last /></button>
</div>
```

Accessibility: each button gets `aria-label` ("首页 / 上一页 / 下一页 / 末页") + `title` attribute for hover tooltip.

---

## 5. Tests

New `apps/web/__tests__/knowledge-pagination-first-last.test.js` —
structural source-level assertions (same idiom as the other 2026-05-*
guards):

| Group | Asserts |
|---|---|
| Icons exist | `I.First` and `I.Last` are defined as JSX functions with two `<polyline>` elements |
| Pager renders 4 buttons | source mentions `<I.First />`, `<I.Left />`, `<I.Right />`, `<I.Last />` inside the pager div |
| First/Prev disabled at start | source has `disabled={page <= 1}` paired with `setPage(1)` and `setPage(p => Math.max(1, p-1))` |
| Next/Last disabled at end | source has `disabled={page >= pages}` paired with `setPage(p => Math.min(pages, p+1))` and `setPage(pages)` |
| ARIA labels | each pager button has an `aria-label` |

---

## 6. Risks & rollback

| Risk | Mitigation |
|---|---|
| Layout overflow on narrow mobile | Pager uses `gap: 12, justifyContent: center` — 4 buttons still fit on a 320px viewport; if not we'll add `flex-wrap` later |
| Click-spam stress on First while loading | `setPage(1)` is idempotent; no extra fetch beyond the normal page-change useEffect |
| Confusing icon (some users read `«` as "rewind") | The `title` + `aria-label` is "首页" — disambiguates |

Rollback: `git revert <merge>` — 4 changed lines in one file, zero state, zero schema, zero API.

---

## 7. Out of scope

- Keyboard shortcuts (Home/End to jump)
- Page number input ("jump to page N")
- Smart page-window pagination (`1 … 4 5 6 … 12`)
- Infinite scroll
