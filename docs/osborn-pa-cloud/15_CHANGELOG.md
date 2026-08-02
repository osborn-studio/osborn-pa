# 15 Changelog

## 2026-08-02 (OSBORN PA closeout source wave)

- Restacked and merged Knowledge Layer M1-M5 plus workspace UI, then retired the
  nine stale stacked PRs in favor of one current-history delivery.
- Enforced owner-only privileged sessions and made agent sync and voice-diary
  persistence fail honestly.
- Added shared Beijing-time horizon rollover, reusable Morning Focus priorities,
  a versioned Life OS command path for web/Telegram/Feishu, canonical tasks and
  links, and bidirectional goal/event completion.
- Completed Calendar Skill day/3-day/week/month modes, task panel, duration
  resize, direct Goal/Calendar journeys, and goal lifecycle review recording.
- Completed authenticated local desktop/mobile QA. Fixed the Today knowledge
  briefing's nested-button hydration error and mobile intrinsic-width overflow.
- Rebaselined `10_TASK_BREAKDOWN.md`; existing materialization, Markdown,
  Brain/MCP, Review Center, direct routes, and link work are no longer listed as
  unimplemented.
- Applied production migrations 0020-0025 and verified the Supabase ledger,
  Knowledge/workspace schema, ownership columns, RLS, policies, and vector
  extension.
- Merged the Life OS source in PR #79 at `134cbfb`, then closed the PA-10
  production finding in PR #80 at `82b6d44`: Energy and Reviews now require the
  private integration token or owner session, and the Review client no longer
  sends the public capture token.
- Deployed production `dpl_J8Zte8W9h5ppB7RefwLBSaS2Nkq4` from synchronized
  `main`; `humaner.me`, `osbornpa.com`, and `www.osbornpa.com` are Ready.
- Completed owner-session API checks and 12/12 real-browser checks across
  Calendar, Goal, Today, Morning, Knowledge, and Review at desktop/mobile sizes.
  PA-1 through PA-10 are closed under the 2026-08-02 audit scope.

## 2026-07-14 (Knowledge-to-Action vertical slice)

- Kept `/api/knowledge-save` as the canonical ingest entrypoint and extended
  its compatible `saved`, `queued`, and `duplicate` responses with stable
  canonical, provenance, materialization, and review metadata.
- Added IMA as a thin external capture adapter. Dedupe is keyed by canonical
  PA Cloud identity, not by local Obsidian state or client path policy.
- Added knowledge lifecycle fields, Review Queue, activity events, action links,
  review sessions, and generated journal storage through additive migration
  `0017-knowledge-action-loop.sql`.
- Added idempotent decisions for corpus, goal, calendar, Strategic Radar, and
  archive targets, with execution and knowledge review lanes kept visually
  separate inside one `/review` entry.
- Added Personal Timeline, editable AI-generated Journal, and privacy-safe
  capture-to-action metrics. Journal is a narrative view and does not own review
  decisions.
- Kept RLS enforcement operational: authenticated browser calls resolve their
  Supabase session, trusted integrations resolve a private server token, and a
  server-only service-role client performs the explicitly user-scoped writes.
  The new UI does not send `NEXT_PUBLIC_INBOX_TOKEN` to these endpoints.
- Extended Obsidian Markdown with canonical ID, external provenance, corpus
  state, action state, and review timing while preserving the existing
  `source_path` representation.
- Verified the complete web test suite and production build locally. Real IMA
  double-import verification remains a non-production Mac mini deployment gate
  because this MacBook does not hold its endpoint or credentials.

Rollback is code-first and non-destructive: revert the feature commits, stop
the importer, and retain additive audit tables. PA Cloud remains canonical;
deleting a materialized Obsidian note never deletes the cloud record.
## 2026-06-20 (Phase F hardening — owner/user scoping + updated_at bump)

Closes the "Known follow-up" flagged when the Phase F stack landed (see
the entry below). The reverse-flow upsert route is still inert (flag OFF),
but is now safe to enable once multi-tenancy goes live:

- `apps/web/app/api/sync/upsert-from-vault/route.js` now resolves the
  effective user via `resolveUserIdOrOwner` and, **when
  `MULTI_TENANT_READS` is on**, scopes BOTH the row fetch and the update
  by `user_id`. A vault POST can no longer read or overwrite another
  tenant's row just by knowing its `id` (the route uses the anon key).
  When the flag is on but no user resolves (e.g. `OWNER_USER_ID` unset),
  the route returns `403` and never touches the DB.
- While `MULTI_TENANT_READS` is off (today), behaviour is byte-identical
  to before — no `user_id` predicate is added, because the column does
  not exist until migration `0011` (Phase 3/4) runs. Mirrors the existing
  `buildScope` flag pattern.
- The write now bumps `updated_at` so the next vault sync's conflict
  check observes the change (a stale `updated_at` would otherwise mask
  it). The bump is intentionally excluded from the reported
  `applied_fields` (those stay user-semantic).
- Tests: `vault-reverse-flow-route.test.js` grew from 14 → 18 cases
  (single-tenant non-scoping, multi-tenant read+write scoping, the 403
  guard, and the `updated_at` bump). Full suite green (862 tests).

The flag remains **OFF**. This change only makes enabling it safe later.

## 2026-06-20 (Phase F vault reverse-flow stack landed — INERT, flag OFF)

Merged the Phase F vault → cloud reverse-sync stack (former PRs #2 + #3,
collapsed) onto main in a **dormant** state. Nothing activates in prod:

- `apps/web/app/api/sync/upsert-from-vault/route.js` is gated behind
  `FEATURE_PHASE_F_VAULT_REVERSE === 'enabled'`; the env var is unset, so
  every call returns `501 Not Implemented`. The flag is **not** flipped.
- `apps/web/scripts/vault-watcher.mjs` (chokidar watcher) is a manual CLI
  script — it is never imported by the Next app and does not auto-start.
  Its companion `vault-watcher.plist` ships as a template with
  `/ABSOLUTE/PATH/TO/...` and `/Users/REPLACE_ME/...` placeholders and is
  **not** installed in `~/Library/LaunchAgents`, so nothing schedules it.
  Even if run by hand, every POST hits the 501-gated route above, so no
  writes occur until the flag is enabled (defense in depth).
- Pure helpers in `apps/web/lib/local/vault-reverse-flow.js` (whitelist /
  field mapping / 3-way notes merge) are importable but unreferenced by
  any live path.
- New deps: `chokidar`, `gray-matter`, `diff3`.

**Known follow-up before the flag is ever enabled:** ~~the upsert route
writes by `id` with the anon key and does **not** scope by `user_id` —
must add owner scoping + an `updated_at` bump once `MULTI_TENANT_READS`
is live.~~ **RESOLVED** — see the "Phase F hardening" entry above. Owner
scoping + the `updated_at` bump landed; the flag is still OFF. (Safe to
merge now precisely because it is inert.)

## 2026-06-20 (Fix — cloud-back 要事矩阵 + milestones so domains stop diverging)

### Why

After adding the `osbornpa.com` domain, the **要事矩阵** (ProjectPriorityMatrix
items) and **milestones** showed different content on osbornpa.com vs
humaner.me. Root cause: those two surfaces stored their data **only in
browser localStorage**, which is scoped per-origin — so each domain (and
each browser) had its own separate copy. Everything else (goals / schedule
/ knowledge) is Supabase-backed and was always identical.

### What ships

| File | Purpose |
|---|---|
| `apps/web/scripts/migrations/0012-app-state.sql` (NEW) | Generic `app_state(user_id, key, value jsonb)` per-user cloud state table |
| `apps/web/app/api/app-state/route.js` (NEW) | GET/PUT, key-allowlisted (`project-priority-v2`, `milestones`), user-scoped via the resolve-user foundation |
| `apps/web/lib/app-state-sync.js` (NEW) | Client helper: cloud read/write + **safe one-time per-browser consolidation** of legacy localStorage |
| `apps/web/components/ProjectPriorityMatrix.jsx` + `MilestoneView.jsx` | Items now load/save via the cloud helper |
| `apps/web/__tests__/app-state-sync.test.js` + `app-state-route.test.js` | 17 tests incl. the no-loss migration cases |

### Migration safety (no data loss)

- **localStorage is never deleted** — it stays as a write-through cache + offline fallback.
- First load per browser **unions** that browser's local items into the cloud (by `id`), so humaner.me's accumulated set **and** osbornpa.com's set both survive, regardless of load order.
- A per-browser flag stops later loads from resurrecting deleted items; after consolidation the cloud is the single source of truth for every domain + device.

### Operator steps
1. Apply migration 0012 (Supabase dashboard SQL).
2. Deploy.
3. Open humaner.me once **and** osbornpa.com once in your daily browser → each browser's items auto-consolidate into Supabase; from then on both domains show the union.

### Tests
- +17 assertions; full suite **796 / 796**; local `next build` green.

---


## 2026-06-20 (Feature — daily Supabase JSON backup to external SSD)

### Why

The Supabase project is on the **Free plan, which includes no automatic
database backups** (confirmed in dashboard). Knowledge (`saved_urls`) is
mirrored to the Obsidian vault, but **goals + calendar_events live only
in Supabase** — a DB loss would lose them. This adds a real, restorable,
off-Supabase copy.

### What ships

| File | Purpose |
|---|---|
| `apps/web/scripts/db-export.mjs` (NEW) | Dumps `goals` + `calendar_events` + `saved_urls` to timestamped JSON via Supabase REST (anon key; RLS off). Manifest with per-table row counts + sha256. Retention prunes snapshots older than `--keep` (default 30). |
| `ops/bin/osborn-db-export.sh` (NEW) | Mac mini wrapper — volume-aware (skips cleanly if SSD unmounted), log-rotating. |
| `ops/launchd/com.osborn.db-export.plist` (NEW) | LaunchAgent — daily 03:00 (just after the 02:00 vault sync). |
| `apps/web/__tests__/db-export.test.js` (NEW) | 12 structural guards. |

### Output

```
/Volumes/AIMATE_WORK/osborn-pa-backups/<YYYY-MM-DD>/{goals,calendar_events,saved_urls,manifest}.json
```

First run: 335 goals + 268 events + 215 articles = 818 rows, ~3.4 MB.

### Related domain-migration items (2026-06-20)

- `APP_URL` env (Vercel prod/preview/dev + Mac mini .env.local) → `https://osbornpa.com`
- Telegram bot `humaner_app_url` secret → `https://osbornpa.com` (cloud-sync still dormant; no `humaner_inbox_token`)
- iCal subscription URLs need no change — generated from `window.location.origin`
- humaner.me kept live as a domain fallback (both domains → same backend)

### Tests

- +12 assertions; full suite **779 / 779**.

---

## 2026-06-12 (Feature — Multi-tenant auth, Phase 3 foundation: API user-scoping rails, flag-dark)

### Why

Phase 1 (auth) + Phase 2 (data model + backfill) are live. Phase 3
("rewrite every route to scope by the authenticated user") is high
risk, so this PR ships the **machinery** while keeping the **risky
read-filter switch OFF** — mirroring the existing `LOCAL_FIRST_CANONICAL`
dark-launch pattern.

### What ships

| File | Change |
|---|---|
| `apps/web/app/api/lib/auth/resolve-user.js` (NEW) | `resolveUserId(request)` → session → `INBOX_TOKEN` → `CRON_SECRET` → null; token/cron map to `OWNER_USER_ID`. `resolveUserIdOrOwner` (never-null transition variant) + `buildScope()` |
| `apps/web/app/api/lib/services/canonical-goals.js` | `list/create/update` take an optional `scope`; writes stamp `user_id`; reads/updates filter by `user_id` only when `scopeReads` |
| `apps/web/app/api/notion-goals/route.js` + `app/api/life/goals/route.js` | resolve the user, pass `buildScope()` into canonical calls (proof-of-pattern vertical) |
| `apps/web/__tests__/resolve-user.test.js` (NEW) | 18 cases |
| `apps/web/__tests__/canonical-goals-scope.test.js` (NEW) | 6 cases |
| `docs/osborn-pa-cloud/37_MULTI_TENANT_AUTH.md` §9 | Phase 3 design + remaining work |

### Flags

- `OWNER_USER_ID` (Vercel prod/preview/dev) — owner's `auth.users` id;
  token/cron callers resolve to it.
- `MULTI_TENANT_READS` — **unset (off)**. While off: writes stamp
  `user_id` (identical to the column default), reads stay global, the
  per-request session lookup is skipped (no latency regression).

### Behaviour

With one user + flag off, production is **byte-identical** to before —
the deploy just carries the rails. Read-scoping + RLS flip on together
in a later coordinated step.

### Tests

- 24 new assertions; full suite **765 / 765** (was 741); local
  `next build` green.

---

## 2026-06-12 (Feature — Multi-tenant auth, Phase 1: Supabase Auth foundation)

### Why

humaner.me is migrating from a single shared-password gate to a
**multi-tenant SaaS** where every registered user has their own isolated
goals / schedule / knowledge. Auth = **Supabase Auth** (email + password,
email confirmation, password reset, change email/password in settings).

Full plan + phased rollout: `37_MULTI_TENANT_AUTH.md`. This entry covers
**Phase 1 only** (the auth foundation). Phases 2-4 (data isolation, API
scoping, integration migration) follow once the owner applies the DB
migration.

### What ships (Phase 1)

