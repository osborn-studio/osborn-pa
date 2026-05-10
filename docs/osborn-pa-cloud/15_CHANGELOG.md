# 15 Changelog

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
