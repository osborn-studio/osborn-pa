# 14 Decisions

## ADR-001: PA Cloud Owns Canonical Memory

Status: Accepted

PA Cloud owns canonical identity, dedupe, path policy, summaries, tags, history,
and sync contracts. Obsidian is the durable local knowledge surface, not the
canonical database.

Consequences:

- Capture clients stay thin.
- Local files can be renamed or regenerated without changing identity.
- Future Brain modules integrate through APIs rather than vault scraping.

## ADR-002: Preserve Existing Save Status Semantics

Status: Accepted

The top-level `saved`, `queued`, and `duplicate` semantics remain stable while
canonical and materialization metadata are added.

Consequences:

- Existing clients keep working.
- New clients can use richer metadata.
- Refactors must avoid silently changing client-visible status behavior.

## ADR-003: Additive Frontmatter

Status: Accepted

Markdown notes should gain additive metadata such as `id`, `type`,
`canonical_path`, `source_name`, and `root_label` without removing legacy fields.

Consequences:

- Existing Obsidian notes stay readable.
- llm-wiki style memory can use richer provenance later.
- Migration can happen gradually.

## ADR-004: Safari Bundle Publishing Is a Release Gate

Status: Accepted

The deployed Safari bundle manifest and content bundle must be verified before
shipping clipper changes. Placeholder fallback bundles are not acceptable.

Context:

Local files exist under `apps/web/public/clipper-safari/`. The deployed
`https://osbornpa.com/clipper-safari/manifest.json` was previously observed as
404, then fixed and verified as `200` after production deployment.

## ADR-005: Life OS Uses Beijing-Time Dynamic Horizons

Status: Proposed

Life OS goal horizons should move according to Beijing time by default. Columns
such as today, tomorrow, this week, this month, this year, and lifetime are not
just static labels; they are time-aware planning projections.

Consequences:

- Goal rollover needs tests around `Asia/Shanghai` day boundaries.
- Goals need explicit rollover policy for automatic, manual, and pinned cases.
- Long-term goals need decomposition paths into shorter action items.

## ADR-006: Interaction Mode Depends on Terminal

Status: Proposed

Web should optimize for keyboard and mouse first, with voice as an accelerator.
Mobile should optimize for voice first, because small-screen drag interactions
are fragile for calendar and planning cards.

Consequences:

- Mobile Life OS flows should not require precise drag-and-drop.
- Voice command parsing becomes core product infrastructure.
- Web can still use hover, keyboard shortcuts, and Google Calendar-like drag
  interactions where they are ergonomic.

## ADR-007: Project Tracking and Standalone Calendar Are Secondary

Status: Superseded by ADR-010

Project tracking and standalone calendar modules remain accessible, but they are
not the current core of Life OS. Until their product shape matures, the primary
experience should focus on integrated goal and schedule planning.

Consequences:

- Entrances can move near Reader or remain in navigation as long as they do not
  dilute the core Life OS workspace.
- Implementation should avoid over-investing in project tracking before the
  goal-schedule loop is strong.
- Standalone calendar can exist, but the primary calendar value should surface
  inside the Life OS workspace.

## ADR-008: Desktop Life OS Centers on Goal-Schedule Coupling

Status: Superseded by ADR-010

On desktop, Life OS should expose goals and schedule together, support
bidirectional drag, and synchronize completion state across linked goals, tasks,
and events.

Consequences:

- The data model needs explicit `goal_event_links` and `goal_task_links`.
- Drag interactions are desktop-first and should not be forced onto mobile.
- Completion state requires clear sync rules to avoid surprising users.

## ADR-009: Capabilities Use Skills as Interfaces, Not State Stores

Status: Proposed

OSBORN PA Cloud should expose skills around capability domains such as Life OS,
Knowledge Reader, Capture Edge, Local Materializer, and Brain Adapter. These
skills guide planning, review, debugging, and operations, but they do not own
canonical state.

Consequences:

- Design can stay tightly coupled through shared vocabulary and rituals.
- Engineering stays loosely coupled through stable contracts and queues.
- Modules can be upgraded independently as long as their contracts remain stable.
- Skills can be replaced or improved without data migrations.

## ADR-010: Calendar and Goal Are Independent Skills Composed by PA Shell

Status: Accepted