| File | Purpose |
|---|---|
| `apps/web/lib/supabase/client.js` (NEW) | Browser Supabase client (`createBrowserClient`) for all auth calls |
| `apps/web/lib/supabase/server.js` (NEW) | Server Supabase client (cookie-backed session) |
| `apps/web/lib/supabase/middleware.js` (NEW) | Session refresh + auth gate; validates via `getUser()` (JWT re-check) not `getSession()` |
| `apps/web/middleware.js` (rewrite) | Shared-password cookie gate → Supabase Auth gate |
| `apps/web/app/login/page.js` (rewrite) | Shared password → email + password (`signInWithPassword`) |
| `apps/web/app/register/page.js` (NEW) | Email + password registration (`signUp` + email confirmation) |
| `apps/web/app/auth/callback/route.js` (NEW) | Exchanges email-link `code` for a session (confirmation + recovery) |
| `apps/web/app/auth/reset/page.js` (NEW) | Two-stage password reset (request link → set new password) |
| `apps/web/app/settings/account/page.js` (NEW) | Change email / change password / sign out |
| `apps/web/app/auth-ui.js` (NEW) | Shared visual language for the auth pages |
| `apps/web/components/TideCalendar.jsx` (edit) | Settings dropdown now links to `/settings/account` |
| `apps/web/scripts/migrations/0011-multi-tenant.sql` (NEW) | Phase 2 migration — `user_id` + backfill + RLS (owner applies later) |
| `apps/web/__tests__/multi-tenant-auth.test.js` (NEW) | 24 structural guards |

### Env additions

`NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_ANON_KEY` (browser auth
client needs `NEXT_PUBLIC_` mirrors of the existing server vars). Added to
`.env.local`; **must also be added to Vercel before deploy.**

### Not deployed yet — deliberate

This lands on `feat/multi-tenant-auth` and is **NOT deployed to
production**. Flipping the Supabase gate live before the data migration
(Phase 2) + owner-account backfill would lock the owner out of his own
existing goals / schedule / 173 knowledge articles. Deploy sequence:
1. Owner sets up Supabase Auth dashboard config + Vercel env
2. Owner registers an account (creates `auth.users` row)
3. Owner applies `0011-multi-tenant.sql` with their user id (backfills
   existing data to their account)
4. Then deploy + verify

### Tests

- 24 new assertions in `multi-tenant-auth.test.js`
- Full suite: **741 / 741 passing** (was 717)
- Production build: clean (all 5 new/rewritten routes compile)

---

## 2026-05-28 (Recurring agenda delete scopes + never-end option)

- Calendar Agenda recurring creation now supports an explicit end mode:
  `结束日期` or `永不结束`.
- `永不结束` is bounded in the expanded-event MVP: generate up to 12 months,
  still capped by `RECURRENCE_LIMIT` 120.
- Generated occurrences now carry additive `notes` metadata under
  `osborn:schedule-recurrence`, including recurrence group id, frequency,
  start date, generated-until date, and occurrence date.
- Deleting a recurring agenda now follows the Google Calendar interaction:
  `仅此日程`, `此日程及后续`, or `整个重复系列`.
- Deletion matching prefers recurrence id and falls back to
  `title + timeStart + timeEnd + category` for older expanded duplicates.

## 2026-05-18 (Fix — outbox dead-entry dedupe + single-flight replay lock)

### Why

User screenshot showed an avalanche of `net::ERR_INSUFFICIENT_RESOURCES`
errors in browser console — Chrome's socket pool was exhausted by
30+ parallel PATCH attempts to the same record ID. Root cause: two
compounding bugs in `lib/local/outbox.js`.

### Bugs

1. **`outbox.enqueue` only deduped `pending` entries, not `dead`.**
   On flaky networks, editing the same record N times accumulated N
   dead rows. After weeks of intermittent failures, dozens of dead
   entries piled up for a single `ref_id`.
2. **`outbox.replay` had no concurrency guard.** The 5-min heartbeat,
   focus event, and bulk-retry triggers could each spawn parallel
   replay loops. Each loop is serial internally, but multiple
   concurrent loops together opened dozens of fetches → Chrome trips
   `ERR_INSUFFICIENT_RESOURCES` → some that survived overwhelmed
   Supabase's connection pool → 500s.

### Fixes

| File | Change |
|---|---|
| `lib/local/outbox.js` | `enqueue` now matches both `pending` and `dead` entries on dedupe; coalesces into existing row, resets to `pending` with attempts=0 (fresh budget for the new user intent) |
| `lib/local/outbox.js` | `replay` wraps the impl in a module-level single-flight promise; concurrent callers share the same in-flight cycle |
| `__tests__/outbox.test.js` | +5 tests: dead-entry merge happy path, 30-edits-→1-row avalanche guard, single-flight shared promise, single-flight releases after completion |
| `docs/osborn-pa-cloud/35_OUTBOX_DEDUPE_DEAD_AVALANCHE.md` (NEW) | Root cause + fix rationale + rollback |

### Verified post-fix

- Probing the avalanche IDs with `curl PATCH` directly returns clean
  `200`s — server was always healthy
- 30-edit simulation under continuous fetch failure produces **1 row,
  not 30** (previously: 30 rows)
- 4 concurrent `replay()` calls now share one in-flight promise and
  each entry is fetched exactly once

### Back-compat

Public API unchanged. All existing callers (DailyScheduleView,
WeekGridView, TideCalendar, knowledge page) work without changes.

### Tests

- 5 new assertions in `__tests__/outbox.test.js`
- Full suite: **684 / 684 passing** (was 679)

### Operator note

Users whose IndexedDB still contains the historical pile of duplicate
dead-letter entries should run the deduped-cleanup snippet (provided
in the previous session turn) once. Going forward, the fixes in this
PR prevent the duplicate accumulation from recurring.

---

## 2026-05-18 (Fix — outbox replay heartbeat 30 s → 5 min)

### Why

Osborn was actively editing the calendar (changing "回家" agenda
category) when two PATCH requests hit `Failed to fetch` and landed in
the outbox dead-letter. While investigating, his diagnosis was: "the
system auto-syncs every few seconds and steps on my edits."

The investigation found:
- Endpoint is healthy (CORS 204, PATCH responds, both failing IDs exist)
- No read-side polling — schedule views only refetch on mount + focus +
  user mutations
- Only "constant sync" component is the outbox-replay heartbeat at
  `HEARTBEAT_MS = 30_000` (every 30 seconds)

`Failed to fetch` is a browser-level network error and heartbeat
frequency doesn't cause it. But the UX perception is real: during a
flaky-network edit session, the 30 s heartbeat fires 4-6 times per
minute, which feels like "constant sync" even when each call
short-circuits with no pending entries.

Design rationale: `34_OUTBOX_HEARTBEAT_5MIN.md`.

### What changed

| File | Before | After |
|---|---|---|
| `components/OutboxReplay.jsx` | `HEARTBEAT_MS = 30_000` (30 s) | `HEARTBEAT_MS = 5 * 60 * 1000` (5 min) |
| `__tests__/outbox-heartbeat.test.js` (NEW) | — | 4 structural guards (value, regression, wiring, fallback triggers) |

### What did NOT change

- Immediate flush after every save / add / delete — still fires instantly
- `online` / `pageshow` / `visibilitychange` / `focus` event-driven
  replays — all 4 unchanged
- Background Sync (Chromium SW tag) — unchanged

The heartbeat was always a residual fallback for the rare case where
none of the four event triggers fire after a network drop. 5 min is
short enough that bounded-case unsent edits don't sit too long; long
enough to be invisible during interactive editing.

### Why not 30 min (user's original proposal)

If a failed edit sits in pending and the user's iOS Safari fails to
fire any of `online` / `focus` / `visibilitychange` (edge cases do
exist), 30 min means the edit waits up to 30 min before retry. 5 min
keeps that worst-case bounded at ~5 min while still being 10× quieter
than the original.

### Tests

- 4 new assertions in `outbox-heartbeat.test.js`
- Full suite: **680 / 680 passing** (was 676)

---

## 2026-05-18 (Schedule — knowledge-vault cron switched from 5-min to daily 2am)

### Why

PR #20 shipped the cron plist with `StartInterval=300` (every 5 min).
Per Osborn's 2026-05-18 preference: Obsidian Sync handles device
fanout once the file lands on disk, so sub-day sync latency isn't
worth the 288 polls/day. One daily run at 2am during quiet hours
is plenty.

### What changed

| File | Before | After |
|---|---|---|
| `ops/launchd/com.osborn.knowledge-vault-sync.plist` | `StartInterval=300` (every 5 min), `RunAtLoad=true` | `StartCalendarInterval { Hour=2, Minute=0 }` (daily 02:00 local), no `RunAtLoad` |
| `ops/bin/osborn-knowledge-vault-sync.sh` | "every 5 minutes" in header | "at 02:00 local time" in header |
| `__tests__/knowledge-vault-backfill-http.test.js` | Asserted `StartInterval=300` + `RunAtLoad=true` | Asserts `StartCalendarInterval Hour=2 Minute=0`, no competing `StartInterval`, no `RunAtLoad=true` |

### Verified before shipping

Ran the HTTP backfill in dry-run mode on the live Mac mini vault
to confirm parity:

```
cloud      173
processed  173
written    0
skipped    173  (identical content already on disk)
collisions 0
errors     0
```

**All 173 cloud articles already present in `/Volumes/AIMATE_WORK/osborn knowledge`.**
The daily cron is incremental — only new clips since the previous run
will be downloaded.

### Catch-up behaviour

`StartCalendarInterval` + missed scheduled time = launchd runs the
job **once** on next wake (not multiple times). So if the Mac mini
is asleep at 02:00, the sync fires when the system wakes.

### Install (Mac mini, one-time, after merge)

If the per-5-min plist was previously loaded — unload it first:

```bash
launchctl unload ~/Library/LaunchAgents/com.osborn.knowledge-vault-sync.plist 2>/dev/null
```

Then install + load the new daily plist:

```bash
cd /Users/osborn/Developer/ClaudeCode/01_active/osborn-pa
git pull --ff-only origin main
cp ops/bin/osborn-knowledge-vault-sync.sh ~/bin/
chmod +x ~/bin/osborn-knowledge-vault-sync.sh
cp ops/launchd/com.osborn.knowledge-vault-sync.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.osborn.knowledge-vault-sync.plist
```

Verify + trigger a one-off run (no need to wait until 2am):

```bash
launchctl list | grep osborn.knowledge-vault-sync
launchctl kickstart -k gui/$(id -u)/com.osborn.knowledge-vault-sync
tail -f ~/Library/Logs/osborn-knowledge-vault.log
```

### Tests

Full suite: **676 / 676 passing** (was 675).

---

## 2026-05-17 (Feature — Dedup classifier + strategy enum + cross-project index)

### Why

Three things bundled in one PR because they form one coherent feature:

1. **Cloud audit + cleanup** — audit all 174 cloud articles, find 1
   real duplicate (X/@trq212 tweet saved twice on 2026-04-16 with
   `?s=52` tracking parameter), archive it per Osborn's "archive not
   delete" instruction
2. **Shared duplicate classifier** — single source of truth for "are
   these two articles the same?" used by future Telegram bot prompt
3. **Strategy enum** — `createKnowledgeSavePayload({ strategy })`
   gains `auto | ask | overwrite | skip`. Default `auto` preserves
   byte-identical legacy behaviour for every current caller

Design rationale: `33_DEDUP_STRATEGY_AND_CROSS_PROJECT_INDEX.md`.

### What ships

| File | Purpose |
|---|---|
| `apps/web/app/api/lib/knowledge/dedup.js` (NEW) | Pure-JS classifier: `normalizeUrl/Title/Author`, `contentHash`, `classifyPair`, `findBestMatch` |
| `apps/web/__tests__/dedup.test.js` (NEW) | 29 tests including the real X/@trq212 case |
| `packages/sdk/src/index.js` (edit) | Exports `KNOWLEDGE_DUP_STRATEGIES`; `createKnowledgeSavePayload` accepts optional `strategy` (defaults `"auto"`) |
| `apps/web/app/api/lib/services/knowledge-save.js` (edit) | Server-side routing for the 4 strategies; `auto` path is byte-identical to before |
| `apps/web/__tests__/knowledge-save-strategy.test.js` (NEW) | 13 tests for SDK contract + 4 strategy branches |
| `apps/web/__tests__/sdk-contracts.test.js` (edit) | Adds `strategy: "auto"` to the back-compat assertion |
| `docs/osborn-pa-cloud/33_DEDUP_STRATEGY_AND_CROSS_PROJECT_INDEX.md` (NEW) | Design + cross-repo boundary map |

### Cloud cleanup performed

```
PATCH /api/knowledge-read { id: 61033a53-f566-…, status: "archive" }
→ cloud active count: 174 → 173
→ vault file removed: 00-inbox/X@trq212-(2044…)-20260416-61033a53.md
```

The kept canonical row: `89126191-9854-…` (saved 11:09, no tracking
parameter, earlier of the two).

### Key discovery during recon

The Telegram bot lives in a **separate repo** (`github.com/gilosbornhello/osbornknowledgesystem`,
Python on Mac mini) and **does NOT currently sync to humaner.me /
Supabase**. The 174 articles came in via Safari/Chrome clipper
extensions + Feishu/Discord/Facebook webhooks. Cross-project boundary
map + future-Telegram-sync protocol documented in design doc 33 §4.

### Strategy enum response shapes

| Strategy | Status field on duplicate | Writes? |
|---|---|---|
| `auto` *(default)* | `"duplicate"` | No |
| `skip` | `"duplicate_skipped"` | No |
| `ask` | `"duplicate_needs_decision"` (returns metadata for UI prompt) | No |
| `overwrite` | falls through to normal save path; `__overwriteExistingId` stamped on deps for repo.update routing | Yes |

### Back-compat

- `createKnowledgeSavePayload({ type, content })` with no `strategy`
  still returns a payload identical to before, except for the added
  `strategy: "auto"` field (which the service treats identically to
  the legacy path)
