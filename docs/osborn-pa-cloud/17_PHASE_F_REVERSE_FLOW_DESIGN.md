# 17 Phase F — Obsidian Reverse Flow (Design)

**Version:** 0.1.0-draft
**Date:** 2026-05-10
**Status:** Design draft — open questions in §6 must be answered before implementation
**Author:** OSBORN PA Architecture
**References:** 16 §3.1 L3 layer, 16 §6.4, ADR-009

---

## 0. TL;DR

Today knowledge / goals / schedule flow **one-way**: humaner.me → Supabase → Mac mini cron (`sync-queue.mjs`) → `~/Documents/osborn-vault/*.md`. The reverse direction — edit the Markdown in Obsidian on Mac Pro / iPad / iPhone and have changes flow back to Supabase — does not exist yet.

Phase F closes that loop, with **strict safety**:
- Only whitelisted frontmatter fields can be written back (no full-doc overwrite).
- Conflict resolution prefers the cloud unless an explicit local override is set.
- A diff preview ships to a review queue before any mutation lands — no silent overwrites.

---

## 1. Why Now

Phase A-E gave us a robust forward sync. Two real workflows surface daily that need the reverse:

1. **Reading review on iPad** — Osborn marks an article `status: archived` in frontmatter while reading. Currently this change is invisible to humaner.me and gets overwritten next time the article is re-materialised.
2. **Goal note taking** — Osborn writes longform thinking in the `## Notes` section of a goal `.md` on Mac Pro. That text is canonical knowledge but never makes it back to Supabase / the web UI.

These are not collaboration scenarios (single user). They are **same user, different surface** scenarios.

---

## 2. Boundaries

### In scope (v0)

- Watch a configured vault root (`~/Documents/osborn-vault/` by default).
- Detect file modifications via filesystem events (chokidar / native FSEvents).
- Parse YAML frontmatter (already standard per 16 §4.3).
- Diff against a locally cached last-seen frontmatter snapshot.
- Send diff to a new `POST /api/sync/upsert-from-vault` endpoint.
- Server: validate auth, whitelist fields, detect remote-newer conflict, write to Supabase canonical, NOT push to Notion (Notion mirror is downstream of Supabase per ADR-015).
- Conflict: 409 with `{ remote_updated_at, your_updated_at, remote_field_values }`. Watcher buffers locally.

### Out of scope (v0)

