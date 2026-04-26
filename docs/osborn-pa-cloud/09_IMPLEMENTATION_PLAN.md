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
