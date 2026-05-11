# 15 Changelog

## 2026-05-10 (Phase E-4 — @powersync/web client wired in shadow mode)

- Osborn finished the four PowerSync Dashboard clicks on the **Development**
  instance: Source DB connection, Supabase Auth (JWT secret), and the sync
  rules (translated to the new `streams:` compiler syntax in
  `be57aaa`). Dev instance URL is now live; production instance not yet
  created.
- This commit ships the client-side wiring that Phase E has been waiting
  for, **but in shadow mode** rather than a full repo swap:
  * `apps/web/lib/local/powersync.js` — `PowerSyncDatabase` singleton with
    a `Schema` mirroring `saved_urls`, `goals`, and `calendar_events`,
    plus a `HumanerConnector` whose `fetchCredentials()` hits the new
    `/api/powersync-token` endpoint. `uploadData()` is intentionally a
    no-op for now — Phase E-4 is read-only shadow mode.
  * `apps/web/lib/local/powersync-config.js` — feature flag
    (`NEXT_PUBLIC_POWERSYNC_ENABLED`) + URL resolver. Default OFF so
    production keeps reading Dexie until Osborn explicitly opts in.
  * `apps/web/app/api/powersync-token/route.js` — mints a 1-hour
    Supabase-compatible JWT (HS256, signed with `SUPABASE_JWT_SECRET`,
    issuer = `${SUPABASE_URL}/auth/v1`, aud = `authenticated`,
    sub = `osborn`). Accepts either a `humaner_session` cookie or
    `Bearer INBOX_TOKEN`. `Cache-Control: no-store` so proxies never
    cache a stale token.
  * `apps/web/components/PowerSyncBoot.jsx` — client component mounted
    in `app/layout.js` that calls `ensurePowerSyncConnected()` once on
    page load when the flag is on. Renders nothing; logs the result so
    we can diagnose from DevTools.
- Why shadow mode (not a swap): the existing repos (`lib/local/repos/*`)
  still read from Dexie, so UI behaviour is unchanged. Once we verify
  that PowerSync's local SQLite mirror (`osborn_pa_powersync.db` in OPFS)
  fills up with the expected rows from the dev instance, Phase E-5 will
  swap repo reads from Dexie to PowerSync's SQLite. Phase E-6 will route
  writes through PowerSync's CRUD queue instead of the outbox.
- Dependencies added to `apps/web`: `@powersync/web`,
  `@journeyapps/wa-sqlite`, `jose`.
- New env vars in `.env.example`: `NEXT_PUBLIC_POWERSYNC_URL`,
  `NEXT_PUBLIC_POWERSYNC_ENABLED`, `SUPABASE_JWT_SECRET`.
- 18 new vitest cases across `__tests__/powersync-token.test.js` and
  `__tests__/powersync-config.test.js` covering 401/503 paths, JWT
  signature + claims verification, flag parsing, and URL resolution.
- **Not in this commit (deliberately)**:
  * Production PowerSync instance — still on Osborn to create when
    convenient. Dev validates the wiring is sound.
  * `/api/sync/upload` write-back path — Phase E-6.
  * Repo swap to read from PowerSync SQLite — Phase E-5.
  * RLS rules on `saved_urls`/`goals`/`calendar_events` — single-user app
    relies on the JWT `sub` claim being trusted; multi-user lands later.
- Activation steps for local dev (after merging this PR):
  1. `cp .env.example .env.local`
  2. Fill `NEXT_PUBLIC_POWERSYNC_URL=https://6a00f8778d064eb85ee9f9ee.powersync.journeyapps.com`
  3. Fill `SUPABASE_JWT_SECRET=<copy from Supabase → Settings → API → JWT Settings>`
  4. Set `NEXT_PUBLIC_POWERSYNC_ENABLED=true`
  5. `npm run dev` → DevTools console should show
     `[powersync-boot] connected …`. DevTools → Application → IndexedDB
     should show `osborn_pa_powersync.db` populating.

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
