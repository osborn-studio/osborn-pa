# 28 Knowledge — "全部载入" One-Shot Browser Bulk Cache

**Version:** 0.1.0
**Date:** 2026-05-16
**Status:** Approved (Osborn requested 2026-05-16)
**Related:** `15_CHANGELOG.md`, `16_LOCAL_FIRST_ARCHITECTURE.md` (Phase A),
`23_KNOWLEDGE_VAULT_BACKUP_DESIGN.md` (Mac mini side),
`apps/web/app/knowledge/page.js`,
`apps/web/lib/local/repos/knowledge.js`.

---

## 0. TL;DR

OSBORN Knowledge has three places where articles can live:

| Layer | Where | Owner |
|---|---|---|
| L1 Browser cache | IndexedDB (`knowledgeRepo`) | Each browser, lazy-loaded |
| L2 Cloud canonical | Supabase `saved_urls` | Always authoritative |
| L3 Mac mini Obsidian | `~/Documents/osborn-vault/05-knowledge/*.md` | Built every 5 min by `sync-queue.mjs`'s `materializeKnowledge()` (PR #11, design doc 23) |

When the user opens `osbornpa.com/knowledge` on a **fresh device or
browser**, L1 is empty. Articles populate one at a time as the user
clicks them (the existing `/api/knowledge-list` paginates metadata, and
`/api/knowledge-content` fetches body on-demand). Filling 174 articles
by hand is painful.

This PR adds a **"全部载入"** button on the Knowledge page (top-left,
next to the 📚 知识库 title). One click → IDB bulk-populates every
missing article. Idempotent — re-clicking after a partial load only
fetches what's still missing. Articles already cached are skipped
silently.

This complements (does NOT replace) the Mac mini Obsidian mirror —
that runs on the Mac mini server, this runs in the browser. Both
converge on "every cloud article is locally readable", just on
different machines.

---

## 1. Why

Osborn's exact words (2026-05-16):

> *"仅在知识库（Osborn Knowledge）的网页左上角'知识库'右侧在其旁增设
> 一个小按钮。该按钮的功能是点击后一次性载入所有文章：若本地（包括
> 浏览器、手机端或 Mac 端）已存在部分文章，则跳过重复载入；若本地
> 缺失，则自动补全。此举避免了逐篇手动缓存的繁琐操作。"*

Triggering scenarios:
- User installs the PWA on a new iPhone → opens 知识库 → wants
  immediate offline-ready cache without scrolling-through-and-tapping
  174 entries
- User wipes browser cache / switches browsers → same situation
- User wants a manual "make sure everything is cached" assurance

The existing pull-on-demand model is correct for L1 IDB **steady
state**, but expensive to bootstrap. The "全部载入" button is the
explicit bootstrap.

---

## 2. Three layers — what this PR touches

| Layer | Touched by this PR? | How |
|---|---|---|
| L1 Browser IDB (Dexie) | ✅ Yes | New helper writes metadata + content via `knowledgeRepo` |
| L2 Cloud Supabase | ❌ No | Reads only, via existing `/api/knowledge-list` + `/api/knowledge-content` |
| L3 Mac mini Obsidian | ❌ No | Already handled by PR #11 (`materializeKnowledge()` cron). Mentioned in the UI status line for context. |

The button explicitly addresses L1. The Mac mini L3 mirror is a
separate process; we surface its **status** (last-run time, manifest
stats) when available, but the button doesn't trigger any Mac mini
action.

---

## 3. UI design

### 3.1 Button placement

In `apps/web/app/knowledge/page.js`, the list-pane header currently
renders:

```jsx
<a href="/" style={S.homeLink}><I.Home /></a>
<h1 style={S.listTitle}><I.Book width={16} height={16} /> 知识库</h1>
```

After:

```jsx
<a href="/" style={S.homeLink}><I.Home /></a>
<h1 style={S.listTitle}><I.Book width={16} height={16} /> 知识库</h1>
<LoadAllButton inboxToken={inboxToken} onComplete={fetchPage} />
```

Small ghost button right of the title. ~28px tall, "全部载入" label or
just a 📥 icon at narrow widths.

### 3.2 Button states

| State | Label | Tooltip | Disabled? |
|---|---|---|---|
| idle | `📥 全部载入` | "把云端所有文章一次性缓存到本地浏览器" | no |
| enumerate | `枚举中…` | — | yes |
| content | `载入 42/174` | "正在补全缺失的 132 篇" | yes |
| done | `✓ 已载入` | flashes green for 3s, then idle |
| skipped (all cached) | `✓ 本地已最新` | flashes green for 3s, then idle |
| error | `载入失败 (重试)` | tooltip shows last error |

### 3.3 Status line (optional, deferred)

A small line under the title showing `本地 N / 云端 M` would be nice
but is **deferred** — the button itself communicates enough during
the action.

---

## 4. Implementation

### 4.1 New helper `apps/web/lib/knowledge-load-all.js`

Pure-ish (depends on `knowledgeRepo` + `fetch`). Exported for unit
testing.