Calendar Skill and Goal Skill are first-class Life OS modules. Calendar Skill
should be directly reachable at `/calendar` and should aim for Google
Calendar-quality or better scheduling, task side panel, agenda, event, and time
block behavior. Goal Skill should be directly reachable at `/goal` and should
own Asana/Trello-style goals, milestones, action items, completion,
achievement, archive, and review history.

OSBORN PA Shell composes the two modules into a PlanWay-style workspace through
resizable panels, drag/drop intent contracts, and explicit link records. Shell
composition must not require either skill to own the other's internal state.

Consequences:

- `/calendar`, `/goal`, and `/` become distinct product surfaces.
- `goal_event_links` and `goal_task_links` become cross-skill contracts.
- Calendar can create Agenda, Event, Task, and TimeBlock objects without goals.
- Goals can exist and be reviewed without calendar scheduling.
- The integrated desktop workspace can still feel tightly coupled because the
  shell owns the choreography.

## ADR-011: Goal Completion and Achievement Are Separate User Actions

Status: Accepted

Goal card completion is a two-step interaction. Clicking the upper-left circle
marks a goal `done` and leaves the card visible with a check mark. Clicking the
upper-right archive/achievement icon then removes the card from active planning
and preserves it in review/history.

Consequences:

- Done cards remain visible until explicitly archived or achieved.
- The upper-left completion circle, lower-left six-dot drag handle, upper-right
  archive/achievement icon, and lower-right menu must not overlap.
- One-line cards need a minimum height so controls remain usable.
- Completion sync should operate on explicit link records, not on visual card
  disappearance.

## ADR-012: Deployment Attribution Is Part of Release Readiness

Status: Accepted

Production deployment can fail even when code, build, and GitHub Actions pass if
Vercel rejects the Git commit author as outside the project team. The local repo
on this MacBook Pro must use the GitHub/Vercel team identity
`gilosbornhello`.

Consequences:

- New development machines must verify `git config user.name` and
  `git config user.email`.
- Vercel deployment metadata should be inspected when production does not update.
- Release runbooks must include deployment attribution checks.

## ADR-014: Sync Engine — A → C Progressive (custom outbox now, PowerSync later)

Status: Accepted (2026-05-10)

Mapping: this ADR is the canonical record for the user-requested "ADR-006 同步
引擎渐进路线" decision in `16_LOCAL_FIRST_ARCHITECTURE.md` §10. The classical
ADR slots 006–009 in this file already document earlier interaction-mode and
skill-boundary decisions and are kept intact.

OSBORN PA does not adopt PowerSync directly and does not adopt CRDTs. Instead,
the sync engine evolves in two named hops:

- Phases A and B build an in-house lightweight queue: IndexedDB (Dexie)
  + Service Worker App Shell + outbox table + Background Sync replay.
- Phase C migrates Goal/Schedule canonical truth out of Notion into Supabase.
- Phase E (after Phase C) **upgrades** the web client to PowerSync + SQLite
  WASM. Phase B's outbox remains as a fallback for PowerSync outages.

Consequences:

- We start with a low-dependency design that fits a single-user product.
- We avoid running two parallel sync stacks while Notion is still the truth
  source.
- The Phase E upgrade is no longer "evaluation"; it is committed work, with
  Phase C as its prerequisite.
- CRDTs are explicitly out of scope for this single-user, single-author model.