- All existing webhook handlers (Feishu, Discord, Facebook) continue
  to use default `auto` → no behavioural change
- Existing browser extensions continue to work unchanged

### Tests

- 42 new assertions across `dedup.test.js` + `knowledge-save-strategy.test.js`
- Full suite: **675 / 675 passing** (was 633 before this PR)

---

## 2026-05-17 (Feature — HTTP-mode knowledge vault backfill + Mac mini cron templates)

### Why

Field-running `scripts/knowledge-vault-backfill.mjs` on a fresh Mac
mini exposed three gaps in the original Supabase-direct path:

1. The local `.env.local` had a stale `SUPABASE_ANON_KEY` (new
   `sb_publishable_…` format) — the script returned "Invalid API key"
   with no further detail
2. Operators don't always want to provision direct-DB credentials on
   personal machines just to backfill a vault
3. The cloud has 1 pair of articles with identical `obsidian_path`
   (same Twitter URL re-saved 9 hours apart) — without dedupe, the
   second write silently overwrote the first → 173/174 on disk

Design rationale: `32_HTTP_KNOWLEDGE_BACKFILL.md`.

### What ships

| File | Purpose |
|---|---|
| `apps/web/scripts/knowledge-vault-backfill-http.mjs` (NEW) | HTTP-mode backfill — uses `APP_URL` + `INBOX_TOKEN` (same secrets the browser "全部载入" button uses), no Supabase client. Same `buildKnowledgeNote(row, { vault: 'dedicated' })` output as the original script |
| `ops/bin/osborn-knowledge-vault-sync.sh` (NEW) | Mac mini cron wrapper — volume-aware (soft-exits when external drive unplugged), log-rotating at 5 MB, idempotent |
| `ops/launchd/com.osborn.knowledge-vault-sync.plist` (NEW) | LaunchAgent template — every 5 min, `RunAtLoad=true`, `ThrottleInterval=60` to cap restart spam |
| `apps/web/__tests__/knowledge-vault-backfill-http.test.js` (NEW) | 17 structural assertions covering script architecture + ops templates |
| `docs/osborn-pa-cloud/32_HTTP_KNOWLEDGE_BACKFILL.md` (NEW) | Design doc + install runbook + rollback |

### Capability NOT in original script: collision auto-dedupe

When two cloud rows share the same `obsidian_path` verbatim, the new
script appends `-<first-8-of-uuid>` to disambiguate. Idempotent and
deterministic across re-runs. Summary line reports `collisions: N`.

### First Mac mini field run results

```
cloud     : 174
processed : 174
written   : 174
skipped   : 0
collisions: 1   (auto-resolved: 00-inbox/X@trq212-... → ...-61033a53.md)
errors    : 0
26.0s total
```

Re-run was 172 skipped / 2 written (the 2 are the timestamp-bearing
note frontmatter; benign).

### Test cleanup (preexisting failures fixed in this PR)

Three tests on main were stale from the "要事矩阵" feature
(commits a0f3912..1368c8f) that renamed the project surface from
"项目" to "要事矩阵" and swapped GanttView+MilestoneView for
ProjectPriorityMatrix:

- `mobile-bugfixes-batch.test.js`: ErrorBoundary-wrap assertion now
  recognises ProjectPriorityMatrix as a project-surface component
- `workspace-projects-diary-entries.test.js`: aria-label + title
  assertions updated from "项目" → "要事矩阵"

Full suite: **633 / 633 passing** (was 633 before, 3 of which were
red on main; net is 0 new failures and 3 fewer red).

### Mac mini install (one-time, paste into terminal)

```bash
cp ops/bin/osborn-knowledge-vault-sync.sh ~/bin/
chmod +x ~/bin/osborn-knowledge-vault-sync.sh
cp ops/launchd/com.osborn.knowledge-vault-sync.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.osborn.knowledge-vault-sync.plist
```

Tail `~/Library/Logs/osborn-knowledge-vault.log` to verify.

---

## 2026-05-16 (Fix — Mobile bugfix batch: workbench order / projects boundary / Invalid Date)

### Why

User field-tested mobile (humaner.me) and reported 5 things — 2 work,
3 need fixes. Design rationale: `31_MOBILE_BUGFIXES_BATCH.md`.

| # | Reported | Status | Fix |
|---|---|---|---|
| 1 | 工作台 — calendar on top, goals on bottom on mobile; goals should be first | **Real bug** | CSS `order:` swap inside the existing `@media (max-width: 900px)` rule. DOM stays unchanged so desktop / focus order are untouched |
| 2 | 晨间 / 今日钥匙 / 目标 / 日程 — all working | ✅ no-op | — |
| 3 | 项目 — first click occasionally errors, then recovers | **Real bug** | Wrap `<GanttView /><MilestoneView />` in a new `ErrorBoundary` so first-render hydration glitches don't blank the surface (shows "重试" instead). Plus null-safe `t.owner.split(...)` |
| 4 | 归档 — some tasks show "Invalid Date" and can't be archived | **Real bug** | New `toLocalDateString(d)` helper (in `lib/date-utils.js`) — normalises ISO datetimes to `YYYY-MM-DD` before parsing. Applied at every leak site: `HumanerDiary.dateLabel`, `HumanerDiary.dayMap` grouping, `MilestoneView.daysUntil`, `MilestoneView` card date display |
| 5 | 每日摘要 + 知识库 列表 — working | ✅ no-op | — |

### What ships

| File | Purpose |
|---|---|
| `apps/web/lib/date-utils.js` (NEW) | JSX-free `toLocalDateString(d)` helper (vitest-importable, unlike `components/lib.js` which mixes in JSX icons) |
| `apps/web/components/ErrorBoundary.jsx` (NEW) | Generic class-component boundary with `重试` button, `retryKey`-driven subtree remount, optional function-as-fallback |
| `apps/web/components/lib.js` (edit) | Re-exports `toLocalDateString` from `lib/date-utils.js` for backward compat |
| `apps/web/components/TideCalendar.jsx` (edit) | Calendar workspace section gets a className; `@media (max-width: 900px)` adds `order: 1` (goals) / `order: 2` (calendar); both `view === "gantt"` branches now wrap children in `<ErrorBoundary>` |
| `apps/web/components/HumanerDiary.jsx` (edit) | `dateLabel(d)` + `dayMap` grouping go through `toLocalDateString()` first |
| `apps/web/components/MilestoneView.jsx` (edit) | `daysUntil()` returns `null` on bad input; `CountdownBadge` hides on null; card date display uses helper |
| `apps/web/components/GanttView.jsx` (edit) | `ownerOf` + `saveOwner` use `(t.owner \|\| "").split(...)` guard |
| `apps/web/__tests__/mobile-bugfixes-batch.test.js` (NEW) | 26 assertions covering helper purity, structural source guards, ErrorBoundary contract |

### Backward compatibility

- `dateLabel("2026-05-16")` still returns "今天" / "昨天" / "5月16日 周六" exactly as before
- `daysUntil("2026-05-16")` still returns the same integer offset
- All workspace desktop CSS is byte-identical — order swap is mobile-only
- ErrorBoundary is opt-in; nothing else in the codebase silently wraps anything new

### Tests

- 26 new assertions in `mobile-bugfixes-batch.test.js`
- Full suite: **613 / 613 passing** (was 587 before this PR)

---

## 2026-05-16 (Fix — "全部载入" button UX: flicker, weak done-state, mobile invisible)

### Why

Field-testing PR #16 surfaced four concrete UX problems:

1. **首次载入时会自动执行** — feels auto-fired on first page open (perception triggered by the unrelated mount-time `fetchArticles()` showing "加载中…" right next to the button)
2. **左侧目录区会出现闪动现象** — list area flickers after click (real bug: `onComplete={fetchArticles}` re-painted "加载中…" for 200-500 ms)
3. **按钮仍保持可点击状态，未显示任何完成状态的视觉反馈** — completion state hard to see (3 s low-contrast teal text on transparent bg, button stayed clickable so users re-clicked through the flash)
4. **手机 App 端，我并未看到该按钮** — invisible on mobile (icon + label + count + title + home all flexed into the same row, button got squeezed off-screen on narrow viewports)

Design rationale: `30_LOAD_ALL_BUTTON_UX_FIXES.md`.

### What ships

| File | Purpose |
|---|---|
| `apps/web/app/knowledge/page.js` (edit) | `LoadAllButton` rewritten: drops the post-success `fetchArticles()` refetch; done state holds 6 s with **solid `#5dafb8` background + white text + ✓**; button **disabled** during done; new mobile icon-only variant with **36×36** tap target |
| `apps/web/__tests__/knowledge-load-all.test.js` (edit) | +7 new structural assertions guard each fix (no onComplete, ≥5000 ms flash, solid teal hex, disabled-on-done, isMobile prop, 36×36 box, aria-live="polite") |
| `docs/osborn-pa-cloud/30_LOAD_ALL_BUTTON_UX_FIXES.md` (NEW) | Full design — root-cause analysis, new visual state table, rollback |

### Visual state table

| Phase | Desktop label | Mobile (icon-only) | Background | Disabled? |
|---|---|---|---|---|
| idle | `📥 全部载入` | `📥` | translucent white | no |
| enumerate/content | `枚举/载入 N / total` | `📥` (busy) | translucent teal | yes |
| **done** | **`✓ 已载入 N 篇`** | **`✓`** | **solid `#5dafb8`** | **yes (6 s)** |
| error | `载入失败 (重试)` | `⚠` | translucent red | no |

### Backward compatibility

`lib/knowledge-load-all.js` is **byte-identical**. The fix is purely in
the button shell — IDB upsert semantics, idempotency, concurrency cap,
and Bearer-auth behaviour are all unchanged.

### Tests

- 7 new assertions in `knowledge-load-all.test.js`
- Full suite: **587 / 587 passing** (was 580 before this PR)

---

## 2026-05-16 (Feature — Dedicated Knowledge vault, separate from osborn-vault)

### Why

Knowledge articles were materialised inside the **shared** `osborn-vault`
under a `05-knowledge/` subfolder, mixed in with goals/schedule notes.
The user (per Obsidian Sync 100 GB / 10-vault plan) wants Knowledge
to live in **its own Vault** under `~/Documents/OSBORN/Knowledge`,
so it can be opened independently, synced separately, and shared
with mobile devices without dragging the entire PA workspace along.

Design rationale: `29_DEDICATED_KNOWLEDGE_VAULT_DESIGN.md`.

### What ships

| File | Purpose |
|---|---|
| `docs/osborn-pa-cloud/29_DEDICATED_KNOWLEDGE_VAULT_DESIGN.md` (NEW) | Full design — env routing, path policy, Mac mini runbook, risks, rollback |
| `apps/web/lib/local/materializers.js` (edit) | New exported helper `stripKnowledgeFolderPrefix(p)`; `buildKnowledgeNote(row, { vault })` now accepts `'shared'` (default, legacy) or `'dedicated'` (strips `05-knowledge/` prefix) |
| `apps/web/scripts/sync-queue.mjs` (edit) | `getContext()` reads new `KNOWLEDGE_VAULT_PATH` env; `writeNoteIdempotent(note, { vaultOverride })` enables per-call routing; `materializeKnowledge()` picks target vault + mode and routes writes + manifest through it. Goals/schedule paths untouched. |
| `apps/web/scripts/knowledge-vault-backfill.mjs` (edit) | Same precedence chain (`--vault` > `KNOWLEDGE_VAULT_PATH` > `OBSIDIAN_VAULT_PATH` > default); summary surfaces mode |
| `apps/web/__tests__/dedicated-knowledge-vault.test.js` (NEW) | 27 assertions covering helper, builder mode option, sync-queue routing, backfill routing |

### Env-var contract

| Env | Purpose | Default |
|---|---|---|
| `OBSIDIAN_VAULT_PATH` | Shared vault root (goals/schedule + legacy knowledge) | `~/Documents/osborn-vault` |
| `KNOWLEDGE_VAULT_PATH` (NEW) | Dedicated Knowledge vault root. **If set**, knowledge cron writes here and strips the `05-knowledge/` folder prefix. **If unset**, behaviour is identical to before this PR. | unset → shared mode |

### Backward compatibility

`buildKnowledgeNote(row)` with no options is unchanged. Cron runs without
`KNOWLEDGE_VAULT_PATH` produce byte-identical output to before this PR.
Existing `05-knowledge/` files in `osborn-vault` are not touched — they
can be deleted manually once the dedicated vault is verified populated.

### Mac mini setup runbook (one-time)

Run on the cron-host Mac (mac-mini) **after this PR is deployed and the
new sync-queue.mjs is on disk**:

```bash
# 1. Create the new vault directory
mkdir -p ~/Documents/OSBORN/Knowledge

# 2. Open Obsidian → "Open another vault" → "Open folder as vault"
#    → select ~/Documents/OSBORN/Knowledge → name it "Knowledge"

# 3. In Obsidian Settings → Sync, enable sync for the new "Knowledge"
#    vault (counts toward your 10-vault quota; ~200 MB initially)

# 4. Edit ~/Library/LaunchAgents/com.osborn.sync-queue.plist  (or
#    wherever your cron envvars live) and add:
#       KNOWLEDGE_VAULT_PATH=/Users/osborn/Documents/OSBORN/Knowledge
#    Leave OBSIDIAN_VAULT_PATH pointing at osborn-vault (unchanged).

# 5. Reload the launchd job:
launchctl unload ~/Library/LaunchAgents/com.osborn.sync-queue.plist
launchctl load   ~/Library/LaunchAgents/com.osborn.sync-queue.plist

# 6. Run the backfill ONCE to seed all 174 articles into the new vault:
cd ~/path/to/osborn-pa/apps/web
node scripts/knowledge-vault-backfill.mjs

# 7. Verify count matches cloud:
find ~/Documents/OSBORN/Knowledge -name "*.md" -not -path "*/\.*" | wc -l
# expected: 174 (or whatever the current cloud count is)

# 8. Watch the next cron run log line for:
#    "Knowledge materialized: N/M (window …, vault=dedicated=/Users/.../Knowledge)"
```

