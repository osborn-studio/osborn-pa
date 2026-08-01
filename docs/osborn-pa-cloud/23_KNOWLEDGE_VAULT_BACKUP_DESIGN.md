# 23 Knowledge Vault Backup — Local Offline Mirror

**Version:** 0.1.0
**Date:** 2026-05-14
**Status:** Approved (Osborn requested 2026-05-14)
**Related:** `15_CHANGELOG.md`, `16_LOCAL_FIRST_ARCHITECTURE.md` (Phase D),
`apps/web/scripts/sync-queue.mjs`,
`apps/web/app/api/lib/knowledge/markdown.js`.

---

## 0. TL;DR

OSBORN Knowledge (`osbornpa.com/knowledge`) lives in Supabase Postgres
(`saved_urls`). The Mac mini's `sync-queue.mjs` already mirrors **newly
clipped** articles from the `articles_queue` table into the local
Obsidian vault — but **historical knowledge already in `saved_urls`**
(everything imported, backfilled, or whose queue row was consumed long
ago) has no guaranteed local copy.

Two coordinated additions close the gap:

1. **`scripts/knowledge-vault-backfill.mjs`** — one-shot exporter that
   walks every `saved_urls` row (or a date range / id list), builds the
   canonical Markdown via the existing `buildKnowledgeMarkdown`, and
   writes any missing or drifted file into the vault. Idempotent;
   `--dry-run`, `--since`, `--limit`, `--force`, `--with-images`.
2. **`materializeKnowledge()` in `sync-queue.mjs`** — continuous drift
   sync that runs every 5 min alongside the existing goal/schedule
   materialization. Walks recent rows, rewrites any file that's missing
   or whose canonical contents have changed (via `shouldRewriteNote`).

A small `vault-manifest.json` written by both paths tracks which IDs
have been seen and what content hash was applied — enabling fast drift
detection and giving Osborn a "what's mirrored, what isn't" summary.

The vault end-state: every article that exists in Supabase has a
matching `.md` file under `~/Documents/osborn-vault/05-knowledge/`, with
attachments resolved under `_attachments/<articleId>/`. Obsidian on Mac
Pro / iPad / iPhone gets the full corpus via Obsidian Sync, **available
offline, in any country, on any network**.

---

## 1. Why now

The user's exact words: *"当前产品存在一个核心问题：其 OSBORN Knowledge
知识库的内容均依赖互联网读取，缺乏本地离线备份。建议将该知识库的全部
内容备份至本机 Mac Mini 本地的 Obsidian 中。"*

Translation: knowledge is currently cloud-only; want full local backup
on Mac mini → Obsidian.

This isn't a brand-new system — it's closing the **last gap** in the
Phase D mirror story (16-doc §3.D):
- Newly clipped articles already flow through `articles_queue` →
  `sync-queue.mjs` → vault. ✓
- **Historical articles already in `saved_urls` may NOT have a vault
  copy** (e.g. articles imported via `import-document.mjs`, articles
  whose queue row was deleted, articles that hit `failed` in the queue
  but later succeeded in cloud).
- **Articles whose vault file was deleted** (manually, by sync error,
  or by an iCloud / Obsidian Sync hiccup) never re-materialize today.

Both gaps are closed here.

---

## 2. Inventory — what already exists

| Asset | File | Status |
|---|---|---|
| `buildKnowledgeMarkdown` formatter | `apps/web/app/api/lib/knowledge/markdown.js` | ✓ stable since Phase 0 |
| `articles_queue` → vault writer | `scripts/sync-queue.mjs` `syncQueue()` | ✓ shipping daily |
| `materializeGoals / materializeSchedule` (Phase D model) | same file | ✓ Phase D pattern to mirror |
| `shouldRewriteNote` idempotency check | `apps/web/lib/local/materializers.js` | ✓ |
| `_attachments/` image staging | `processImages()` | ✓ used by extractPending |
| Default vault path | `~/Documents/osborn-vault` | ✓ ADR-016 |
| Cron / launchd that runs `sync-queue.mjs` every 5 min on Mac mini | `scripts/knowledge-sync-cron.sh` | ✓ |

What's missing is purely the **walk-everything** and **detect-drift**
loops — no new format, no new transport, no new credentials.

---

## 3. Design

### 3.1 Component A — `scripts/knowledge-vault-backfill.mjs`

**One-shot pull.** Designed for:
- First time setup on a new Mac mini
- Recovering from a vault wipe (cold restore)
- Periodic "are we still complete?" audit
- Catching tails after a `failed` cluster in the queue

