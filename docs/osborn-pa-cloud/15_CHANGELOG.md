# 15 Changelog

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