### Rollback

Remove `KNOWLEDGE_VAULT_PATH` from the launchd env, reload the job, and
the cron returns to writing into `osborn-vault/05-knowledge/` — no code
change required.

### Tests

- 27 new assertions in `dedicated-knowledge-vault.test.js`
- Full suite: **580 / 580 passing** (was 553 before this PR)

---

## 2026-05-16 (Feature — Knowledge "全部载入" one-shot browser bulk cache)

### Why

Knowledge articles live in three layers (L1 browser IDB, L2 Supabase
cloud, L3 Mac mini Obsidian vault). When the user opens
`humaner.me/knowledge` on a **fresh browser or device**, L1 is empty
and articles populate one at a time as the user clicks them. Filling
174 articles by hand is painful.

Add a one-click **"全部载入"** button on the Knowledge page (top-left,
right of the 📚 知识库 title) that:
- Enumerates every active article in cloud
- Bulk-upserts metadata into IDB
- Fetches body content for any article not already in IDB
- Skips already-cached items silently → fully idempotent

Design rationale: `28_KNOWLEDGE_LOAD_ALL_DESIGN.md`.

### What ships

| File | Purpose |
|---|---|
| `apps/web/lib/knowledge-load-all.js` (NEW) | Pure-ish helper `loadAllArticles({ inboxToken, onProgress, fetchImpl?, repoImpl? })` — testable via fetch/repo injection |
| `apps/web/app/knowledge/page.js` (edit) | New `<LoadAllButton>` component rendered between the title and the article-count badge; new `I.Download` icon |
| `apps/web/__tests__/knowledge-load-all.test.js` (NEW) | 22 functional + structural assertions |

### Button states

| State | Label | Behaviour |
|---|---|---|
| idle | `📥 全部载入` | clickable; tooltip explains intent |
| enumerate | `枚举 N / total` | disabled, cursor=wait |
| content | `载入 N / missing` | disabled, tooltip shows cached + missing counts |
| done (fetched) | `✓ 已载入 N 篇` | flashes 3s, returns to idle |
| done (already cached) | `✓ 本地已最新` | flashes 3s, returns to idle |
| error | `载入失败 (重试)` | tooltip shows last error |

### Implementation guarantees

- **Idempotent**: re-clicking after a partial run only fetches what's
  still missing. Articles whose `_content` is present in IDB are
  skipped without a network call.
- **Concurrency cap 4**: keeps Supabase + Vercel under sane load.
  Configurable for tests via `concurrency` option.
- **Per-article error tolerance**: a single 500 from
  `/api/knowledge-content` is counted as an error and reported in the
  result but does NOT abort the run. Other articles continue.
- **Bearer auth**: every outgoing request carries
  `Authorization: Bearer <INBOX_TOKEN>`.
- **Active rows only**: never requests `?status=archived` rows — the
  bulk cache mirrors what the list view shows by default.
- **List endpoint failure DOES abort**: an HTTP error on pagination
  bubbles up since there's no useful partial state to commit.

### Three-layer cache picture (after this PR)

