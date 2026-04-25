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

Status: Proposed

The deployed Safari bundle manifest and content bundle must be verified before
shipping clipper changes.

Context:

Local files exist under `apps/web/public/clipper-safari/`, but the deployed
`https://humaner.me/clipper-safari/manifest.json` was observed as 404.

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

Status: Proposed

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

Status: Proposed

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
