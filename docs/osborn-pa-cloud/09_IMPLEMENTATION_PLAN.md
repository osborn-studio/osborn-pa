# 09 Implementation Plan

## Goal

Refactor OSBORN PA Cloud documentation and architecture in place, while keeping
current APIs and clients working.

## Phase 1: Documentation and Boundaries

- Create canonical docs in `docs/osborn-pa-cloud/`.
- Mark old docs as source references rather than active specs.
- Define terminology, ownership boundaries, and API contracts.
- Record architecture decisions in `14_DECISIONS.md`.

## Phase 2: Knowledge Canonical Layer

- Keep `/api/knowledge-save` as the only canonical ingest endpoint.
- Make canonical response fields stable for all clients.
- Make `buildKnowledgeMarkdown` the single Markdown/frontmatter path.
- Align import and queue sync flows with the same metadata contract.

## Phase 3: Life OS Core

- Promote Calendar Skill and Goal Skill as independent direct modules with
  `/calendar` and `/goal` routes.
- Redesign desktop Life OS around OSBORN PA Shell, where Calendar Skill and Goal
  Skill can be composed in a resizable split workspace or side panel.
- Add bidirectional drag between goals and schedule items.
- Add completion synchronization between linked goals, tasks, and events.
- Keep project tracking, Morning, Reader, daily summary, Knowledge, and small AI
  tools discoverable in compact top-right or side utility navigation.
- Restore Morning Focus as a shell-owned priority surface backed by a shared
  resolver over today, tomorrow, and this-week goals.
- Hide the desktop split Workspace from primary mobile navigation while keeping
  Goal Board and Schedule visible on mobile.
- Upgrade the web goal board with four-corner micro-interactions: completion
  circle, drag handle, archive/achievement icon, and more menu.
- Preserve the two-step completion flow: check as done first, archive or achieve
  second.
- Add Beijing-time dynamic horizon rollover for today, tomorrow, week, month,
  year, and lifetime planning.
- Define canonical Life OS command contracts for web, mobile voice, Telegram,
  and Feishu.
- Align calendar structure with Google Calendar-style scanability and fast event
  manipulation, while keeping Calendar Skill stronger than a simple projection
  of goals.

## Phase 3A: Shipping Baseline Already Completed

- `POST /api/life/links` exists and is deployed.
- Shared SDK payload builder `createLifeLinkPayload` exists.
- Web production build was unblocked by ESM-compatible Next config and XLSX
  import fixes.
- Governance scripts were made portable across Mac mini and MacBook Pro paths.
- Goal card quick actions were refined and deployed.
- Completed goal cards now remain visible until the user archives/achieves them.
- Vercel production deployment works from this MacBook Pro after aligning the
  local Git author with the Vercel team identity.

## Phase 4: Local Materializer

- Introduce `/api/life/priorities` or an equivalent shared server/service
  resolver once the first in-memory Morning Focus behavior is stable.
- Promote `scripts/sync-queue.mjs` into an explicit materializer component.
- Track materialization state separately from save state.
- Make WeChat pending extraction and image processing observable.
- Add idempotent note update rules keyed by canonical ID.

## Phase 5: Capture Reliability

- Keep Safari public bundle deployment verified locally and remotely.
- Add remote verification to release checks.
- Keep Chrome/Safari/Telegram/WeChat clients thin.
- Standardize client diagnostics around status, duplicate, and deep links.

## Phase 6: Brain Adapter

- Extract reader-facing contracts for future OSBORN Brain / Osbone.
- Avoid coupling the future Brain module directly to Obsidian or raw tables.
- Add review queue and memory export contracts when the current reader is stable.

## Phase 7: Verification and Product Review

- Add resolver tests for empty, one-horizon, and three-horizon Morning Focus
  cases.
- Add responsive navigation tests or browser QA proving Workspace is hidden on
  mobile while Goal Board and Schedule remain accessible.
- Run a GStack-style product review, Superpowers-style test review, and Agent
  Skills-style API/documentation review before treating the Life OS iteration as
  complete.

## Local-First Roadmap (Phases A → G)

Adopted 2026-05-10 per `16_LOCAL_FIRST_ARCHITECTURE.md` §8. Phases A through G
run **in addition to** the legacy Phase 1–7 plan above; they own the
local-first evolution of the same product surface. Each phase delivers
independent value and can be paused without breaking earlier work.

### Phase A · Local Read Cache (current — 2-3 weeks, three boards in parallel)

Decision: Knowledge / Goal / Schedule kick off together, no sequencing.

- Add `dexie` to `apps/web` dependencies; create `apps/web/lib/local/db.js`
  with schema v1 (knowledge / goals / schedule / outbox / sync_state).
- Add three repos in `apps/web/lib/local/repos/{knowledge,goal,schedule}.js`
  using a stale-while-revalidate pattern: read IDB first, fetch remote in the
  background, merge fresh rows back into IDB.
