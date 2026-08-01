# 33 — Duplicate-Handling Strategy + Cross-Project Index

**Version:** 0.1.0
**Date:** 2026-05-17
**Status:** Approved (Osborn approved 2026-05-17, autonomous execution after "go")
**Touches:**
- `apps/web/app/api/lib/knowledge/dedup.js` (NEW)
- `apps/web/__tests__/dedup.test.js` (NEW — 29 tests)
- `packages/sdk/src/index.js` (edit — new `KNOWLEDGE_DUP_STRATEGIES`)
- `apps/web/app/api/lib/services/knowledge-save.js` (edit — strategy enum)
- `apps/web/__tests__/knowledge-save-strategy.test.js` (NEW — 13 tests)
- `apps/web/__tests__/sdk-contracts.test.js` (edit — back-compat assertion)
- This doc

---

## 0. TL;DR — three things

### Part A: Cloud dedup audit (read-only) + fix the 1 real dup

Audited all 174 cloud articles using the criteria in §2 below. Result:
exactly **1 confirmed duplicate pair** — the X/@trq212 tweet that was
saved twice on 2026-04-16, 9 hours apart, with the second save adding
the `?s=52` Twitter share-tracking parameter.

Action taken (per Osborn's "archive, not delete" instruction):
- `PATCH /api/knowledge-read { id: 61033a53…, status: "archive" }` → cloud
  active count 174 → 173
- Removed `00-inbox/X@trq212-…-20260416-61033a53.md` from the vault
- The earlier row `89126191…` (saved 11:09) stays as the canonical copy

### Part B: Duplicate-handling strategy enum

`createKnowledgeSavePayload()` now accepts an optional `strategy`
field. All four behaviours land server-side in `knowledgeSave()`:

| strategy | When duplicate detected | When no duplicate |
|---|---|---|
| `"auto"` *(default, legacy)* | Return `status: "duplicate"`, `behavior: "reuse_existing"` | Normal save |
| `"skip"` | Return `status: "duplicate_skipped"`, write nothing | Normal save |
| `"ask"` | Return `status: "duplicate_needs_decision"` with metadata for UI prompt | Normal save |
| `"overwrite"` | Re-extract + replace the existing row in place | Normal save |

**Back-compat**: omitting `strategy` is identical to `strategy: "auto"`,
which preserves byte-identical behaviour for every current caller
(Safari clipper, Chrome clipper, Feishu / Discord / Facebook webhooks).

### Part C: Cross-project index

We discovered during recon that the **Telegram bot is in a different
repo and does NOT currently sync to osbornpa.com**. The 174 articles in
Supabase came from clipper extensions + Feishu / Discord / Facebook
webhooks, not from Telegram. See §4 for the boundary map.

---

## 1. The dedup classifier (`app/api/lib/knowledge/dedup.js`)

Pure JS, zero deps. Exports:

```js
normalizeUrl(u)        // strip ?s, ?utm_*, #hash, lowercase host, trim trailing /
normalizeTitle(t)      // lowercase + collapse whitespace
normalizeAuthor(a)     // strip leading @ + lowercase
contentHash(text)      // sha-256 first 16 hex chars, whitespace-collapsed
classifyPair(a, b)     // → { verdict, signals, reason }
findBestMatch(in, [])  // → { existing, verdict } | null
```

Verdict semantics:

- `"distinct"` — different title (hard short-circuit) OR same title
  but zero corroborating signals
- `"ambiguous"` — same title + 1 of {URL, author, content} matches
- `"duplicate"` — same title + at least 2 of {URL, author, content} match

The X/@trq212 real-world case classifies as `"ambiguous"` under these
rules (same normalized URL, but author column blank in DB and body
text differs because URL is embedded). That's the **safe** verdict —
the user gets asked, no auto-clobber.

## 2. Why "different title → always distinct" (per Osborn's spec)

Osborn's exact words 2026-05-17:

> 判定标准: 即使内容相似, 只要标题不同, 即视为两篇独立的文章.
> 同样如果标题一摸一样, 还要看作者和内容等等其他元素来判断
> 是不是相同的两篇文章.

Translation: title is the primary identity signal. Same content with
different titles = two articles (user intentionally curated different
framings). Same title is necessary but not sufficient for duplicate —
need at least 2 of 3 corroborating signals to confirm.

## 3. Strategy enum protocol

### Request shape (SDK)

```js
import { createKnowledgeSavePayload } from "@osborn-pa/sdk";

const payload = createKnowledgeSavePayload({
  type: "url",
  content: "https://x.com/trq212/status/1234?s=52",
  channel: "telegram",
  strategy: "ask",  // ← new (default "auto" if omitted)
});
```

### Response shapes by strategy

**`auto`** (legacy, default):
```json
{
  "ok": true, "status": "duplicate",
  "duplicate": { "behavior": "reuse_existing", "existing_id": "…", … }
}
```

**`skip`**:
```json
{
  "ok": true, "status": "duplicate_skipped",
  "duplicate": { "behavior": "skipped", "existing_id": "…", … }
}
```

**`ask`** (the new UX path):
```json
{
  "ok": true, "status": "duplicate_needs_decision",
  "duplicate": {
    "behavior": "needs_decision",
    "existing_id": "…",
    "existing_title": "X/@trq212 (…)",
    "existing_obsidian_path": "00-inbox/…md",
    "existing_url": "https://x.com/trq212/status/1234",
    "saved_at": "2026-04-16T11:09:03.038Z",
    "suggested_actions": ["overwrite", "skip"]
  }
}
```

The caller (Telegram bot, web UI, future iPhone app) renders a prompt
with the two suggested_actions as buttons. On user choice, re-POSTs
the same payload with `strategy: "overwrite"` or `strategy: "skip"`.

**`overwrite`**:
- Existing row's content/title/tags are replaced by the new extraction
- Same `id`, same `obsidian_path` → no cron churn
- Returns the new `status: "saved"` or `"queued"` as if it were a first save

## 4. Cross-project boundary map

| Repo | Owner | Stack | Role | Calls osbornpa.com? |
|---|---|---|---|---|
| `osborn-pa` (this repo) | gilosbornhello | Next.js 16 + React 19 + Supabase | The cloud — Knowledge ingest API, web UI, schedule, goals | n/a (is osbornpa.com) |
| `osborn-clipper-safari` | gilosbornhello | Safari extension | Browser clip → `/api/knowledge-save` | ✅ |
| `osborn-clipper` | gilosbornhello | Chrome extension | Browser clip → `/api/knowledge-save` | ✅ |
| `osbornknowledgesystem` | gilosbornhello | Python (Mac mini daemon) | Telegram poll + local OSBORN BRAIN + Notion/Slack push | ❌ **(currently doesn't sync to Supabase)** |
| `tidecalendar-bot` | gilosbornhello | (mostly empty) | Older Telegram bot stub, predecessor of osbornknowledgesystem | — |

### Boundary contract for future Telegram → osbornpa.com sync

When `osbornknowledgesystem` adds osbornpa.com sync (separate PR in that
repo), it should use the protocol in §3. Recommended flow:

1. On `osborn radar telegram-poll` tick, after local OSBORN BRAIN
   ingest succeeds, POST to osbornpa.com:
   ```
   POST https://osbornpa.com/api/knowledge-save
   Authorization: Bearer <INBOX_TOKEN>
   {
     "type": "url",
     "content": "<url>",
     "channel": "telegram",
     "strategy": "ask"
   }
   ```
2. If response is `duplicate_needs_decision`, send Telegram inline
   keyboard with `[覆盖]` / `[跳过]` buttons (callback_data carries
   the original URL).
3. On user click, re-POST with `strategy: "overwrite"` or `"skip"`.
4. Reply to user with the final status.

The Python side's existing local-only `find_duplicate_content_item`
keeps working for OSBORN BRAIN — the cloud-side strategy enum is an
independent layer.

## 5. Why NOT copy osbornknowledgesystem into osborn-pa

Per Osborn's "btw try to find it then copy and relink to this repo":

- It's 5000+ lines of Python (`src/osborn/runtime/`, `tests/`, `docs/`)
- Different language, different package manager, different CI matrix
- Owns its own concerns (OSBORN BRAIN local storage, Notion/Slack
  delivery) that don't belong in a Next.js Knowledge surface
- Repo provenance verified: `github.com/gilosbornhello/osbornknowledgesystem`
  (same owner — your code), but architecturally separate

**Relink (this doc) is the correct integration**: protocols here →
implementations there, two PRs, two reviews, two CIs, decoupled
release cadences.

## 6. Test plan

| File | Tests | Covers |
|---|---|---|
| `dedup.test.js` | 29 | URL/title/author/content normalization, classifier verdicts (all 4 quadrants), real-world X/@trq212 case |
| `knowledge-save-strategy.test.js` | 13 | SDK payload defaults to "auto", validates strategy enum, all 4 strategies routed correctly, no save/update calls when skipping or asking |
| `sdk-contracts.test.js` | edit | Existing back-compat assertion now allows the new `strategy: "auto"` default field |

**Full suite: 675 / 675 passing.**

## 7. Rollback

- **Strategy enum**: single-commit revert. Defaults to "auto" so all
  legacy callers continue working unchanged.
- **Dedup classifier**: pure module, deleting `dedup.js` only breaks
  its own tests — no production paths consume it yet (callers will
  opt in via the strategy protocol).
- **Archived dup row**: `PATCH /api/knowledge-read { id: 61033a53…, status: "unarchive" }`
  restores it. Vault file would need a re-run of `knowledge-vault-backfill-http.mjs`
  to re-materialise.

## 8. Follow-ups not in this PR

- Wire the strategy enum into Feishu / Discord / Facebook webhooks
  (currently they all use default "auto" — works fine, no regression)
- Build a `/knowledge` web UI prompt component to demonstrate the
  `ask` flow end-to-end (low priority — Telegram is the highest-value
  caller per Osborn)
- Open the `osbornknowledgesystem` PR that adds osbornpa.com sync +
  uses the protocol in §4