| Layer | Where | Populated by |
|---|---|---|
| L1 Browser IDB | Per-browser, per-device | NEW: this button, OR existing per-article on-click |
| L2 Supabase | Cloud canonical | Existing capture pipeline |
| L3 Mac mini Obsidian | `~/Documents/osborn-vault/05-knowledge/*.md` | Existing `materializeKnowledge()` every 5 min + on-demand `knowledge-vault-backfill.mjs` (PR #11) |

The new button addresses L1 only. L3 is handled independently by the
Mac mini cron — verifiable via:

```bash
cat ~/Documents/osborn-vault/.knowledge-manifest.json | jq '.stats'
ls ~/Documents/osborn-vault/05-knowledge/*.md | wc -l
```

### No backend change

No new API endpoint. The button uses the existing
`/api/knowledge-list` (paginated, cap 50/page) and
`/api/knowledge-content` (per-id). A bulk download endpoint was
considered + rejected — per-id storage in IDB requires per-id writes
anyway, and per-id fetches benefit from Vercel edge caching.

### Tests

- **22 new** assertions in `knowledge-load-all.test.js`:
  - Happy path: 174 articles, 0 cached → all 174 fetched
  - Pagination correctness (174 / 50 = 4 pages; custom pageSize works)
  - **Idempotency**: 50 already-cached → 0 fetches, 0 setArticleContent calls
  - **Partial cache**: 7/10 cached → only 3 fetched
  - **Concurrency cap**: max in-flight ≤ 4 (default) or custom limit
  - Progress events: `enumerate` + `content` + `done` phases; loaded
    monotonically increases
  - Listener errors do NOT abort the run
  - Per-article 500 counted but doesn't abort
  - List endpoint failure throws (no partial state)
  - Missing `inboxToken` → throws `inboxToken required`
  - Bearer auth on every request
  - Never requests `?status=archived`
  - UI source contract: import path, component definition, button order
    (title → button → count), aria-label="全部载入", I.Download icon
    defined, all 5 state labels present (枚举/载入/已载入/已最新/重试)
- Suite total: **553/553 green** (22 new + 531 existing).

### Backward compatibility

- Existing per-article lazy-load flow unchanged — opening a single
  article still works as before
- Existing `knowledgeRepo` API unchanged; the helper consumes only
  its existing public methods (`replaceArticles`,
  `getCachedArticleContent`, `setArticleContent`)
- After successful load, the helper triggers `onComplete` → page calls
  `fetchArticles()` so the visible list reflects any newly-synced rows

### Rollback

`git revert <merge>` removes the button + helper. Existing per-article
lazy loading remains. No schema, no env, no data churn.

### Out of scope

- Pre-downloading article images / attachments (Mac mini `--with-images`
  flag handles this on the vault side)
- Background incremental top-up when new articles are saved (would
  hook `osborn:article-saved` CustomEvent — future feature)
- Mac mini sync-status indicator inside this browser button (separate
  audit page; the manifest CLI commands above suffice)
- Bulk download server endpoint (rejected, see §4.4 of the design doc)
- Mobile-specific iconography (single 📥 icon at narrow widths)

## 2026-05-16 (Bugfix follow-up to PR #14 — restore Workspace / Projects / Diary entries)

### Why

PR #14's header cleanup introduced two regressions:

1. **Workspace entry vanished** from the header. The 工作台 tab is
   reachable via the bottom-nav once the user is on shell, but the
   cleanup removed the only header-level `<I.Wave>` entry, leaving
   no top-RIGHT icon to navigate to Workspace directly.
2. **Projects (项目) + Diary (日记) buttons did nothing on sub-routes.**
   Both used `<button onClick={() => setView('gantt'|'diary')}>`. The
   `setView` only has a matching render branch inside the shell, so
   clicking them from `/morning`, `/goal`, or `/calendar` set state
   silently — page did not change.

### What ships

| Change | Detail |
|---|---|
| **Workspace icon restored** | `<a href="/" title="工作台"><I.Wave /></a>` reinstated as the FIRST quick-nav slot in top-RIGHT. Replaces the previously-deleted "OSBORN PA Shell" fallback but with the clearer 工作台 label. |
| **Gantt → link** | `<button onClick={() => setView('gantt')}>` → `<a href="/?view=gantt">` — works from every surface |
| **Diary → link** | `<button onClick={() => setView('diary')}>` → `<a href="/?view=diary">` — works from every surface |
| **`?view=` URL param** | New `SHELL_VIEW_VALUES` whitelist + `readShellViewFromUrl()` helper. On shell mount, `?view=workspace|board|schedule|gantt|diary` overrides the default `"workspace"` initialView. Sub-surfaces (`/goal`, `/calendar`, `/morning`) ignore the param so their initial view stays authoritative. SSR-safe (`typeof window === "undefined"` guard). |

### Header quick-nav order (top-RIGHT, after this fix)

```
🏠(主页, top-LEFT)  …  🌊 工作台  ☀️ 晨间  📋 目标  📅 日程  📊 项目  📦 日记  📈 摘要  📚 知识  🔍 搜索  ⚙️ 设置
```

7 quick-nav links + 2 buttons (Search, Gear) — every entry is now
either a real navigation or a real action.

### Behaviour matrix

| User is on | Clicks Workspace 🌊 | Clicks 项目 📊 | Clicks 日记 📦 |
|---|---|---|---|
| `/` (shell) | navigate to `/` (no-op) | `/?view=gantt` → shell renders GanttView | `/?view=diary` → shell renders HumanerDiary |
| `/morning` | navigate to `/` | `/?view=gantt` | `/?view=diary` |
| `/goal` | navigate to `/` | `/?view=gantt` | `/?view=diary` |
| `/calendar` | navigate to `/` | `/?view=gantt` | `/?view=diary` |
| `/summary` | navigate to `/` | n/a (no header) | n/a |

### Why URL-param routing instead of standalone `/projects` + `/diary`

The standalone-route approach (rebuild GanttView + HumanerDiary as
their own pages with their own data fetches) was the cleaner long-term
fix but had higher blast radius. The `?view=` param is **surgical**:
- The render branches `{view === "gantt" && …}` and `{view === "diary"
  && …}` already exist in TideCalendar's shell render
- All needed data (goals, archived, schedules) is already loaded
  by TideCalendar's effects
- Just five lines (whitelist + helper + ternary use) make every
  cross-surface entry work

Standalone routes can still ship later if needed — `27 §8` deferred
that item, and this PR keeps the door open.

### Tests

New `apps/web/__tests__/workspace-projects-diary-entries.test.js` —
**18 assertions**:

- Workspace link: `<a href="/" title="工作台" aria-label="工作台"><I.Wave /></a>`
  exists; appears BEFORE the Sun link in the header
- Gantt: `<a href="/?view=gantt">` present; old `setView('gantt')`
  button form gone; aria-label="项目"
- Diary: `<a href="/?view=diary">` present; old `setView('diary')`
  button form gone; aria-label="日记"
- `SHELL_VIEW_VALUES` whitelist contains exactly `workspace board
  schedule gantt diary`
- `readShellViewFromUrl()` defined, reads
  `URLSearchParams(window.location.search)`, SSR-guarded, only accepts
  whitelisted values
- Shell `initialView` ternary uses `readShellViewFromUrl() || "workspace"`
- Backward compat: Sun/Board/Cal/Summary/Knowledge/Settings/Home all
  unchanged

**Suite: 531/531 green** (18 new + 513 existing).

### Backward compatibility

- No data, schema, env, or API change
- Existing direct navigation to `/`, `/goal`, `/calendar`, `/morning`
  unchanged
- Bottom-nav tabs (workspace / board / schedule) still work the same
  way on the shell
- `setView` is still used internally by the bottom-nav tab clicks (no
  reload needed when staying on shell)

### Rollback

`git revert <merge>` cleanly restores the prior header (which had the
two bugs). No data churn.

## 2026-05-16 (UX — Header navigation cleanup: persistent home + always-on quick-nav)

### Why

Two concerns from Osborn:

1. **Sun / Board / Cal quick-nav vanished on sub-routes.** TideCalendar
   gated `<I.Sun> <I.Board> <I.Cal>` behind `isShellSurface`. On
   `/morning`, `/goal`, `/calendar` only an `<I.Wave>` "back-home" arrow
   showed, dropping the peer-jump links.
2. **Back-to-home affordance was inconsistent.** `/knowledge` had a
   house icon top-LEFT; `/portal` had a `←` arrow; `/summary` had
   `<I.Wave>`; TideCalendar non-shell had `<I.Wave>` top-RIGHT. Five
   entries, four different idioms.

Design rationale: `27_HEADER_NAV_CLEANUP_DESIGN.md`.

### What ships

| Change | Detail |
|---|---|
| **NEW `I.Home`** in `lib.js` | Shared house SVG (same path Knowledge has used locally since launch) |
| **TideCalendar top-LEFT** | Persistent `<a href="/"><I.Home /></a>` before the avatar, on EVERY surface; aria-label="主页" |
| **TideCalendar top-RIGHT** | `Sun / Board / Cal` no longer gated by `isShellSurface` — visible on `/`, `/morning`, `/goal`, `/calendar`; the redundant `<I.Wave>` fallback is removed |
| **`/summary`** | `<I.Wave />` → `<I.Home />` (same position, top-left back link) |
| **`/portal`** | `←` text arrow → inline house `<svg>` (same path as `I.Home`; kept inline so portal stays free of cross-imports from `components/lib.js`) |
| **`/knowledge`** | Unchanged — its local `I.Home` already used the same SVG path |

### After this PR

| Surface | Top-LEFT | Top-RIGHT quick-nav |
|---|---|---|
| `/` (shell) | 🏠 + avatar | ☀️ 📋 📅 📊 📚 (+ Gantt/Diary/Search/Gear) |
| `/morning` | 🏠 + avatar | ☀️ 📋 📅 📊 📚 … (same as shell now) |
| `/goal` | 🏠 + avatar | ☀️ 📋 📅 📊 📚 … |
| `/calendar` | 🏠 + avatar | ☀️ 📋 📅 📊 📚 … |
| `/summary` | 🏠 | (own briefing layout) |
| `/portal` | 🏠 | (own portal layout) |
| `/knowledge` | 🏠 | (own reader layout) |

User can jump Morning ↔ Goal ↔ Calendar from anywhere; clicking 🏠
always returns to `/`; avatar continues to mean "Portal".

### Tests

New `apps/web/__tests__/header-nav-cleanup.test.js` — **24 assertions**:

- `I.Home` defined in `lib.js` as JSX function with canonical house path,
  16×16 + strokeWidth 2 (parity with Sun/Board/Cal)
- TideCalendar: `<I.Home>` link is the **first** top-left child (before
  avatar), with `aria-label="主页"`; avatar still links to `/portal`
- TideCalendar: NO `isShellSurface ?` ternary wrapping the quick-nav
  links; all three (`/morning`, `/goal`, `/calendar`) render
  unconditionally; the OLD `title="OSBORN PA Shell"` `<I.Wave>` fallback
  is gone; each quick-nav anchor has `aria-label`
- `/summary` uses `<I.Home />`, no `<I.Wave />` remaining, retains
  `title` + `aria-label`
- `/portal` no longer has `>←</a>` inside the home anchor; contains the
  canonical house SVG path; gains `title` + `aria-label`; **does NOT**
  import from `components/lib.js` (preserves page-isolation stance)
- `/knowledge` still has its local `I.Home` (no regression)
- Cross-page consistency: every page's home link points to `"/"`

**Suite: 513/513 green** (24 new + 489 existing).

### Backward compatibility

- All previous links still work; only icons changed
- `/knowledge` page unchanged in behaviour
- Avatar still navigates to `/portal`
- TideCalendar shell-internal tabs (Gantt, Diary) unchanged
- No schema, env, or data changes

### Rollback

`git revert <merge>` — pure JSX rearrangement + one new shared icon.

### Out of scope (deferred to future PR)

- Converting Gantt + Diary to standalone routes (`/projects`, `/diary`)
- Current-page visual highlight (`aria-current="page"` + filled icon variant)
- Mobile-specific nav redesign (hamburger / bottom-tab)
- Hiding Search on surfaces where it doesn't apply

## 2026-05-16 (UX — Daily Summary becomes a standalone page, no goal-list nesting)

### Why

Osborn's report: the 每日摘要 (Daily Summary) header icon currently
toggled an **accordion-style panel** showing individual goal titles
under "today / tomorrow / this week". Three problems:

1. The accordion pushes page content down — same UX failure mode we
   already fixed for Settings (PR #10)
2. Listing individual goals like "青绿间度假改造项目" inside the summary
   blurs **summary-view** with **project-management** content
3. Daily Summary could accidentally leak into archive history

Design rationale: `26_DAILY_SUMMARY_STANDALONE_PAGE_DESIGN.md`.

### What ships

| Change | Detail |
|---|---|
| **New route** | `/summary` — standalone client page |
| Header gear-icon | `<button onClick={toggle}>` → `<a href="/summary">` |
| **SummaryPanel deleted** | The accordion component is removed from TideCalendar.jsx |
| **`showSummary` state deleted** | No more local toggle |
| **Content contract** | Counts only — never individual goal titles. Two CTAs (`→ 目标看板`, `→ 日程安排`) link out for detail |
| **Archive guard** | HumanerDiary.jsx gains a scope-guard comment + vitest assertion that no summary symbol leaks in |
| **Helper extracted** | `deriveCounts(goals)` lives in `apps/web/lib/summary.js` so vitest can import it without JSX transform |

### Information hierarchy of the new page

```
📊 OSBORN · 每日摘要
2026-05-16 周六

🟢 今日    8 项待办 · 3 项已完成
🟣 明日    5 项已安排
🟡 本周    12 项规划中
─────────────────
[→ 目标看板]   [→ 日程安排]

本页为实时摘要，不会归档到历史。
```

The page is a briefing — landscape at a glance. Individual goal cards,
project-management actions, archive entries all live on their proper
surfaces (`/goal`, `/calendar`, the diary).

### Data freshness

Same Local-First pipeline as TideCalendar:
1. IDB cache via `goalRepo.getCachedGoals()` for instant first paint
2. Background `/api/notion-goals` refresh
3. Falls back gracefully when offline or unauthenticated (shows stale
   cache + amber warning instead of crash)

### Backward compatibility

- The gear icon stays in the same position; click target unchanged
- Goal Skill / Calendar / archive / settings — all untouched
- No data migration; the summary writes nothing, reads everything
- Bookmarks to the OLD accordion-style summary URL: none existed
  (no URL surface in the old design)

### Regression guards

New `apps/web/__tests__/daily-summary-standalone.test.js` — **22
assertions**:

- `deriveCounts` pure helper (empty input, archived exclusion, today
  pending vs done, tomorrow/this_week pending-only counting, other
  columns ignored)
- `/summary` page exists, is a "use client" default export, exports
  `deriveCounts` re-export, uses `goalRepo` IDB cache + `/api/notion-goals`
  background refresh
- Page does NOT inline goal titles (`g.text` absent; no `.map(g => …)` →
  prevents future regression to the old list pattern)
- Page renders CTAs to `/goal` and `/calendar`
- ARIA: main region + summary link both labelled
- Footer documents "live view, not archived"
- **TideCalendar.jsx**: no `function SummaryPanel(` remains; no
  `<SummaryPanel>` JSX; no `[showSummary, setShowSummary]` state; new
  `<a href="/summary">` link with `aria-label`; any leftover
  `SummaryPanel` mentions must be inside comments (JSX `{/* */}` +
  JS `//`)
- **HumanerDiary.jsx**: no summary imports, has the explicit "SCOPE
  GUARD" comment

Suite total: **489/489 green** (22 new + 467 existing).

### Rollback

`git revert <merge>` cleanly restores the accordion. Pure UI/route
change; no schema, no data, no env.

### Out of scope (explicit non-goals)

- Project management view for "青绿间改造项目" — Osborn explicitly
  accepted "若尚未出现相关入口尚可接受" (missing entries OK)
- AI-generated narrative summary
- Per-week / per-month historical trend
- Email / push digest
- Embedding Daily Summary into HumanerDiary timeline

## 2026-05-16 (UX — Knowledge pagination: First / Last buttons)

### Why

The Knowledge list pager had only `‹  3/12  ›`. Jumping to the start
or end of a long library required N clicks. Every modern app (Google
results, GitHub PRs, Notion tables) ships a "first / last" pair next
to prev/next.

Design rationale: `25_KNOWLEDGE_PAGINATION_FIRST_LAST_DESIGN.md`.

### What ships

**New pager layout:**
```
[«]   [‹]   3/12   [›]   [»]
```

| Button | Icon | Action | Disabled when |
|---|---|---|---|
| « First (NEW) | chevrons-left (2 stacked) | `setPage(1)` | `page <= 1` |
| ‹ Prev | single chevron-left (unchanged) | `setPage(p-1)` | `page <= 1` |
| › Next | single chevron-right (unchanged) | `setPage(p+1)` | `page >= pages` |
| » Last (NEW) | chevrons-right (2 stacked) | `setPage(pages)` | `page >= pages` |

### Icon design

`I.First` and `I.Last` follow the Lucide / Feather convention
(`chevrons-left` / `chevrons-right`) — **two** `<polyline>` chevrons
side-by-side in the same direction. Same `16×16`, `strokeWidth: 2`,
`currentColor` as the existing `I.Left` / `I.Right`.

### Accessibility

All four pager buttons gain `aria-label` + `title` attributes (首页 /
上一页 / 下一页 / 末页) so screen readers and hover tooltips both
work.

### Regression guards

New `apps/web/__tests__/knowledge-pagination-first-last.test.js` — **18
structural assertions** covering:
- `I.First` and `I.Last` defined as JSX functions with two `<polyline>` each
- Icon size + stroke parity with existing `I.Left` / `I.Right`
- Pager renders all 4 buttons in correct left-to-right order
- First button: `setPage(1)` + `disabled={page <= 1}` on the same line
- Last button: `setPage(pages)` + `disabled={page >= pages}` on the same line
- Prev/Next handlers (`Math.max(1, p-1)` / `Math.min(pages, p+1)`) preserved
- ARIA labels + hover titles present
- Page indicator `<span>{page}/{pages}</span>` intact
- Disabled rule counts (≥2 buttons on each gate)
- Backward compat: `I.Left` / `I.Right` still defined, opacity `.3`
  dim pattern intact, all 4 buttons spread `S.pgBtn`

Suite total: **467/467 green** (18 new + 449 existing).

### Rollback

`git revert <merge>` — 4 changed lines in one file (icons + pager
markup), zero state, zero schema, zero API.

### Out of scope

- Keyboard shortcuts (Home/End to jump)
- "Jump to page N" input
- Smart page-window pagination (`1 … 4 5 6 … 12`)
- Infinite scroll

## 2026-05-16 (Fix — iPhone offline PWA hardening)

### Why

The user requested that OSBORN PA on iPhone 15 Pro Max work in airplane
mode: articles and calendar should remain readable offline, and edits
made offline should reverse-sync automatically as soon as the phone
reconnects.

The local-first foundation already existed in PR #11. This change
hardens the PWA edge cases that matter most on iOS.

Design note: `docs/osborn-pa-cloud/24_IPHONE_OFFLINE_PWA_HARDENING.md`.

### What ships

- Home Screen app name is consistently `OSBORN PA` via web manifest and
  Apple Web App metadata.
- Service Worker pre-caches `/`, `/knowledge`, `/calendar`, `/goal`,
  and `/morning` so the app shell has real offline entrypoints.
- `/api/vault-image` now reaches its cache-first branch before the
  generic `/api/*` bypass, keeping cached article images readable
  offline.
- `OutboxReplay` forces replay on `online`, `pageshow`, and Service
  Worker sync messages, bypassing retry backoff for the reconnect
  moment.
- `outbox.replay()` recovers interrupted `in_flight` rows to `pending`
  before replaying, preventing iOS app suspension from stranding edits.

### Tests

- Added `__tests__/pwa-offline.test.js`
- Extended `__tests__/outbox.test.js`

### Rollback

`git revert <merge-or-feature-commit>`. No schema migration is involved.

## 2026-05-14 (Feature — Knowledge vault backup: full local offline mirror)

### Why

OSBORN Knowledge (`humaner.me/knowledge`) currently lives in Supabase
Postgres. Newly clipped articles flow through `articles_queue` →
`sync-queue.mjs` → vault every 5 min. But **historical articles already
in `saved_urls`** (imported, backfilled, queue-consumed long ago) had
no guaranteed local copy, and **vault files that got deleted manually**
(or by an iCloud / Obsidian Sync hiccup) never re-materialized.

Result: the user couldn't trust that "everything in cloud is also on my
Mac mini, available offline". Closing this gap was Osborn's explicit
request 2026-05-14.

Full design rationale + risk register + manual verification plan in
`docs/osborn-pa-cloud/23_KNOWLEDGE_VAULT_BACKUP_DESIGN.md`.

### What ships

Two coordinated additions sharing one helper:

1. **`scripts/knowledge-vault-backfill.mjs` (NEW)** — one-shot
   exporter. Walks every `saved_urls` row (or filtered subset), builds
   the canonical Markdown via `buildKnowledgeMarkdown`, writes any
   missing or drifted file into the vault. Idempotent. Atomic write
   (tmp + rename). Path-traversal guard.

   Flags:
   - `--dry-run` — preview only
   - `--since=YYYY-MM-DD` / `--until=YYYY-MM-DD` — date window
   - `--limit=N`, `--id=<uuid>` (repeatable)
   - `--force` — rewrite even when content matches
   - `--with-images` — also re-download images to `_attachments/`
   - `--concurrency=N` (default 4)
   - `--report=<path>` — JSON summary
   - `--vault=<path>` — override `OBSIDIAN_VAULT_PATH`
   - `--quiet` — only summary

2. **`materializeKnowledge()` in `sync-queue.mjs`** — continuous drift
   sync. Runs every 5 min alongside `materializeGoals()` and
   `materializeSchedule()`. Walks the last 90 days of `saved_urls`
   (configurable via `KNOWLEDGE_MATERIALIZE_DAYS_BACK`), rewrites any
   file that's missing or drifted. Updates the manifest.

3. **Shared helper `buildKnowledgeNote(row)`** in
   `apps/web/lib/local/materializers.js` — single source of truth for
   "saved_urls row → vault path + markdown". Used by both the backfill
   script and the cron loop.

4. **Vault manifest** (`apps/web/lib/local/vault-manifest.js`) — tracks
   per-row content hash + last-seen timestamp at
   `~/Documents/osborn-vault/.knowledge-manifest.json`. Dot-prefixed so
   Obsidian hides it. Atomic write (tmp + rename). Drift detection +
   audit answer for "what % is mirrored?".

### End-to-end flow

```
Cloud (Supabase saved_urls)
  ├─ articles_queue stream ──→ syncQueue()              (per-clip, real-time)
  └─ historical / drift   ──→ materializeKnowledge()   (every 5 min)
                                ↓
                      writeNoteIdempotent()
                                ↓
            ~/Documents/osborn-vault/05-knowledge/*.md
                                ↓
                       Obsidian Sync (paid)
                                ↓
                Mac Pro / iPad / iPhone (offline-ready)
```

The backfill script sits parallel as a one-shot bootstrap / repair
tool, sharing the same writer + formatter.

### Backward compatibility

- Phase D `materializeGoals` and `materializeSchedule` unchanged
- Existing `articles_queue` → `syncQueue()` flow unchanged (it remains
  the fast path for new clips)
- `buildKnowledgeMarkdown` signature unchanged
- New manifest is purely additive; no existing format breaks

### One-time bootstrap (after merge, on Mac mini)

```bash
cd ~/path/to/osborn-pa/apps/web

# Dry-run first
node scripts/knowledge-vault-backfill.mjs --dry-run --limit=10

# Real run, full backfill
node scripts/knowledge-vault-backfill.mjs

# Audit: how complete is local mirror?
cat ~/Documents/osborn-vault/.knowledge-manifest.json | jq '.stats'
```

After this, the every-5-min cron's new `materializeKnowledge()` keeps
drift in check. Re-run the backfill any time as a full audit.

### Tests

- New `apps/web/__tests__/knowledge-vault-mirror.test.js` — **36
  assertions** covering:
  - `buildKnowledgeNote` happy path + legacy fallback + status mapping
    + CJK title preservation + missing-id guard + empty-title fallback
  - `sanitizeVaultRelPath` path traversal protection (`../`, leading
    slashes, junk input, CJK preservation)
  - `vault-manifest` — emptyManifest, load/save roundtrip, atomic write,
    contentHash determinism, manifestSummary, dot-prefix filename,
    corruption-graceful loading, removeItem
  - Backfill CLI flag parsing — defaults, every documented flag,
    concurrency clamping, unknown-flag forward-compat
  - sync-queue.mjs structural — buildKnowledgeNote import,
    materializeKnowledge function exists + is wired AFTER goals/schedule
    in `main()`, reads `KNOWLEDGE_MATERIALIZE_DAYS_BACK` env, exports
    function for tests, never bypasses `writeNoteIdempotent` (no bare
    `writeFile` to vault)
  - shouldRewriteNote sanity (knowledge-aware idempotency)
- Suite total: **442/442 green** (36 new + 406 existing)

### Out of scope (deferred)

- Bulk delete (cloud delete → vault delete) — explicitly NOT
  implemented. Vault files persist; user can purge manually
- Multi-vault layouts — single vault per spec
- Per-article encryption-at-rest — separate concern
- Real-time push (5-min cron is acceptable for drift; instant flow
  exists for new clips via `articles_queue`)

### Rollback

`git revert <merge>` cleanly removes the new script + the new
`materializeKnowledge` call + the helper. Vault files written so far
stay (Obsidian keeps them); user can re-run after revert if desired.
No schema changes, no env vars beyond optional `KNOWLEDGE_MATERIALIZE_DAYS_BACK`.

## 2026-05-14 (UX — Settings becomes a dropdown menu)

### Symptom

Clicking the ⚙️ gear button in the top-right header expanded an
accordion that pushed the rest of the page **down by up to 45vh**.
Closing it shifted everything back. The visual whiplash was disruptive
on small laptops, and the pattern diverged from every modern app
(GCal, Linear, Asana, GitHub) — all of which use a click-anchored
floating dropdown for header settings.

### Fix

Convert the existing `SettingsPanel` into `SettingsDropdown` rendered
via React Portal anchored to the gear button. Same content (timezone +
4 calendar feeds + save button). Different rendering: floats over the
page instead of inflating the layout.

This is the **same proven pattern** already used by `CardMenuPortal`
in `GoalBoard.jsx` (Bug #2 fix 2026-05-13) and `EventActionMenu` in
`components/schedule/` (PR #6 2026-05-13). Consistency win across the
whole app — gear menu now works exactly like the goal-card and event
overflow menus the user already knows.

### Design (22_SETTINGS_DROPDOWN_MENU_DESIGN.md)

| Aspect | Detail |
|---|---|
| Anchor | `getBoundingClientRect()` from the gear button's `useRef` |
| Position | `position: fixed`, right-aligned to button, drops below |
| Flip | Up when `r.bottom + MENU_H + BUFFER > window.innerHeight` |
| Width | 360px (more content than the card menus) |
| Max height | `min(70vh, 540px)` with `overflowY: auto` |
| z-index | 9999 (same stack as CardMenuPortal / EventActionMenu) |
| Closes on | outside click (capture phase), Escape, scroll, resize |
| ARIA | gear has `aria-haspopup="menu" + aria-expanded={open}`, panel has `role="menu"` |
| Content | timezone selector + 4 calendar feeds + save — **unchanged** |

### What did not change

- The 4 calendar subscription URLs and their copy buttons (PR #9
  feature) — preserved byte-for-byte
- `SearchPanel` and `SummaryPanel` — still accordion-style; only the
  gear/settings was explicitly requested for conversion
- All API routes, env vars, schema — untouched

### Regression guards

- New `apps/web/__tests__/settings-dropdown.test.js` — **24
  assertions** across:
  - Component contract (renamed, accepts `anchorRef`, imports
    `createPortal` + `useLayoutEffect`)
  - Portal anchoring math (getBoundingClientRect, right-align, flip,
    height cap)
  - Close triggers (outside click, Escape, scroll, resize)
  - Trigger button protections (clicking gear/dropdown body does NOT
    auto-close)
  - Gear button ARIA + ref wiring
  - Panel `role="menu"` + `data-settings-dropdown`
  - Hook order safety (no hooks after the early `return null` inside
    SettingsDropdown — adjacent to the PR #8 React #310 hardening)
  - Backward compat: 4 CALENDAR_FEEDS preserved, copy still works,
    2-second "已复制" feedback intact
- Suite total: **406/406 green** (24 new + 382 existing)

### Rollback

`git revert <merge>` cleanly restores the accordion style. The dropdown
is purely a rendering refactor; no schema/env/data changes.

## 2026-05-14 (Feature — Per-category iCalendar subscriptions)

Until today `humaner.me` exposed one iCalendar endpoint
(`/api/calendar.ics?token=…`) that merged Work + Event + Family events
into a single feed. Google Calendar / Apple Calendar / Feishu / 钉钉 all
let the user pick one colour per subscription, so the single-URL design
forced every category to share that colour — defeating the visual
"Work / Event / Family" split baked into the in-app UI.

Now four parallel URLs ship, each tagged with a suggested colour:

| URL | Calendar name | Suggested colour |
|---|---|---|
| `/api/calendar.ics?token=…` | OSBORN 日程 | teal (default, unchanged) |
| `/api/calendar.ics?token=…&category=work` | OSBORN · Work | 🟠 orange |
| `/api/calendar.ics?token=…&category=family` | OSBORN · Family | 🟢 green |
| `/api/calendar.ics?token=…&category=event` | OSBORN · Event | 🟡 yellow |

Full design in `21_PER_CATEGORY_ICS_SUBSCRIPTIONS_DESIGN.md`.

### Backend

- New `VARIANTS` config object enumerates the four feeds, each with its
  own KV cache key, calendar name, colour hints, and filename. Exported
  for testability.
- New `parseVariant(searchParams)` resolves `?category=` into a variant
  config (case-insensitive, whitespace-tolerant). Unknown values → 400.
- New `filterByCategory(events, key)` excludes uncategorised / unknown
  events from filtered variants but keeps them in the combined feed so
  the user can never lose an event by switching to a single-category URL.
- New `buildIcsDocument(events, config)` emits the calendar header with
  RFC 7986 `COLOR:` (Apple honours, GCal ignores) and the older
  `X-APPLE-CALENDAR-COLOR:` extension for macOS / iOS compatibility.
- Per-variant Vercel KV cache keys: the combined feed keeps the legacy
  `humaner:ics:cache` for backward compat; filtered feeds get
  `humaner:ics:cache:{work|family|event}`. Independent 1h TTLs.
- Response carries new `X-Variant` header for debugging.

### Frontend (SettingsPanel)

- The single `<code>` URL line becomes a 4-row list. Each row:
  - Color chip (matches the suggested colour for that feed)
  - Bold label + suggested-colour name in mono ("orange · 橙色")
  - Full URL in `<code>` (monospace, breakable)
  - Copy button using `navigator.clipboard.writeText()` with a
    2-second "已复制" feedback chip
- Copy disables gracefully when `inboxToken` is absent (rare).

### Backward compatibility

- The legacy URL (no `category` param) returns **byte-identical**
  content + cache shape as before. Existing GCal/Apple/Feishu
  subscriptions don't see any drift.
- `INBOX_TOKEN` is the single shared secret across all 4 URLs — no new
  secret to rotate.

### Tests

- New `apps/web/__tests__/per-category-ics-subscriptions.test.js` —
  **34 assertions** across:
  - VARIANTS contract (4 keys, unique KV keys, correct colour spec)
  - parseVariant happy + sad paths (case + whitespace + invalid)
  - filterByCategory across all 4 variants + uncategorised + unknown
  - buildIcsDocument header emission for each variant
  - SettingsPanel UI source-level guards (CALENDAR_FEEDS shape, copy
    handler wiring, disabled-state behaviour)
- Suite total: **382/382 green** (34 new + 348 existing).

### Manual verification (after deploy)

1. `curl -I 'https://humaner.me/api/calendar.ics?token=…'` → 200, no
   change vs before
2. `curl 'https://humaner.me/api/calendar.ics?token=…&category=work' |
   head -20` → contains `X-WR-CALNAME:OSBORN · Work` + `COLOR:orange`
3. Same for `family` (`COLOR:green`) and `event` (`COLOR:yellow`)
4. `?category=foo` → 400 with the valid list
5. Open Settings panel → 4 rows visible; click each Copy → URL on
   clipboard; "已复制" feedback for 2 seconds
6. Subscribe each URL in GCal → 4 separate calendars; pick the
   matching colour in GCal preferences

### Rollback

`git revert <merge>` cleanly undoes everything. No schema changes, no
new env vars; combined-feed cache key unchanged means the legacy URL
keeps the same KV entry.

## 2026-05-13 (Hotfix — React #310 in TideCalendar: hooks after early return)

### Symptom

Production crash with React error #310 — "Rendered more hooks than during
the previous render" — visible in browser console as soon as a user landed
on `humaner.me/` after the goal data finished loading.

### Root cause

`TideCalendar.jsx` has an `if (!loaded) return …` early return at the
loading-state guard. Two useCallbacks added in earlier PRs this same day
landed **after** that early return:

- `renameGoal` (added by PR #5 — Bug #1 inline title editing)
- `addLinkedGoalForEvent` (added by PR #6 — Schedule→Goal soft link)

On the **first render** (`loaded === false`), the early return fires and
React records N hooks for the component. On the **second render**
(`loaded === true` after the initial Notion fetch resolves), the early
return is skipped and React executes N+2 hooks. The hook-count delta
violates the rules-of-hooks and React throws #310.

This is the classic shape of #310: it does not surface in the build, it
does not surface in vitest's source-level tests, and it only fires when
the runtime sees both render paths. The bug ran undetected through PR #5
and PR #6.

### Fix

Move both `renameGoal` and `addLinkedGoalForEvent` useCallbacks
**above** the `if (!loaded) return …` line so they're called on every
render, regardless of loaded state. No behavioural change to the
callbacks themselves.

### Regression guard

New `apps/web/__tests__/hooks-before-early-return.test.js` — 8
assertions:

1. Scans the 5 top-level components in `components/` for the pattern
   `if (…) return (` followed by a hook call further down in the same
   function body. Fails loudly with the offending hook + surrounding
   source context if found. Guards against this class of bug across
   the whole component layer.
2. Three targeted positional assertions on TideCalendar:
   `goalToSchedule`, `renameGoal`, `addLinkedGoalForEvent` must each
   appear before the `if (!loaded) return` line.

### Drive-by cleanup

Removed unused `slotHRef` / `useEffect(slotHRef.current = slotH)`
from `WeekGridView.jsx` (introduced in the 0-24h PR but never read).

Full suite: **348/348 green** (8 new + 340 existing).

## 2026-05-13 (Feature — Full-day 0:00-24:00 single-page grid)

User wanted the **entire 0:00–24:00 day visible on one screen** in 日程,
and ideally also in 工作台 — but previously the calendar grid was fixed
at `06:00–24:00` × `SLOT_H = 52px = 936px` and forced internal scroll on
most laptops. Full design rationale in
`20_SCHEDULE_FULL_DAY_GRID_DESIGN.md`.

### What changed

| Surface | Before | After |
|---|---|---|
| Hour range | 06:00–24:00 (18 rows) | **00:00–24:00 (24 rows)** |
| Row height | fixed 52 px | **responsive**, measured from container |
| Total grid | 936 px (overflows most laptops) | `24 × slotH` (fits container) |
| Schedule tab parent | content-height `<main>` (no constraint → expands) | wrapped in `height: calc(100vh - 106px)` (same as Workbench) |

### Implementation

1. **`HOUR_START = 0`**, `HOUR_END = 24`, `TOTAL_HOURS = 24` —
   module-level constants in `WeekGridView.jsx`.
2. **`SLOT_H` removed as module constant**; replaced by `slotH` React
   state inside the component. `useLayoutEffect` + `ResizeObserver` +
   `window.resize` listener measures `gridRef.current.clientHeight - HEADER_H`,
   divides by 24, clamps to `[MIN_SLOT_H=18, MAX_SLOT_H=80]`, updates
   state with a 0.5-px hysteresis to avoid sub-pixel re-render thrash.
3. **Helper signatures**: `timeToY(t, slotH)` and
   `yToTime(y, slotH, snap?, allowEnd?)` — pure functions now take slotH
   explicitly. Every in-component call site updated.
4. **Drag/click callbacks** (`onPointerDown` / `applyDragMove` /
   `onGridClick` / `onGoalDrop`) gain `slotH` in their useCallback deps
   so they re-bind when slotH changes. Re-bind happens only on resize
   (not mid-drag), so steady-state perf is unaffected.
5. **Schedule tab wrapper** in `TideCalendar.renderSchedule`: outer
   `<div>` at `height: calc(100vh - 106px); display: flex;
   flex-direction: column; overflow: hidden`. Toolbar row is
   `flexShrink: 0`; inner wrapper around WeekGridView is
   `flex: 1; min-height: 0`. The fixed-height calc matches the
   Workbench grid row's calc, so the same Calendar component fits
   identically in both surfaces.

### slotH derivation table

Assuming chrome (106) + toolbar (32) + day-header (44) = 182 px reserved:

| Viewport height | Available | slotH | Behaviour |
|---|---|---|---|
| 1440 px | 1258 | 52 (natural) | Single page |
| 1200 px | 1018 | 42 | Single page |
| 1080 px | 898 | 37 | Single page |
| 900 px | 718 | 30 | Single page |
| 810 px (iPad portrait) | 628 | 26 | Single page |
| 640 px | 458 | 19 | Just above MIN, single page |
| 480 px (small phone) | 298 | clamped to 18 → 432 total | Falls back to internal scroll |

### Regression guards

- New `__tests__/schedule-full-day-grid.test.js` — 20 structural
  assertions on constants, state, ResizeObserver wiring, helper
  signatures, callback deps, and the schedule-tab height wrapper.
- Full vitest suite: **340/340 green** (20 new + 320 existing).

### Rollback

Single PR, no schema or env changes. `git revert <merge>` cleanly
restores `HOUR_START=6` and the fixed `SLOT_H=52`.

### Out of scope (deferred)

- Per-user preferred density preference
- Show/hide nighttime hours toggle (user explicitly wants full day)
- Variable slot density (small for 0–6am, large daytime)
- Print/export view

## 2026-05-13 (Feature — Schedule event overflow menu + Schedule→Goal link)

Big interaction redesign on the 日程 surface — see
`19_SCHEDULE_EVENT_MENU_DESIGN.md` for the full design rationale.

### Why

The bottom-right `✓` circle on schedule cards was conflating two
semantically different states:
- *"event executed"* (I attended the meeting), and
- *"goal achieved"* (the underlying intention is complete).

Conflating them meant the user had no way to express "the meeting
happened but the follow-up goal is still open", and no way to add a
linked goal to an event without leaving the schedule surface.

### Layout swap

Symmetric with the Goal Skill card pattern (Bug #2 fix earlier today):

| Position | Before | After |
|---|---|---|
| Bottom-left of grid card | (empty) | `✓` Mark Event Executed |
| Bottom-right of grid card | `✓` (conflated) | `…` overflow menu |
| Daily strip — between color strip & content | (empty) | `✓` |
| Daily strip — far right | `✓` | `…` overflow menu |

The `✓` button title now explicitly reads "标记完成（仅事件执行）" so
users know it does NOT mark any linked goal as done.

### Overflow menu (`…`)

Renders via React Portal anchored to its trigger button — same pattern
as `CardMenuPortal` in GoalBoard.jsx. Closes on any ancestor scroll
(capture phase) and on resize. `z-index: 9999`. Items:

1. **标记完成 / 取消完成** — same as the existing `✓` toggle
2. **🎯 添加关联目标** *(NEW)* — opens `AddLinkedGoalModal`
3. **─────**
4. **✎ 编辑** — opens the existing edit modal
5. **🗑 删除** *(NEW, destructive, red)* — confirm dialog → DELETE

### `🎯 添加关联目标` — the core new feature

- Modal pre-fills the title from `event.title`
- Column chips show all 8 horizons; default smart-picked from `event.date`
  - same day → today; +1d → tomorrow; ≤6d → this_week;
    ≤30d → this_month; ≤90d → this_year; else lifetime
- Save creates a Goal Skill goal via `POST /api/notion-goals` with:
  - `source: "schedule_link"`
  - `note: "关联日程: <title> | <date> <time> | <event_id>"` for the back-ref
- Best-effort mirror back-ref: PATCH the event's `notes` field to
  include `"关联目标: <text> | <goal_id>"` so the schedule side also
  shows the linkage
- Goal Board re-fetches so the new card appears in the chosen column
- Toast: "🎯 已添加关联目标到「{text}」"

This is the **inverse** of the existing Goal→Schedule flow
(`goalToSchedule` in TideCalendar). Together the two flows let the user
move freely between intent (goal) and execution (event).

### `🗑 删除`

- `window.confirm(...)` dialog with the event title
- Optimistic local removal + `scheduleRepo.deleteEvent?.()` IDB cleanup
- `DELETE /api/notion-schedule?id=…` (NEW backend method)
  - **Canonical path** (`LOCAL_FIRST_CANONICAL=enabled`): hard-delete
    from Supabase `calendar_events`, then best-effort archive the Notion
    mirror page via `notion_page_id`. 2-second timeout on the mirror so
    Notion outages cannot block the user.
  - **Notion-only fallback**: archive directly via
    `pages.update({ archived: true })`.
  - Returns 400 (`missing_id`), 404 (`not_found`), or 500 (`internal_error`).
- Failure auto-refetches the week/day so the optimistic removal reverts.

### Backend additions

| File | Change |
|---|---|
| `apps/web/app/api/notion-schedule/route.js` | New `DELETE` export (~50 lines) |
| `apps/web/app/api/lib/services/canonical-schedule.js` | New `deleteScheduleItem(id)` export (~25 lines) |

No schema changes, no new tables, no new env vars.

### Frontend additions

| File | Status | Why |
|---|---|---|
| `apps/web/components/schedule/EventActionMenu.jsx` | NEW | Portal-rendered overflow menu shared by both views |
| `apps/web/components/schedule/AddLinkedGoalModal.jsx` | NEW | Modal for the Schedule→Goal flow |
| `apps/web/components/WeekGridView.jsx` | edited | Layout swap, deleteEvent, menu/modal wiring, onAddLinkedGoal prop |
| `apps/web/components/DailyScheduleView.jsx` | edited | Same, plus EventBlock prop additions |
| `apps/web/components/WeekScheduleView.jsx` | edited | Pass-through prop |
| `apps/web/components/TideCalendar.jsx` | edited | `addLinkedGoalForEvent` callback + plumbing |

### Regression guards

- New `apps/web/__tests__/schedule-event-menu.test.js` — **33 structural
  assertions** across portal pattern, layout swap, ARIA semantics, menu
  items, modal shape, backend exports, callback plumbing.
- Full vitest suite: **320/320 green** (33 new + 287 existing).

### Rollback

Single PR. No schema or env changes; pure additive code + one new HTTP
verb. `git revert <merge>` cleanly undoes everything.

### Out of scope (deferred)

- Formal `goal_event_links` table row (Phase E task)
- Outbox `op: "delete"` support — delete is online-only in v1
- Recurring event delete semantics
- AI-suggested goal text from event ("looks like this maps to your Q2 goal X")

## 2026-05-13 (Bugfix trio — Edit affordances: goal title, card menu, schedule event)

Three independent UI bugs in the Life OS surface, all fixed in one PR.
See `18_EDIT_AFFORDANCES_DESIGN.md` for the design rationale.

### Bug #1 — Goal Skill card title is now editable

- Click the goal title text inside a card → it morphs into a `<textarea>`
  prefilled with the current title; Enter saves, Esc cancels, blur saves.
- New `EditableTitle` sub-component in `apps/web/components/GoalBoard.jsx`.
- `<GoalBoard>` now accepts an `onRename(id, text)` prop. `TideCalendar`
  wires it to `(id, text) => patchGoal(id, { text: text.trim() })`,
  which routes through the existing outbox so the rename queues offline
  and replays on reconnect.
- Drag interlock: while editing, the parent `<div>` toggles
  `draggable={false}` so HTML5 drag-start cannot fire mid-edit.

### Bug #2 — Goal card `…` menu via React Portal

- **Symptom**: the bottom-right `…` context menu (`移到日程 / 移动 / 状态
  / 归档 / 删除`) was clipped by the column's `overflow: auto` scroll
  container and visually covered by sibling cards below it.
- **Root cause**: the menu used `position: absolute` with `z-index: 50`,
  scoped to the card's own stacking context. `z-index: 50` is local to
  the parent stacking context; later sibling cards painted on top, and
  the column's `overflow: auto` clipped the menu when it extended past
  the column box.
- **Fix**: rendered the menu via `ReactDOM.createPortal(panel, document.body)`,
  with `position: fixed` coordinates computed from
  `triggerRef.current.getBoundingClientRect()`. The panel:
  - flips upward when it would overflow the viewport bottom
    (`fitsBelow = r.bottom + MENU_H + BUFFER < window.innerHeight`)
  - sits at `z-index: 9999`, above every card
  - closes on **any** ancestor scroll (capture-phase scroll listener,
    catches column-body scrolls too) and on `resize`
  - keeps the existing outside-click handler via the `data-cm` attribute
- Trigger button now exposes `aria-haspopup="menu"` and `aria-expanded={open}`
  for screen readers; panel renders with `role="menu"`.

### Bug #3 — Schedule events are now editable

- **Symptom**: events in 日程 (both `WeekGridView` grid view and
  `DailyScheduleView` strip view) had no way to edit title, category, or
  date/time. The only existing affordances were drag-to-reschedule,
  voice reschedule, and `✓` toggle. Title and category were essentially
  immutable post-creation.
- **Fix in `WeekGridView`**: `onPointerUp` already computes a `changed`
  flag based on `curDate/curTs/curTe` vs `origDate/origTs/origTe`. When
  `!changed && drag.mode === "move"` we now treat the gesture as a
  click and open a new `EditModal` prefilled from the event. The modal
  mirrors `AddModal` layout (title + date + start + end + 3 category
  buttons) and saves via the existing `patchEvent` with only the diffed
  fields. Resize gestures are unaffected — they use `mode === "resize-top"`
  or `"resize-bottom"` so the click-detection branch ignores them.
- **Fix in `DailyScheduleView`**: `EventBlock` content area gets an
  `onClick` that opens a new `EditSchModal`. The `✓` button and voice
  mic button keep their own handlers (already use `e.stopPropagation()`),
  so the click-to-edit only fires when the user clicks the title/time
  area. Save routes through `scheduleRepo.patchEvent` + `outbox.enqueue`
  → `PATCH /api/notion-schedule` so offline edits queue and replay.
- Backend untouched: `createSchedulePatchPayload` in `@osborn-pa/sdk`
  already validates `title / date / timeStart / timeEnd / category`.

### Regression guards

- New `apps/web/__tests__/edit-affordances.test.js` — 19 structural
  assertions across the 3 bugs (source-level pattern, same style as the
  earlier 2026-05-13 workbench-height-align guard).
- Full vitest suite: **287/287 green** (19 new + 268 existing).

### Rollback

Single PR. Each fix lives in 1-2 files:
- Bug #1 → `GoalBoard.jsx` + 1-line `renameGoal` in `TideCalendar.jsx`.
- Bug #2 → `GoalBoard.jsx` only.
- Bug #3 → `WeekGridView.jsx` + `DailyScheduleView.jsx`.

No API, schema, or repo changes. `git revert <merge>` cleanly undoes all
three. Outbox queue (Phase B) handles every new write.

## 2026-05-13 (Bugfix — Workbench height alignment)

- **Symptom**: Inside the 工作台 (Workbench) tab the Calendar Skill on the
  left displayed its full 06:00-24:00 hour grid (`TOTAL_HOURS × SLOT_H`
  = 18 × 52 = 936px container) while the Goal Skill on the right only
  extended to roughly the height of its tallest column's cards
  (~520px), leaving a visible ~44-400px gap below the goal cards and
  making the two panes look misaligned.
- **Root cause**: `renderWorkspace` in `TideCalendar.jsx` used
  `minHeight: "calc(100vh - 106px)"` on the parent grid, which left the
  grid row auto-sized to the tallest content. The right `<section>` was
  not a flex column, so GoalBoard's default `column { maxHeight:
  calc(100vh - 150px) }` cap held — columns rendered at content height
  with no stretch.
- **Fix** (single-file, surgical):
  * Grid container switched from `minHeight` → `height: "calc(100vh -
    106px)"` so percentages can cascade.
  * Goal `<section>` now `display: flex; flexDirection: column` and
    carries class `life-os-workspace-goal-section`.
  * Scoped CSS in the same `<style>` block stretches the boardScroll →
    boardTrack → column chain via `flex: 1 1 0; min-height: 0; max-height:
    none !important`. The ToScheduleModal (position:fixed) is not
    matched because we target `> div:last-of-type` — GoalBoard's
    fragment renders boardScroll last among `<div>` siblings.
  * Mobile media query relaxes both `grid-template-columns` AND the
    fixed height back to `auto` so the stacked layout below 900px does
    not vertically clip.
- **Regression guard**: new `apps/web/__tests__/workbench-height-align.test.js`
  reads `TideCalendar.jsx`, extracts the `renderWorkspace` body via
  paren-balance (JSX `{{ }}` confuses brace tracking), and asserts the
  four structural invariants. 4/4 green.
- **No behaviour change** outside the Workbench tab. Goal Skill standalone
  (`view === "board"`) still uses GoalBoard's original viewport cap;
  Calendar Skill standalone (`view === "schedule"`) is untouched.

## 2026-05-10 (Phase E — powersync_role provisioned, 3 fields away from live)

- Osborn's PowerSync setup wizard hit
  `ERROR: 42501: must be able to SET ROLE "powersync_role"`. Fixed at the
  Supabase end by creating the role with the right attributes:
  * `REPLICATION` — attach to the WAL stream.
  * `BYPASSRLS` — see every row (PowerSync filters via Sync Rules, not RLS).
  * `LOGIN` + a strong random password (32 chars).
  * `SELECT` on every public table + default-privilege so future tables are
    auto-granted.
  * `GRANT powersync_role TO postgres` so the setup wizard's `SET ROLE`
    succeeds without superuser.
- DDL captured as a re-runnable migration at
  `apps/web/scripts/migrations/0010-powersync-role.sql` (already applied).
- Password persisted encrypted in Vercel as `POWERSYNC_DB_PASSWORD`.
  Surface it for the PowerSync dashboard via
  `bash apps/web/scripts/powersync/print-onboarding.sh` — the script also
  prints the full Postgres connection URI, JWT-secret location, and the
  next-step env-var flip.
- Remaining work is 4 dashboard clicks (Instance create, Source DB connection
  paste, JWT secret paste, Sync Rules paste). Onboarding script prints them
  verbatim in copy-paste form. Once the Instance turns Green and
  `NEXT_PUBLIC_POWERSYNC_URL` is set, a follow-up commit will ship
  `apps/web/lib/local/powersync.js` to swap Dexie for `@powersync/web` on
  the read path. Until then the live system keeps running on Phase A
  Dexie + Phase C Supabase canonical — both green right now on humaner.me.

## 2026-05-10 (Local-First Phase E — Half-Wired)

- Osborn registered a PowerSync Cloud Free account (per 16 doc §8.E.1).
- Created the `powersync` PostgreSQL publication on Supabase project
  `pmdexudremfmsanuvnze`, scoped to `saved_urls`, `goals`,
  `calendar_events`, `tasks`, `goal_event_links`, and `goal_task_links`.
  `wal_level = logical` was already enabled by Supabase default.
- Wrote `apps/web/scripts/powersync/sync-rules.yaml` with the four
  bucket definitions (knowledge, goals, schedule, links) ready to paste
  into PowerSync Dashboard → Instance → Sync Rules.
- Remaining Phase E work needs the PowerSync UI:
  1. Connect Source DB (paste Supabase Direct Connection URI from
     Settings → Database → Connection string → URI).
  2. Enable Supabase Auth (paste Supabase JWT secret from
     Settings → API → JWT Settings).
  3. Save the sync rules YAML.
  4. Spin up the `@powersync/web` client in `apps/web` to replace Dexie.
  Steps 1-3 are UI-only; step 4 ships in its own commit when PowerSync
  is operational and we can verify replication.

## 2026-05-10 (Local-First Phase C — Live)

- **Phase C is shipped.** Goal Board and Schedule canonical truth now lives
  in Supabase Postgres (per ADR-014 / ADR-015). Notion stays attached as a
  read-only mirror that receives best-effort write-through updates from the
  compatibility shim — no UI change required.
- Applied `apps/web/scripts/migrations/0009-local-first-canonical.sql` to
  Supabase project `pmdexudremfmsanuvnze` (Osborn PA). All six tables
  (`goals`, `calendar_events`, `tasks`, `goal_event_links`,
  `goal_task_links`, `sync_log`) created with idempotent triggers.
- Ran `apps/web/scripts/notion-to-supabase-backfill.mjs`: 269/269 goal rows
  + 82/82 calendar_event rows upserted, keyed by `notion_page_id`. Sample
  smoke test (POST → PATCH → DB verify → cleanup) passed end-to-end.
- Set `LOCAL_FIRST_CANONICAL=enabled` on Vercel Production and redeployed
  https://humaner.me. `GET /api/life/goals` returns 269 rows; `GET
  /api/life/calendar?from=...&to=...` returns events from Supabase.
- Added shared services `apps/web/app/api/lib/services/canonical-goals.js`
  and `canonical-schedule.js`. The legacy `/api/notion-goals` and
  `/api/notion-schedule` routes are now compatibility shims:
  * Flag enabled → read/write Supabase + best-effort mirror to Notion
    (using the existing Notion service so the schema mapping stays in one
    place). `id` may be either a Supabase uuid OR a legacy Notion page id;
    the shim resolves both.
  * Flag disabled → original Notion-only path, unchanged.
- `/api/life/goals` and `/api/life/calendar` refactored to call the same
  shared services so there is one canonical CRUD path, two URLs.
- 6 new vitest cases in `__tests__/canonical-services.test.js` covering
  the goal + schedule wire-format mappers (boolean coercion, fallbacks,
  null timezone defaulting, time-clock split). Suite 31 files / 260 tests
  green.
- Frontend deliberately unchanged: components keep calling
  `/api/notion-goals` and `/api/notion-schedule`. The shim makes the
  cutover invisible.

## 2026-05-10 (Phase A/B/D shipped to humaner.me)

- All four Local-First commits (Phase A read cache, Phase B offline write
  queue, Phase D Markdown mirror, Phase C prep with flagged routes) deployed
  to production at https://humaner.me. Build and aliasing verified.
- Fixed an unrelated middleware bug surfaced during deploy: `/sw.js` was
  redirected to `/login` by the auth middleware, blocking Service Worker
  installation. Added `sw.js` and `icons` to the matcher exclude list.
- Phase A reads, Phase B writes, and Phase D Markdown are live. Phase C
  routes return 503 until `LOCAL_FIRST_CANONICAL=enabled` is set.
- Added `apps/web/scripts/notion-to-supabase-backfill.mjs`: idempotent
  upsert of Notion goals + schedule rows into the canonical Supabase
  tables (matched by `notion_page_id`). Requires
  `SUPABASE_SERVICE_ROLE_KEY` because the new tables sit behind RLS.
  `--dry-run` previews counts without writing.

## 2026-05-10 (Local-First Phase C — Prep)

- Wrote `apps/web/scripts/migrations/0009-local-first-canonical.sql` — DDL
  for goals / calendar_events / tasks / goal_event_links / goal_task_links /
  sync_log per 16 doc §4.1 and 05 data model. **Marked NOT YET APPLIED**;
  Osborn reviews before running in Supabase. No data backfill in this
  migration — that ships as a separate `notion-to-supabase-backfill.mjs` in
  the Phase C execution sprint.
- Added `apps/web/app/api/life/goals/route.js` and
  `apps/web/app/api/life/calendar/route.js` — feature-flagged canonical
  routes that read from Supabase when `LOCAL_FIRST_CANONICAL=enabled`.
  Until the flag flips, both routes return a 503 with a clear pointer to
  the migration. The legacy `/api/notion-*` routes remain authoritative.
- Added `apps/web/app/api/life/_canonical-flag.js` shared helper plus
  9 vitest cases verifying flag semantics, 503 envelope shape, and that
  GET/POST/PATCH all short-circuit before any Supabase call when the
  flag is off. Total suite 254/254 green.
- Wire format on the new routes mirrors the existing /api/notion-* shape
  ({ id, text/title, column, done, archived, ... }) so the web UI can be
  retargeted by env-var alone — no further frontend changes required.

## 2026-05-10 (Local-First Phase D — Markdown Mirror)

- Extended `apps/web/scripts/sync-queue.mjs` with two materializers:
  `materializeGoals` and `materializeSchedule`. Each tick (5min cron) now
  also writes goal cards and schedule events into the vault as
  `02-goals/<year>/<quarter>/<slug>-<id>.md` and
  `03-schedule/<YYYY-MM-DD>/<slug>-<id>.md` per
  `16_LOCAL_FIRST_ARCHITECTURE.md` §4.3.
- Default `OBSIDIAN_VAULT_PATH` changed from `~/obsidian-vault` to
  `~/Documents/osborn-vault` per ADR-016. Explicit env var overrides for
  legacy Mac mini deployments during the migration window.
- Added `apps/web/lib/local/materializers.js`: pure helpers for slug,
  short id, quarter label, canonical path, and frontmatter generation.
  Idempotency guard `shouldRewriteNote` strips the `updated:` line so the
  worker doesn't churn Obsidian Sync when nothing actually changed.
- Recorded Obsidian Sync subscription tier (annual, 100 GB / 10 vault
  slots) in ADR-016, prd.md, and 07_STORAGE_AND_FILE_STRUCTURE.md.
- 28 vitest cases for slug rules, quarter mapping, anchor priority, path
  policy, frontmatter shape, idempotency, and CRLF/LF normalization.
  Total suite 245/245 green.

## 2026-05-10 (Local-First Phase B)

- Shipped Phase B offline write queue per `16_LOCAL_FIRST_ARCHITECTURE.md` §8.
  Mutations on Goal Board, Schedule (drag/check/reschedule), and Knowledge
  (read/star/archive) now write to IndexedDB first, enqueue an HTTP replay,
  and surface success when the network round-trip completes.
- Added `apps/web/lib/local/outbox.js`: enqueue with same-key payload merge,
  serial replay with linear backoff (1s / 5s / 30s) and 3-attempt
  dead-letter, GC of synced rows after 30 minutes, and a subscribe channel
  used by `components/SyncStatus.jsx` to update without polling.
- Added `apps/web/components/OutboxReplay.jsx`: triggers replay on `online`,
  `visibilitychange`, `focus`, and a 30 s heartbeat. Registers
  `osborn-outbox-sync` Background Sync where supported (Chromium); gracefully
  no-ops on Safari which uses the foreground triggers.
- `apps/web/public/sw.js` now handles the `sync` event and broadcasts
  `osborn:outbox-replay` to open clients so the SW can wake replays without
  duplicating IDB access in the SW context.
- `components/SyncStatus.jsx` extended with three new states: pending count
  (amber), dead-letter count (red, clickable), and a dead-letter inspector
  modal with retry/discard per entry.
- 27 new vitest cases (outbox dedupe, replay, backoff, dead-letter
  promotion, retry/discard, gc, subscribe). Total suite now 217/217 green.

## 2026-05-10

- Fixed Schedule/Workspace agenda card drag: pointer-down now records the grab
  offset between the cursor and the card top, so the card stays anchored to the
  initial click point as it follows the pointer instead of jumping its top to
  the cursor Y on the first move. Symptom before fix: clicking a card on the
  Week Grid view caused it to "disappear" — for tall events the card snapped
  far below the visible viewport (and `addHours` could wrap end time past
  midnight), making it look gone.

## 2026-04-26

- Added Morning Focus architecture: shared Priority Resolver, today/tomorrow/
  this-week candidate pool, one-to-three ranked priorities, empty-state hiding,
  and immediate refresh behavior.
- Added direct `/morning` entry direction for Morning Focus / 晨间曜市.
- Replaced the calendar subscription placeholder token in Settings with the
  configured inbox token shown to the logged-in web client.
- Added mobile Life OS navigation direction: keep Goal Board and Schedule
  visible on phones, hide the large desktop Workspace tab from primary mobile
  navigation.
- Reconciled GStack, Superpowers, and Agent Skills as product, test, and
  interface review lenses for the next Life OS iteration.
- Updated canonical docs after the first post-architecture bug-fix cycle.
- Reframed Life OS as Calendar Skill + Goal Skill + OSBORN PA Shell instead of
  treating calendar as only a goal projection.
- Added `/calendar` and `/goal` direct-route direction.
- Added PlanWay-style shell composition: resizable split or side panel, goal to
  calendar drag, calendar to goal linking, and explicit link contracts.
- Added Google Calendar-inspired Calendar Skill requirements: day, 3-day, week,
  month views, Agenda, Event, Task, TimeBlock, and task side panel.
- Updated Goal Skill requirements toward Asana/Trello-style goals, milestones,
  action items, completion, achievement, archive, restore, and review history.
- Updated goal card interaction docs after implementation: upper-left completion
  circle, lower-left six-dot drag handle, upper-right archive/achievement icon,
  lower-right menu, minimum card height, and two-step done then archive flow.
- Recorded production deployment fixes: Git author alignment for Vercel team,
  explicit PATH for Vercel CLI builds, and production smoke checks.
- Recorded CI/build fixes: ESM Next config, XLSX namespace import, repository
  adapter expectation restore, translation batching exports, and portable
  governance scripts.
- Recorded Safari bundle release status: generated non-module popup artifact,
  no placeholder bundle shipping, and deployed manifest returning `200`.
- Implemented the first Life OS goal-schedule link contract:
  `createLifeLinkPayload`, `POST /api/life/links`, backend link service, Notion
  goal lookup support, and targeted tests.
- Added first-pass desktop goal card micro-interactions, then refined them into
  the current two-step flow where completed cards remain visible until explicit
  archive/achievement.
- Added capability-to-skill architecture: skills act as interfaces for planning,
  review, debugging, and operations while PA Cloud keeps canonical state.
- Added coupling strategy: tight at product/design level, loose at engineering
  contract level.
- Added latest architecture diagram concepts: seven-layer operating model,
  core value loop, and skill-backed documentation workflow for CEO/product,
  engineering, testing, and documentation review.
- Added Life OS priority adjustment, later superseded by the Calendar Skill /
  Goal Skill / OSBORN PA Shell model.
- Added desktop goal-schedule split workspace requirements, bidirectional drag,
  explicit goal-event/task links, and completion synchronization.
- Added Life OS optimization requirements from user feedback:
  Trello-style goal card micro-interactions, Beijing-time dynamic horizon
  rollover, Telegram and Feishu bot upgrades, terminal-specific web/mobile
  interaction modes, Google Calendar-inspired calendar structure, and long-term
  goal coverage.
- Added Life OS journeys, data model fields, command contract draft,
  implementation phases, task breakdown, test matrix, and ADRs.
- Created canonical OSBORN PA Cloud documentation set under
  `docs/osborn-pa-cloud/`.
- Added screenshot-aligned document names from `00_TERMINOLOGY_CONSISTENCY.md`
  through `15_CHANGELOG.md`.
- Consolidated current product direction, knowledge pipeline docs, architecture
  notes, security rules, implementation plan, test strategy, skills usage, and
  runbook into the new structure.
- Recorded that Agent Skills and Superpowers skill references are locally
  available.
- Recorded current GStack usage as local `.gstack` QA/product-review artifacts
  and upstream command concepts rather than production runtime dependencies.
- Added a release risk note for deployed Safari bundle assets returning 404.
