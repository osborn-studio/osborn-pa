# 32 — HTTP-Mode Knowledge Vault Backfill

**Version:** 0.1.0
**Date:** 2026-05-17
**Status:** Approved (Osborn approved 2026-05-17 after Mac mini field run)
**Touches:**
- `apps/web/scripts/knowledge-vault-backfill-http.mjs` (NEW)
- `ops/bin/osborn-knowledge-vault-sync.sh` (NEW)
- `ops/launchd/com.osborn.knowledge-vault-sync.plist` (NEW)
- `apps/web/__tests__/knowledge-vault-backfill-http.test.js` (NEW)
- `docs/osborn-pa-cloud/15_CHANGELOG.md` (entry)

---

## 0. TL;DR

`scripts/knowledge-vault-backfill.mjs` (the original, shipped in PR #11)
needs **direct Supabase credentials** (`SUPABASE_URL` +
`SUPABASE_ANON_KEY`) to work. That's the right design for a CI/server
context with first-party access, but it fails in three real situations:

1. **Stale local `.env.local`** — anon key was rotated and the local
   copy hasn't caught up
2. **Operator wants vault backfill on a machine that intentionally has
   no Supabase creds** (e.g. a personal MacBook)
3. **Supabase key format changes** — `sb_publishable_…` (post-2024) vs
   legacy JWT-style; @supabase/supabase-js client versions disagree

This PR ships a second backfill path that uses **only** `APP_URL` +
`INBOX_TOKEN` — the same two values the browser "全部载入" button
already uses to hit `/api/knowledge-list` + `/api/knowledge-content`.

The original Supabase-mode script keeps working, untouched. Both paths
produce byte-identical output (same `buildKnowledgeNote(row, { vault: 'dedicated' })`
call) into the same target directory, so they're interchangeable
operationally.

---

## 1. Why HTTP not direct-DB

| Vector | Direct-Supabase (`knowledge-vault-backfill.mjs`) | HTTP (`knowledge-vault-backfill-http.mjs`) |
|---|---|---|
| Creds needed | `SUPABASE_URL`, `SUPABASE_ANON_KEY` | `APP_URL`, `INBOX_TOKEN` |
| Reads | `saved_urls` table direct | Same data via `/api/knowledge-list` + `/api/knowledge-content` |
| Coupling | Tied to Supabase client version + key format | Decoupled — only depends on the public app HTTP contract |
| Use it when | Mac mini sync-queue cron, CI, server-side jobs | Operator backfill, second-device sync, machines without Supabase creds |
| Performance | Slightly faster (1 RTT per page, no per-article lookup needed for fields that paginate already returns) | Slightly slower (1 RTT per page + 1 RTT per article body) — but with concurrency=6 still ~26s for 174 articles |

## 2. Path policy

Identical to the original script's `dedicated` mode (design doc 29 § 4):

- DB-provided `obsidian_path` is **stripped of `05-knowledge/` prefix**
  (e.g. `05-knowledge/foo.md` → `foo.md`)
- Other prefixes are preserved (`00-inbox/foo.md` stays as
  `00-inbox/foo.md`)
- When DB has no `obsidian_path`, the script falls back to
  `<slug>-<shortid>.md` (no prefix)

## 3. Collision handling (NEW capability not in original script)

During the 2026-05-17 field run we discovered the cloud has 1 pair of
articles with identical `obsidian_path` (same URL re-saved 9 hours
apart, both stamped with the same Twitter post ID). Without
disambiguation, the second write silently overwrites the first.

The new script tracks an in-memory `Set<canonical_path>` during the
work pass and, when it sees a path already taken this run, appends
`-<first-8-of-uuid>` before the `.md` extension. The summary block
prints `collisions: N` so operators can audit the rename count.

Example:
```
collide   : 00-inbox/X@trq212-(2044548257058328723)-20260416.md
          → 00-inbox/X@trq212-(2044548257058328723)-20260416-61033a53.md
```

This is **only an in-flight rename inside this run**; the underlying
cloud row is not modified. Idempotent re-runs produce the same renamed
file deterministically because `id.slice(0, 8)` is stable per article.

## 4. Idempotency

After each `buildKnowledgeNote()`, the script:
1. Reads the existing file at the target path (if any)
2. Compares SHA-256 hashes (first 16 hex chars) of existing vs new content
3. Skips the write if hashes match

The `written` and `skipped` counts in the summary are exact. The first
run on 174 articles wrote 174 / skipped 0 / errored 0; the immediate
re-run wrote 0 / skipped 174 / errored 0.

## 5. Flags

| Flag | Default | Effect |
|---|---|---|
| `--vault=<dir>` | — (required) | Target Obsidian Vault root |
| `--dry-run` | off | Print "would write" lines, touch nothing |
| `--limit=<N>` | unlimited | Process at most N articles (most-recent first) |
| `--concurrency=<N>` | 4 | Parallel content fetches |
| `--app-url=<url>` | from `.env.local` `APP_URL` | Override base URL |
| `--quiet` | off | Suppress per-article log lines, keep summary |

## 6. Mac mini cron install (one-time)

The repo now ships a wrapper + launchd plist as installable templates:

```bash
# 1. Wrapper (edit REPO / VAULT / NODE at top if your paths differ)
cp ops/bin/osborn-knowledge-vault-sync.sh ~/bin/
chmod +x ~/bin/osborn-knowledge-vault-sync.sh

# 2. Launchd job
cp ops/launchd/com.osborn.knowledge-vault-sync.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.osborn.knowledge-vault-sync.plist

# 3. Verify
launchctl list | grep osborn.knowledge-vault-sync
tail -f ~/Library/Logs/osborn-knowledge-vault.log
```

Schedule = every 5 minutes (`StartInterval=300`). The wrapper exits 0
silently when the external vault drive isn't mounted, so launchd
doesn't enter exponential backoff.

### Uninstall

```bash
launchctl unload ~/Library/LaunchAgents/com.osborn.knowledge-vault-sync.plist
rm ~/Library/LaunchAgents/com.osborn.knowledge-vault-sync.plist
rm ~/bin/osborn-knowledge-vault-sync.sh
```

## 7. Why a separate plist (not reusing sync-queue's)

`sync-queue.mjs`'s `materializeKnowledge()` is the canonical path
described in design doc 23 / 29 and remains the long-term home for
incremental sync. This new plist exists because:

1. Sync-queue.mjs uses Supabase-direct (same blocker as the original
   backfill script when keys are stale)
2. Knowledge sync benefits from independent throttling/observability —
   it shouldn't be coupled to the goals + schedule materializers
3. Operators on personal Macs may want knowledge sync without standing
   up the full sync-queue infra

Both can run side-by-side without conflict — they write the same files
with the same hash-based idempotency check.

## 8. Test plan

`__tests__/knowledge-vault-backfill-http.test.js` (structural):

- Script imports `buildKnowledgeNote` from materializers
- Script passes `{ vault: 'dedicated' }` (not the default shared mode)
- `--vault=<dir>` is required (script exits 2 without it)
- Collision-dedupe path appends `-<shortid>` suffix
- Idempotent skip path compares hashes
- `APP_URL` + `INBOX_TOKEN` are the only required env vars

## 9. Rollback

Single-file deletion of `scripts/knowledge-vault-backfill-http.mjs`
returns the operator to the Supabase-only path. The two ops templates
are inert if not copied into `~/`.