- Wrap fetch sites in `app/knowledge/page.js`, `components/DailyScheduleView.jsx`,
  `WeekGridView.jsx`, `WeekScheduleView.jsx`, `GoalBoard.jsx`, and
  `TideCalendar.jsx` to go through the repos (additive — no existing API
  contract changes).
- Register `apps/web/public/sw.js` via `components/SwRegister.jsx`. App Shell
  cache-first, `/api/*` network-first; offline fallbacks come from the IDB
  repo, not the SW.
- Ship `components/SyncStatus.jsx` floating badge ("上次同步 xx 秒前 / 离线模式").
- Vitest coverage for db / repos / outbox without real network.
- Acceptance: with DevTools → Application → Service Workers → Offline ticked,
  refreshing each of the three tabs renders the last successful payload.

### Phase B · Offline Write Queue (2-3 weeks)

- outbox replay (attempts / backoff / dead-letter).
- Wrap mutating fetch sites with `outbox.enqueue(...)` so every PATCH/POST/DELETE
  goes into the queue first.
- Background Sync API on Chromium; foreground `visibilitychange` flush on
  Safari.
- UI counter "待同步 N 条" + failed-queue inspector.
- Acceptance: Airplane mode for 5 minutes, drag three events and edit two
  goals, reconnect → all changes flow into the cloud within 30s.

### Phase C · Goal/Schedule Migrate Off Notion (4 weeks)

- Supabase migration for `goals`, `calendar_events`, `tasks`, `goal_event_links`,
  `goal_task_links`, `sync_log`.
- Refactor `/api/life/*` to read/write the new tables; wrap legacy
  `/api/notion-goals` and `/api/notion-schedule` as compatibility shims that
  delegate to the new layer.
- One-shot migration script copies Notion DB rows into Supabase, preserving
  `notion_page_id` for back-references.
- Add `/api/sync/changes?since=<cursor>` incremental endpoint.
- Spin up the Notion **read-only mirror worker** (Supabase → Notion one-way).
- Acceptance: deleting `NOTION_*` env vars from Vercel does not break the app;
  Notion DB still receives mirror updates from the worker.

### Phase D · Markdown Mirror Expansion (2 weeks, can run in parallel with C)

- Extend `scripts/sync-queue.mjs` with `goals` and `schedule` materializers
  honoring frontmatter rules in `16_LOCAL_FIRST_ARCHITECTURE.md` §4.3.
- Vault root migrates to `~/Documents/osborn-vault`; daily git push enabled.
- Acceptance: an iPad in airplane mode shows today's schedule and this week's
  goals in Obsidian via Obsidian Sync.

### Phase E · Upgrade to PowerSync (6-8 weeks, decided)

- Deploy PowerSync Service alongside Supabase.
- Swap web client storage from Dexie to `@powersync/web` + SQLite WASM.
- Keep Phase B outbox as a fallback layer for PowerSync outages.
- Acceptance: drag three events on iPad Safari, disconnect for 5 minutes,
  reconnect — data converges into Mac Pro browser without manual replay.

### Phase F · Obsidian Reverse Flow (4 weeks)

- osborn-brain (Tauri) gains a vault watcher that diffs frontmatter changes.
- Server endpoint `/api/sync/upsert-from-vault` accepts whitelisted field
  changes and runs explicit conflict resolution.
- UI shows "remote has newer version" prompts rather than silent overwrite.

### Phase G · Capacitor Mobile Shell (deferred — trigger-driven)

Decision: not started. Re-evaluated quarterly. Triggers (any one is sufficient):

- Sustained iOS background-sync delays (Safari has no Background Sync API).
- Need for true offline push notifications.
- Face ID / Touch ID unlock requirement.
- App Store distribution to family/team.
- Background geolocation or HealthKit access.

Until at least one trigger fires, **do not invest** beyond design notes.

## Phase A Acceptance Checklist (current sprint)

Source: `16_LOCAL_FIRST_ARCHITECTURE.md` §8 Phase A, §10 decisions.

- [ ] `apps/web/package.json` adds `dexie` (and `fake-indexeddb` for tests).
- [ ] `apps/web/lib/local/db.js` opens DB v1 with five stores.
- [ ] `apps/web/lib/local/repos/knowledge.js` exposes
      `listArticles({ filters }) → { fromCache, refresh() }` SWR contract.
- [ ] `apps/web/lib/local/repos/goal.js` exposes `listGoals() → { fromCache, refresh() }`.
- [ ] `apps/web/lib/local/repos/schedule.js` exposes
      `listEvents({ from, to, date }) → { fromCache, refresh() }`.
- [ ] Six UI sites read via repos. Existing API contract unchanged.
- [ ] `apps/web/public/sw.js` and `components/SwRegister.jsx` register without
      blocking the build; SW disabled in development.
- [ ] `components/SyncStatus.jsx` mounted in the global shell.
- [ ] Vitest covers db / repos / outbox happy paths and offline fallback.
- [ ] `npm run lint` and `npm test` both green.
- [ ] One commit `feat: phase a local-first read cache` (no push).