#### CLI

```
node scripts/knowledge-vault-backfill.mjs [flags]

  --dry-run             Show what would be written; touch nothing
  --since=YYYY-MM-DD    Only rows with created_at >= date
  --until=YYYY-MM-DD    Only rows with created_at <= date
  --limit=N             Process at most N rows (in created_at desc order)
  --id=<uuid>           Process exactly one row by id (repeatable)
  --force               Rewrite even when on-disk content matches
  --with-images         Also re-download images referenced in content
                        (default: leave existing image URLs alone)
  --concurrency=N       Parallel row processing (default 4)
  --report=<path>       Write JSON summary to <path> in addition to stdout
```

#### Algorithm

```
1. Load env (.env.local) and create Supabase client
2. Page through saved_urls with optional filters
3. For each row:
   a. Build target path: VAULT/<obsidian_path>
      Fallback: VAULT/05-knowledge/<slug>-<shortid>.md
      when obsidian_path is null (legacy rows)
   b. Read existing file if present
   c. Build canonical markdown via buildKnowledgeMarkdown
   d. Compare via shouldRewriteNote (frontmatter-aware)
   e. If different OR --force OR file absent → write + record hash
   f. If --with-images, download referenced images to
      _attachments/<articleId>/
4. Update vault-manifest.json with { id → { hash, path, last_seen } }
5. Print stdout summary:
   total / written / skipped-unchanged / skipped-cached / failed
6. If --report=<path>, write the same summary as JSON
```

#### Safety

- **Path traversal guard**: any computed file path must `startsWith(VAULT)`;
  otherwise log + skip.
- **Read-before-write**: never overwrite when content is byte-identical.
- **Atomic write**: write to `<file>.tmp` then rename, so a crash
  mid-write doesn't leave half a file.
- **Skip uncategorised paths** when `obsidian_path` AND title are both
  missing — log to `vault-manifest.json` as `skipped: missing_path`.
- **`--dry-run` ALWAYS supported** — Osborn previews the diff before
  committing.

### 3.2 Component B — `materializeKnowledge()` in `sync-queue.mjs`

**Continuous drift sync.** Runs every 5 min. Same pattern as
`materializeGoals()` and `materializeSchedule()`.

```js
async function materializeKnowledge({ daysBack = 90 } = {}) {
  const { sb, VAULT } = getContext();
  const since = new Date();
  since.setDate(since.getDate() - daysBack);
  const sinceIso = since.toISOString();

  const { data: rows } = await sb.from("saved_urls")
    .select("id, url, title, summary, content, tags, obsidian_path, channel, source_type, created_at")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(500);

  let written = 0;
  for (const row of rows || []) {
    try {
      const note = buildKnowledgeNote(row);  // shared helper
      const result = await writeNoteIdempotent(note);
      if (result.written) written += 1;
    } catch (e) {
      console.warn(`[sync-queue] knowledge ${row?.id} skipped:`, e.message);
    }
  }
  if (written > 0) console.log(`Knowledge materialized: ${written}/${rows?.length || 0}`);
}
```

**Why a rolling window** (`daysBack = 90`)?
- Every 5 min × full table = wasted compute. Most drift happens in
  recent rows (edited, re-classified, re-tagged).
- Older rows are stable; their vault files are stable. If they drift,
  the **backfill script** is the right tool — not the 5-min cron.
- Window is **configurable** via env (`KNOWLEDGE_MATERIALIZE_DAYS_BACK`)
  so the user can dial it up if needed.

### 3.3 Component C — `buildKnowledgeNote(row)` shared helper

Lives in `apps/web/lib/local/materializers.js` next to `buildGoalNote`
and `buildScheduleNote`. Single source of truth for "saved_urls row → vault path + markdown".

```js
export function buildKnowledgeNote(row) {
  if (!row?.id) throw new Error("knowledge row missing id");
  const id = row.id;
  const title = row.title || "(无标题)";
  const slug = slugify(title);
  const shortId = id.replace(/-/g, "").slice(0, 8);

  // Canonical path: prefer obsidian_path when present; fall back to
  // 05-knowledge/<slug>-<shortid>.md so legacy rows still mirror.
  const canonical_path = row.obsidian_path || `05-knowledge/${slug}-${shortId}.md`;

  const content = buildKnowledgeMarkdown({
    id,
    type: "knowledge-item",
    title,
    summary: row.summary || "",
    content: row.content || "",
    tags: row.tags || [],
    source: row.url || null,
    saved: row.created_at ? row.created_at.slice(0, 10) : null,
    status: row.read_at ? "read" : "unread",
    channel: row.channel || null,
    sourceType: row.source_type || null,
    canonicalPath: canonical_path,
  });

  return { canonical_path, content };
}
```