```js
/**
 * Load every article from cloud into the browser IDB cache.
 * - Stage 1: paginate /api/knowledge-list to enumerate all metadata.
 * - Stage 2: for each id without cached content, fetch via
 *   /api/knowledge-content?id=… and store via knowledgeRepo.setArticleContent.
 *
 * Idempotent — already-cached articles (have `_content` in IDB) are
 * skipped. Concurrent fetch pool of 4 keeps Notion/Supabase under
 * sane load.
 *
 * @param {object} opts
 * @param {string} opts.inboxToken
 * @param {(p:{phase:string, loaded:number, total:number, …}) => void} [opts.onProgress]
 * @param {function} [opts.fetchImpl] — for tests, default global.fetch
 * @param {object}  [opts.repoImpl]    — for tests, default knowledgeRepo
 * @param {number}  [opts.pageSize]    — default 50 (matches /api cap)
 * @param {number}  [opts.concurrency] — default 4
 *
 * @returns {Promise<{total, cached, fetched, errors}>}
 */
export async function loadAllArticles({ inboxToken, onProgress, fetchImpl, repoImpl, pageSize = 50, concurrency = 4 }) { … }
```

### 4.2 New `<LoadAllButton>` component (co-located in knowledge/page.js)

Stateless rendering of the button states above. Wraps `loadAllArticles`
with progress state + toast-style fade.

### 4.3 Cross-page integration

After `loadAllArticles` completes, call the page's existing
`fetchPage(true)` so the visible list reflects any newly-cached items
(e.g., new metadata that arrived since last manual page).

### 4.4 No backend change

Both endpoints `/api/knowledge-list` and `/api/knowledge-content`
already exist and are sufficient. We do NOT add a "bulk download"
server endpoint because:
- The browser needs per-id storage anyway (one IDB write each)
- The existing per-article endpoints are cached well at Vercel edge
- Bulk endpoint would create a new failure mode (one slow article
  blocking the whole batch)
- The 4-concurrent fetch pattern is gentle on Supabase

### 4.5 Mac mini side — already shipped

`materializeKnowledge()` in `sync-queue.mjs` (PR #11) already runs
every 5 min and writes any missing/drifted article into the vault.
The user can verify via:

```bash
cat ~/Documents/osborn-vault/.knowledge-manifest.json | jq '.stats'
ls ~/Documents/osborn-vault/05-knowledge/*.md | wc -l
```

For an on-demand full audit, the one-shot `knowledge-vault-backfill.mjs`
(PR #11) is the right tool.

---

## 5. Performance + safety

| Concern | Mitigation |
|---|---|
| Network burst on click | Concurrent pool capped at 4; per-article requests are tiny |
| User clicks twice | Second invocation reads cache, sees content already there, fetches nothing — true idempotency |
| Page closed mid-load | IDB writes are atomic per article; partial state survives. Re-clicking resumes. |
| Article body too large | `_content` blob in IDB has no enforced size; Dexie handles up to browser quota (~10% of disk on Chrome) |
| Auth token rotation mid-load | Each fetch carries `Authorization: Bearer …`. If revoked, fetches start failing; per-article errors are counted but don't abort the run |
| `?status=archived` articles | Skipped — we only load active articles (matches what the list view shows by default) |

---

## 6. Test plan

New `apps/web/__tests__/knowledge-load-all.test.js`:

| Group | Assertions |
|---|---|
| `loadAllArticles` helper — happy | 174 articles, 0 cached → all 174 fetched; returns correct counts |
| `loadAllArticles` helper — idempotency | All 174 already cached → returns 174 cached, 0 fetched, 0 network calls for content |
| Pagination correctness | Stops when `total` reached; doesn't infinite-loop on empty page |
| Concurrency cap | Never more than `concurrency` in-flight (verified via a counter inside fetchImpl) |
| Progress events | `onProgress` called for `enumerate` and `content` phases; `loaded` monotonically increases |
| Error tolerance | A single 500 from content fetch is counted as error, others continue |
| Bearer auth | Every outgoing request carries `Authorization: Bearer <inboxToken>` |
| Skip archived | Helper never requests `?status=archived` rows (does not appear in URL) |
| UI button | source has `<LoadAllButton` adjacent to `知识库` h1; button labels include "全部载入" |

---

## 7. Risks & rollback

| Risk | Mitigation |
|---|---|
| User on slow network has page tab open during full load → tab might be CPU-pegged | Tiny per-article fetches; UI stays interactive via async-await + concurrency pool |
| Future schema field added → cached metadata stale | The existing `replaceArticles` upserts whole rows, so re-running the load refreshes any field. |
| Vercel edge cache stale for `/api/knowledge-list` | List endpoint already returns fresh — no CDN caching configured on it |
| IDB quota exceeded on a phone | Dexie surfaces a QuotaExceeded error; we catch and surface as "载入失败" with per-article granularity. User can free up space or use Mac Pro instead |
| Race with the existing "open article = fetch content" flow | `setArticleContent` is last-write-wins; both flows write the same canonical content from the same endpoint, so order doesn't matter |

**Rollback**: `git revert <merge>` removes the button and helper.
Existing per-article lazy loading still works.

---

## 8. Out of scope

- A bulk-download server endpoint (per §4.4)
- Image attachments pre-download (separate from article body; Mac mini
  handles via `--with-images` flag on the backfill script)
- Background incremental top-up (e.g., new articles auto-load when
  added) — could be a future feature triggered by `osborn:article-saved`
  CustomEvent
- Mac mini cron status indicator inside the button (the button is L1
  only; L3 status belongs on a future "vault audit" page)
- Mobile-specific iconography (single 📥 icon at narrow widths) — v1
  shows the full text always; mobile polish deferred
