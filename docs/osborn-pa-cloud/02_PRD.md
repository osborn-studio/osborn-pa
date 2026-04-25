# 02 PRD

## Objective

Refactor OSBORN PA Cloud into a coherent full-stack system where Life OS,
Knowledge Reader, capture clients, local materialization, and future Brain
integration have explicit boundaries.

## Users

Primary user: Gil / OSBORN.

The product is optimized for one power user who works across web, mobile,
Telegram, WeChat, Obsidian, and AI coding agents.

## Goals

- Keep `humaner.me` as the private personal command center.
- Make Life OS the core personal operating layer for goals, tasks, schedule,
  reviews, and action items.
- Keep project tracking and standalone calendar modules available as secondary
  entry points while their product shape remains unsettled.
- Improve the web goal board with Trello-quality micro-interactions for
  completion, achievement, and archive flows.
- Redesign desktop Life OS as an integrated goal-schedule workspace instead of
  two isolated panels.
- Introduce a Beijing-time dynamic timeline so goals move across today,
  tomorrow, week, month, year, and lifetime horizons as time passes.
- Upgrade Telegram and Feishu bot integrations so Life OS can be controlled
  deeply from multiple communication platforms.
- Optimize interaction modes by terminal: keyboard/mouse first on web, voice
  first on mobile.
- Keep `/api/knowledge-save` as the canonical ingest entrypoint.
- Make every save produce or reuse a stable canonical cloud record.
- Keep current `saved`, `queued`, and `duplicate` semantics.
- Standardize Markdown and frontmatter across save, queue sync, and imports.
- Prepare Knowledge Reader to become a detachable Brain module later.
- Make public clipper bundle publishing reliable and verifiable.

## Non-Goals

- No browser-owned vault path policy.
- No duplicate detection based only on local vault state.
- No immediate replacement of Obsidian.
- No large schema churn when additive metadata works.
- No public multi-user product scope in this phase.

## Success Criteria

- Goal cards expose hover actions: complete check circle, Achieve affordance,
  archive/achievement flow, and automatic removal from the active column after
  completion.
- Desktop Life OS lets the user see goals and schedule together in a split
  workspace, drag goals into schedule slots, drag schedule items back into goal
  context, and keep completion state synchronized.
- Time-based goals roll forward according to Beijing time without requiring
  manual drag-and-drop.
- Mobile users can perform common Life OS operations by voice instead of
  dragging small calendar or goal cards.
- Telegram and Feishu can both create, update, query, and review goals and
  schedule items through the same Life OS API contracts.
- A captured URL or text returns canonical metadata from PA Cloud.
- Duplicate saves deep-link back to an existing reader item.
- Mac mini offline capture never loses data.
- Local materializer can write or update Obsidian notes idempotently.
- Safari bundle manifest and content bundle are deployed and verifiable.
- New docs make ownership boundaries obvious to humans and agents.

## Key Screens

- `/`: Life OS command center.
- `/knowledge`: Knowledge Reader.
- `/clip`: Manual clip page.
- `/portal`: Agent command center.
- `/login`: private access gate.

Secondary entry points:

- Project tracking: keep discoverable, but do not let it dominate the Life OS
  core until its purpose is sharper.
- Standalone calendar: keep discoverable, but optimize the primary Life OS
  experience around goal-schedule integration.

## Life OS Product Requirements

### Goal Board Interaction

The current goal board can continue to borrow the broad Trello board metaphor,
but the web interaction should adopt finer card-level affordances:

- On hover, show a completion circle in the card's upper-left corner.
- Clicking the circle marks the goal done.
- Show an Achieve/archive affordance in the upper-right corner when the goal can
  be moved out of active planning.
- Once completed or achieved, automatically remove the card from the current
  active column and preserve it in review/history.

### Desktop Goal-Schedule Workspace

The desktop web experience should connect goals and schedule directly. The
current separation makes planning feel fragmented.

Design direction:

- Use a split workspace that can be left-right or top-bottom depending on screen
  width.
- Keep goals visible while the user edits the schedule.
- Keep schedule visible while the user prioritizes goals.
- Support dragging a goal into a schedule slot to create or link a calendar
  event.
- Support dragging a schedule item into a goal to create or attach an action
  item.
- When a goal is marked complete, linked schedule cards should automatically
  reflect the completed state.
- When a linked schedule card is marked complete, the corresponding goal or
  action item should update.

This interaction is a core Life OS productivity loop, not a decorative detail.

### Dynamic Timeline

Life OS should treat time horizons as dynamic, not static labels. Beijing time
is the default clock for horizon transitions.

Examples:

- Tomorrow goals become today goals after the Beijing day boundary.
- This-week goals should surface into tomorrow or today as their due window
  approaches.
- Long-term goals should be periodically reviewed and decomposed into monthly,
  weekly, and daily action items.

### Multi-Platform Control

Telegram and Feishu should both become first-class command surfaces for Life OS.
The same intent should produce the same canonical action regardless of entry
platform.

### Terminal-Specific UX

- Web: keyboard and mouse first; voice is an accelerator.
- Mobile: voice first; touch interactions should avoid precision dragging where
  screen size makes calendar cards cumbersome.
- Web and mobile may use separate UI logic if that produces better interaction
  quality. Consistency should happen at the API and data model layer, not by
  forcing identical layouts.

### Calendar Design Direction

Google Calendar is the preferred reference for calendar structure and detail
quality. Better designs may replace it, but any replacement should preserve
scanability, predictable time grids, and fast event manipulation.