Reuses the same `slugify` already defined in `materializers.js` (PR
"Phase D"). One implementation, consistent path semantics across
goals/schedule/knowledge.

### 3.4 Component D — `vault-manifest.json`

Written at vault root: `~/Documents/osborn-vault/.knowledge-manifest.json`.

```json
{
  "version": 1,
  "updated_at": "2026-05-14T20:30:00.000Z",
  "vault_path": "/Users/osborn/Documents/osborn-vault",
  "stats": {
    "rows_in_cloud": 1432,
    "rows_mirrored": 1430,
    "rows_skipped_missing_path": 2,
    "last_full_backfill": "2026-05-14T19:00:00.000Z"
  },
  "items": {
    "<id-1>": { "hash": "sha256:abc…", "path": "05-knowledge/foo-12345678.md", "last_seen": "2026-05-14T20:30:00.000Z" },
    "<id-2>": { "hash": "sha256:def…", "path": "05-knowledge/bar-87654321.md", "last_seen": "2026-05-14T20:30:00.000Z" }
  }
}
```

**Why a manifest?**
- Drift detection: compare per-row content hash against the on-disk
  file's hash. If they diverge, rewrite.
- Audit answer: "how complete is my local mirror?" → one `du`-style
  read of the manifest.
- Phase F (vault watcher reverse-flow) already uses a similar
  `.vault-watcher-state.json`. Same idiom.
- The manifest is **dot-prefixed** (`.knowledge-manifest.json`) so
  Obsidian ignores it in the file browser.

---

## 4. End-to-end flow

```
┌─────────────────────────────────────────────────────────────┐
│  Cloud (Supabase) — saved_urls + article-images Storage     │
└──────┬───────────────────────────────┬──────────────────────┘
       │                                │
       │ articles_queue stream          │ historical / drift
       │ (real-time, per clip)          │ (every 5 min + on-demand)
       ▼                                ▼
   syncQueue()                  materializeKnowledge()
       │                                │
       └──────────────┬─────────────────┘
                      ▼
            writeNoteIdempotent()
                      │
                      ▼
       ~/Documents/osborn-vault/05-knowledge/*.md
                      │
                      ▼
            Obsidian Sync (paid)
                      │
        ┌─────────────┼─────────────┐
        ▼             ▼             ▼
     Mac Pro       iPad         iPhone
   (offline-ready, any country)
```

The **backfill script** is the one-shot bootstrap / repair tool that
sits parallel to the every-5-min loop, sharing the same writer
(`writeNoteIdempotent`) and the same formatter
(`buildKnowledgeMarkdown`).

---

## 5. Implementation order

1. **Shared helper `buildKnowledgeNote()`** in
   `apps/web/lib/local/materializers.js` (this PR keeps it co-located
   with `buildGoalNote` / `buildScheduleNote`).
2. **`scripts/knowledge-vault-backfill.mjs`** — the one-shot exporter.
3. **`materializeKnowledge()`** function appended to `sync-queue.mjs`,
   wired into `main()` alongside Goals/Schedule.
4. **Manifest writer** — small module
   `apps/web/lib/local/vault-manifest.js` used by both backfill and
   sync-queue.
5. **Tests** — unit on the helpers + structural guards on the script.
6. **CHANGELOG + design doc + PR.**

---

## 6. Test strategy

### 6.1 Unit (vitest)

`apps/web/__tests__/knowledge-vault-mirror.test.js`:
- `buildKnowledgeNote` happy path: id, title, content, tags →
  canonical_path matches obsidian_path; markdown contains frontmatter
- `buildKnowledgeNote` legacy fallback: `obsidian_path = null` →
  falls back to `05-knowledge/<slug>-<shortid>.md`
- `buildKnowledgeNote` status mapping: `read_at` set → frontmatter
  `status: read`; absent → `unread`
