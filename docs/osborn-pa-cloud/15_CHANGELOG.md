# 15 Changelog

## 2026-04-26

- Implemented the first Life OS goal-schedule link contract:
  `createLifeLinkPayload`, `POST /api/life/links`, backend link service, Notion
  goal lookup support, and targeted tests.
- Added first-pass desktop goal card micro-interactions: hover completion
  circle, Achieve/archive affordance, and completed-card removal from active
  columns.
- Added capability-to-skill architecture: skills act as interfaces for planning,
  review, debugging, and operations while PA Cloud keeps canonical state.
- Added coupling strategy: tight at product/design level, loose at engineering
  contract level.
- Added latest architecture diagram concepts: seven-layer operating model,
  core value loop, and skill-backed documentation workflow for CEO/product,
  engineering, testing, and documentation review.
- Added Life OS priority adjustment: project tracking and standalone calendar
  stay accessible but secondary while their product shape remains unsettled.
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
- Recorded that GStack was requested as a reference but was not found in local
  visible skill directories during this pass.
- Added a release risk note for deployed Safari bundle assets returning 404.