- Body-text round trips beyond the explicit `notes` field. The body of a knowledge article is treated as cache and is **not** written back. (Phase F-2 may revisit if Osborn confirms it's safe.)
- Multi-vault support.
- Real-time bi-directional sync. Reverse flow is eventual, batched, and explicit.
- Conflict resolution UI on the web (v0 ships only the API; UI is Phase F-2).
- Mobile Obsidian → reverse flow. Mobile clients edit through humaner.me PWA / forward flow; reverse flow runs on Mac only because the watcher daemon needs a process.

---

## 3. Where the Watcher Runs

Three viable hosts; recommendation = **Mac mini cron** (option B).

| Host | Pros | Cons |
|---|---|---|
| A. osborn-brain (Tauri desktop) | Same release as the LLM-Wiki app; explicit user control via Tray UI | Only runs when Osborn opens the app; misses background changes on iPad/iCloud-driven syncs |
| **B. Mac mini cron (recommended)** | Always-on; same host as `sync-queue.mjs`; lives where the vault is canonical | Requires a separate node process — minor ops; not visible in Tauri UI |
| C. Standalone CLI on Mac Pro | Lowest infra | User must remember to start it; not always-on |

**Decision (draft)**: Mac mini hosts the watcher as a persistent `node scripts/vault-watcher.mjs` started by launchd (alongside the existing `sync-queue.mjs` cron). Mac Pro / iPad / iPhone edits flow via Obsidian Sync into the Mac mini vault, where the watcher picks them up.

---

## 4. Whitelist (Draft — Osborn must confirm)

Only these frontmatter fields are writeable from Obsidian. Everything else is silently dropped by the server with a warning logged.

### Knowledge (`saved_urls`)

| Field | Type | Notes |
|---|---|---|
| `status` | enum: `unread / read / archived` | Maps to `read_at` / `archived_at` timestamps server-side |
| `starred` | bool | Maps to `starred_at` timestamp |
| `tags` | string[] | Replaced wholesale, not merged |

### Goal (`goals`)

| Field | Type | Notes |
|---|---|---|
| `status` | enum: `todo / in_progress / done / archived / blocked / deferred / cancelled` | |
| `done` | bool | Derived from `status` if missing |
| `archived` | bool | |
| `notes` | text (the `## Notes` body section, not frontmatter) | Replaces `goals.notes` column |

### Schedule (`calendar_events`)

| Field | Type | Notes |
|---|---|---|
| `done` | bool | |
| `notes` | text (body section) | Replaces `calendar_events.notes` column |
| `category` | enum: `Work / Event / Family` | |

### Explicitly NOT writeable (forward-flow only)

- `id`, `created_at`, `updated_at`, `obsidian_path`, `canonical_path`
- `title`, `summary`, `content`, `source`, `url` — these are authored on the web; renaming a file in Obsidian must not rename the canonical record.
- `start_at`, `end_at`, `date` — time placement happens on the web; Obsidian is not a calendar app.

---

## 5. Conflict Strategy (Draft)

**Rule**: server's `updated_at` is the truth. If incoming watcher payload's `last_seen_updated_at` is older than the row's current `updated_at`, server returns 409 with both values + the field-level diff. Watcher buffers locally in a dead-letter file and shows a desktop notification.

**Manual resolution v0**: Osborn opens the queued conflict file on Mac mini, manually picks a side, replays. Web conflict UI ships in Phase F-2.

**Exception — `notes` field LWW**: Notes are the most-edited and least-dangerous field. If only `notes` differs, do a 3-way merge attempt; if merge is clean, accept; otherwise queue conflict.

---

## 6. Open Questions (Osborn — please answer)

1. **Whitelist**: Approve the §4 lists, or expand/restrict?
2. **Watcher host**: Confirm Mac mini cron (option B), or prefer osborn-brain Tauri (option A)?
3. **Conflict default**: Server-wins as v0 default OK? Or prefer "always queue both sides for manual review"?
4. **Notes 3-way merge**: Accept the soft exception, or treat notes like every other field (queue conflict)?
5. **Activation gating**: Phase F should require a feature flag like `FEATURE_PHASE_F_VAULT_REVERSE=enabled`. Default OFF in prod even after merge. Agree?

Once 1-5 are answered, the follow-up PR will ship:
- `apps/web/scripts/vault-watcher.mjs` (chokidar + diff + POST)
- `apps/web/app/api/sync/upsert-from-vault/route.js` (real implementation, replacing the v0 stub)
- launchd plist + runbook
- Vitest cases for the API route + frontmatter diff
- CHANGELOG entry

---

## 7. v0 Stub Contract

The accompanying PR ships a **read-only stub** of the API endpoint that:
- Returns `501 Not Implemented` when `FEATURE_PHASE_F_VAULT_REVERSE != "enabled"`.
- Accepts and logs payloads when the flag is on, but does NOT write to Supabase.
- Lets us start exercising the wire format from `vault-watcher.mjs` in dev without risk to production data.

The stub is intentionally inert until §6 questions are answered and the implementation PR replaces it.

---

## 8. Risk Register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Watcher fires on its own write (loop) | High | High | Watcher tags each write with `_lastWriteEpoch` in cache; skips events within 2s of self-write |
| User renames a file in Obsidian | Medium | Medium | Detect via inode + frontmatter `id` match; never create a new canonical row on rename |
| Mass change (Find & Replace across vault) | Low | High | Rate limit: max 50 mutations / 60s per entity type; excess goes to manual review |
| iCloud / Obsidian Sync conflict file (`*-1.md`, `*-conflict.md`) | Medium | Low | Skip files matching `-\d+\.md$` or `-conflict.md$` patterns |
| Frontmatter corruption | Low | Medium | Parser failure → log + skip; never mutate when parse fails |

---

**Reviewer instructions**: Read §4-6 carefully. Answer the five Open Questions in §6. After that, this doc becomes v0.2 "approved" and we ship the implementation PR.