- Title sanitisation: CJK + emoji + whitespace round-trip
- Path traversal protection: pathological obsidian_path containing
  `../` is sanitised (or test asserts caller's protection)

### 6.2 Manifest (vitest)

- `loadManifest` returns `{ items: {} }` when file absent
- `updateManifest` upserts per-id entries + bumps `updated_at`
- `manifestSummary` returns the `stats` block

### 6.3 Structural (vitest)

`apps/web/__tests__/knowledge-vault-backup-script.test.js`:
- Backfill script source includes `--dry-run`, `--since`, `--limit`,
  `--id`, `--force`, `--with-images`, `--concurrency`, `--report`
  flags
- Source uses `writeNoteIdempotent` (no direct `writeFile` to vault)
- Sync-queue's `main()` calls `materializeKnowledge()` after
  `syncQueue / extractPending / fixBrokenImages / materializeGoals /
  materializeSchedule`
- Sync-queue exports a `materializeKnowledge` function callable from
  tests
- Window default 90d configurable via `KNOWLEDGE_MATERIALIZE_DAYS_BACK`

### 6.4 Manual verification (on Mac mini, after deploy)

```bash
# Dry-run first
node apps/web/scripts/knowledge-vault-backfill.mjs --dry-run --limit=10
# → Shows 10 rows + their would-be paths, no writes

# Real run, full backfill
node apps/web/scripts/knowledge-vault-backfill.mjs

# Audit only — answer "what's mirrored vs cloud?"
cat ~/Documents/osborn-vault/.knowledge-manifest.json | jq '.stats'

# After next sync-queue tick (5min), manifest.updated_at moves forward
# and any drift gets repaired
```

---

## 7. Operational concerns

### 7.1 Mac mini setup

Already in place from Phase D:
- `OBSIDIAN_VAULT_PATH=~/Documents/osborn-vault`
- `SUPABASE_URL` + `SUPABASE_ANON_KEY` in `.env.local`
- launchd plist running `sync-queue.mjs` every 5 min

New additions:
- Optional env `KNOWLEDGE_MATERIALIZE_DAYS_BACK=90`
- Optional one-time bootstrap step: run
  `node scripts/knowledge-vault-backfill.mjs` once after merging this
  PR to fill the historical tail

### 7.2 Storage

- Markdown is tiny — 1000 articles ≈ 50 MB
- Attachments (`_attachments/<articleId>/`) are the real weight; backfill
  with `--with-images` may add 100s of MB
- Obsidian Sync 100GB plan (per Osborn 2026-05-10): plenty of headroom

### 7.3 Notion / Supabase rate limits

- Supabase free tier: ~60 req/sec sustained; backfill paginates 100 per
  query → 1000 rows in <20 queries, ~2s
- `--with-images` may run image downloads via `curl` and re-upload to
  Supabase Storage; concurrency capped at 4 to stay under limits

### 7.4 Obsidian Sync churn

- `shouldRewriteNote` skips byte-identical content → minimum churn
- Atomic rename means Obsidian Sync sees exactly one diff per real change
- Manifest itself dot-prefixed → not synced by Obsidian (it's a local
  cache; each device can rebuild it independently)

### 7.5 Failure modes

| Mode | Mitigation |
|---|---|
| Supabase down | Manifest unchanged; next cron tick retries |
| Vault path missing | Backfill aborts with clear error; sync-queue logs + skips this tick |
| File write fails (disk full) | Per-row catch logs `failed`, manifest excludes this id, summary surfaces count |
| Backfill interrupted (Ctrl-C) | Already-written files stay; manifest reflects partial progress; re-run resumes from skip-unchanged |
| Vault file changed locally (Phase F reverse-flow active) | `shouldRewriteNote` compares canonical bytes; if local-edit is just frontmatter `updated:`, it stays; if local edit is semantic, rewrite proceeds (cloud is canonical) |

---

## 8. Out of scope

- Decryption of encrypted markdown (none currently exists in `saved_urls`)
- Multi-vault layout (single vault per spec)
- Real-time push from cloud → vault (5-min cron is acceptable; instant
  flow exists for new clips via `articles_queue`)
- Vault → cloud reverse sync (that's Phase F vault-watcher, already
  shipped behind feature flag)
- Per-article encryption-at-rest (separate concern)
- Bulk delete (cloud delete → vault delete) — explicitly NOT
  implemented in this PR. We never delete from the vault; Obsidian is
  the durable persistence layer and the user can purge manually.

---

## 9. Rollback

`git revert <merge>` — pure additive change:
- New file: `scripts/knowledge-vault-backfill.mjs`
- New function: `materializeKnowledge()` in `sync-queue.mjs`
- New helper: `buildKnowledgeNote()` in `materializers.js`
- New file: `lib/local/vault-manifest.js`

Reverting removes the backfill tool + stops the materialization loop;
nothing in cloud changes. Vault files written so far stay (Obsidian
keeps them). The user can re-run after the revert if they want.
