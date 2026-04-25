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

- Keep project tracking and standalone calendar entrances visible but secondary
  while their product roles remain lower priority.
- Redesign desktop Life OS around a goal-schedule split workspace.
- Add bidirectional drag between goals and schedule items.
- Add completion synchronization between linked goals, tasks, and events.
- Upgrade the web goal board with hover completion and Achieve/archive
  micro-interactions.
- Add Beijing-time dynamic horizon rollover for today, tomorrow, week, month,
  year, and lifetime planning.
- Define canonical Life OS command contracts for web, mobile voice, Telegram,
  and Feishu.
- Align calendar structure with Google Calendar-style scanability and fast event
  manipulation.

## Phase 4: Local Materializer

- Promote `scripts/sync-queue.mjs` into an explicit materializer component.
- Track materialization state separately from save state.
- Make WeChat pending extraction and image processing observable.
- Add idempotent note update rules keyed by canonical ID.

## Phase 5: Capture Reliability

- Fix Safari public bundle deployment.
- Add remote verification to release checks.
- Keep Chrome/Safari/Telegram/WeChat clients thin.
- Standardize client diagnostics around status, duplicate, and deep links.

## Phase 6: Brain Adapter

- Extract reader-facing contracts for future OSBORN Brain / Osbone.
- Avoid coupling the future Brain module directly to Obsidian or raw tables.
- Add review queue and memory export contracts when the current reader is stable.