References: `16_LOCAL_FIRST_ARCHITECTURE.md` §5.2; PowerSync's
[Why Cinapse Moved Away From CRDTs](https://www.powersync.com/blog/why-cinapse-moved-away-from-crdts-for-sync).

## ADR-015: Notion Becomes a Read-Only Mirror

Status: Accepted (2026-05-10)

Mapping: user-requested "ADR-007 Notion 降级" decision in
`16_LOCAL_FIRST_ARCHITECTURE.md` §10.

Once Phase C migrates Goal/Schedule canonical state into Supabase, Notion is
demoted to a permanent **read-only output mirror**. The osbornpa.com web
frontend stops writing to Notion. A Supabase → Notion worker
(`scripts/sync-queue.mjs` extension) keeps the mirror fresh in one direction.

Consequences:

- The "Notion is down → osbornpa.com is down" failure mode is eliminated.
- Mobile users keep a fallback read surface via the official Notion app, even
  when osbornpa.com is inaccessible.
- The `notion_page_id` column on canonical tables is preserved long-term as a
  back-reference and audit trail.
- Phase A code may still call `/api/notion-goals` and `/api/notion-schedule`;
  Phase C wraps those routes as compatibility shims and Phase E may decommission
  the shim depending on adoption.

## ADR-016: Vault Sync via Obsidian Sync (paid) + Daily Git Cold Backup

Status: Accepted (2026-05-10)

Mapping: user-requested "ADR-008 Vault 同步" decision in
`16_LOCAL_FIRST_ARCHITECTURE.md` §10.

The Obsidian vault root moves to `~/Documents/osborn-vault/` (not iCloud) and
multi-device sync is delegated to the official Obsidian Sync paid service.
Subscription tier provisioned 2026-05-10: **annual plan with 100 GB storage
and 10 vault slots** — well above near-term Knowledge / Goal / Schedule
materialization needs and leaves room for additional Brain / Reader / Diary
vaults without re-tiering. A daily cron pushes the canonical vault to a
private GitHub repo as cold backup and as an AI retrieval corpus.

Consequences:

- Mac Pro / iPad / iPhone get end-to-end encrypted, conflict-aware vault sync
  out of the box.
- iCloud is not used for vault transport, eliminating a known class of
  large-vault propagation delays and cross-platform reachability issues.
- `OBSIDIAN_VAULT_PATH` operators on Mac mini must point to the new path; a
  short migration window may run with both paths symlinked.
- The 10-vault budget allows separate vaults for sensitive surfaces (e.g. a
  finance vault distinct from the main Knowledge vault) without paying twice.
  Adopt new vault slots only when the data domain is actually distinct.
- Cold backup gives us a recovery path when Obsidian Sync has an outage and
  doubles as input to future RAG pipelines.

## ADR-017: Capacitor Mobile Shell Deferred to Phase G (trigger-driven)

Status: Accepted (2026-05-10)

Mapping: user-requested "ADR-009 暂不上 Capacitor" decision in
`16_LOCAL_FIRST_ARCHITECTURE.md` §10.

Capacitor is **not** part of the current roadmap. PWA + Add-to-Home-Screen +
Obsidian Sync covers ~80% of mobile use cases without native builds. Phase G
is reserved for the Capacitor shell and only starts when **any** of the
following triggers fires:

- Sustained iOS Background Sync delays cause queue replay regressions.
- The product needs true offline push notifications.
- Biometric (Face ID / Touch ID) unlock becomes a requirement.
- We need App Store distribution for family or team users.
- Background geolocation or HealthKit data ingestion is needed.

Trigger review cadence: quarterly.

Consequences:

- Engineering avoids investing in a native shell that current usage does not
  justify.
- Web team stays focused on Phase A → F gains, which already cover offline
  read/write and durable Obsidian surface.
- A "Phase G readiness" review is scheduled each quarter to check trigger
  signals — no spontaneous green-light.

## ADR-013: Morning Focus Uses a Shared Priority Resolver

Status: Proposed

Morning Focus should exist as a meaningful Life OS surface. It should inspect
active goals across today, tomorrow, and this week, rank the most important
candidates, and show up to three priorities. If the current weekly pool has no
active candidates, the surface should hide.

This ranking should live in a shared Priority Resolver or `/api/life/priorities`
contract, not inside a single UI component.

Consequences:

- Morning Focus can be reused by web, mobile, Telegram, Feishu, and future
  agents.
- Ranking can start deterministic and later add explicit priority fields,
  due-date pressure, review history, or AI explanation.
- Empty state, one-priority state, three-priority state, and refresh behavior
  need tests.
- Mobile keeps Goal Board and Schedule visible but hides the desktop Workspace
  tab until a mobile-native workspace exists.

## ADR-018: Project Module Becomes a Priority Matrix

Status: Proposed (2026-05-17)

The project management module should move away from detailed task/Gantt
management as its primary purpose. Its new first-class job is macro project
portfolio and stakeholder priority judgment based on importance, urgency, and
derived priority.

Consequences:

- The primary UI becomes a draggable importance/urgency matrix plus a generated
  priority table.
- Gantt/timeline details can remain as secondary or historical views, but should
  not drive the module's product direction.
- Dynamic priority scoring must preserve manual user placement and explain
  derived urgency changes.
- Detailed execution and code-level tracking belong to future specialist agents
  or Goal/Calendar contracts, not this module.

Reference: `25_PROJECT_PRIORITY_MATRIX_DESIGN.md`.
