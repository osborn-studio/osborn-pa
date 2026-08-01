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

- Keep `osbornpa.com` as the private personal command center.
- Make Life OS the core personal operating layer for goals, tasks, schedule,
  reviews, and action items.
- Treat Calendar Skill and Goal Skill as independent first-class Life OS
  modules, each with its own direct route and complete product surface.
- Use OSBORN PA Shell to combine Calendar Skill and Goal Skill into an
  integrated PlanWay-style planning workspace.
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

- `/calendar` exposes a complete Calendar Skill with day, 3-day, week, and
  month planning, agenda/event/task creation, task sidebar support, time blocks,
  and Google Calendar-quality scanning and drag manipulation.
- `/goal` exposes a complete Goal Skill with Asana/Trello-style boards,
  goal/action/milestone states, completion, achievement, archive, review, and
  long-term decomposition.
- `/` exposes OSBORN PA Shell, where Calendar Skill and Goal Skill can appear in
  a resizable split layout or side panel and link through explicit contracts.
- Morning Focus surfaces the most important active goals from today, tomorrow,
  and this week, hides when the current weekly pool is empty, and refreshes
  immediately when the user requests a new priority scan.
- Goal cards expose four-corner desktop affordances: upper-left completion
  circle, lower-left six-dot drag handle, upper-right archive/achievement icon
  after completion, and lower-right more menu. Completion and archive are a
  two-step flow: check first, archive/achieve second.
- Desktop Life OS lets the user see goals and schedule together, drag goals into
  calendar time slots, drag schedule items back into goal context, and keep
  completion state synchronized without collapsing module ownership.
- Time-based goals roll forward according to Beijing time without requiring
  manual drag-and-drop.
- Mobile users can perform common Life OS operations by voice instead of
  dragging small calendar or goal cards.
- Mobile navigation keeps Goal Board and Schedule visible while hiding the large
  split Workspace, because Workspace is a desktop orchestration surface.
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

First-class Life OS skill entry points:

- `/calendar`: direct Calendar Skill entry.
- `/goal`: direct Goal Skill entry.
- `/morning`: direct Morning Focus / 晨间曜市 entry.

Secondary or utility entry points:

- Project tracking: keep discoverable, but keep it visually secondary until its
  purpose is sharper.
- Morning ritual, daily summary, Reader, Knowledge, and small AI tools: move
  toward a compact top-right or side utility cluster inside OSBORN PA Shell.

## Life OS Product Requirements

### Goal Board Interaction

The current goal board can continue to borrow the broad Trello board metaphor,
but the web interaction should adopt finer card-level affordances:

- On hover, show a completion circle in the card's upper-left corner.
- Keep the six-dot drag handle in the lower-left corner so it does not compete
  with the completion affordance.
- Keep the more menu in the lower-right corner.
- Clicking the circle marks the goal done and shows a check mark.
- After a goal is done, show an archive/achievement icon in the upper-right
  corner.
- Only clicking the upper-right archive/achievement icon removes the card from
  active planning and preserves it in review/history.
- A one-line card must still have enough minimum height to show all four
  controls without crowding the text.

### Calendar Skill

Calendar Skill is a complete independent module, not just a projection of the
goal board.

Requirements:

- Direct route: `/calendar`.
- Views: day, 3-day, week, and month in the first complete version; agenda and
  schedule views may follow.
- Objects: Agenda, Event, Task, TimeBlock.
- Task support: a side panel similar to Google Tasks, with task creation from
  the calendar surface and task visibility on relevant dates.
- Interaction: click empty time slot to create; drag to reschedule; resize to
  change duration; drag external goal/action cards into time slots. Drag must
  feel "card sticks to cursor": the cursor's relative position inside the card
  at pointer-down must be preserved as the card follows the pointer; the card
  must not jump so that its top snaps to the cursor Y.
- Baseline reference: Google Calendar for density, scanning, event editing,
  keyboard/mouse ergonomics, and task side panel. The product goal is to exceed
  Google Calendar where personal AI and goal linkage create leverage.

### Goal Skill

Goal Skill is a complete independent module.

Requirements:

- Direct route: `/goal`.
- Asana/Trello-style board experience for goals, milestones, action items, and
  review states.
- Long-term goals can decompose into year, month, week, day, and action items.
- Completion, achievement, archive, restore, and review history are first-class
  flows.
- Goal cards can be scheduled into Calendar Skill, but scheduling must use link
  contracts rather than embedding calendar implementation details in Goal Skill.

### Desktop Goal-Schedule Workspace

The desktop web experience should connect Calendar Skill and Goal Skill inside
OSBORN PA Shell. The current separation makes planning feel fragmented, but the
fix is orchestration rather than merging both modules into one internal system.

Design direction:

- Use a resizable split workspace or draggable side panel that can show Calendar
  and Goal together.
- Keep goals visible while the user edits the schedule.
- Keep schedule visible while the user prioritizes goals.
- Support dragging a goal into a calendar slot to create a schedule link and
  due/start/end time metadata.
- Support dragging a calendar task/event into a goal to create or attach an
  action item.
- When a goal is marked complete, linked schedule cards should automatically
  reflect the completed state.
- When a linked schedule card is marked complete, the corresponding goal or
  action item should update.

This interaction is a core Life OS productivity loop, not a decorative detail.

### Morning Focus

Morning Focus should help the user decide what matters now, using the Goal Skill
pool rather than a separate task list.

Requirements:

- Query active, non-archived goals from `today`, `tomorrow`, and `this_week`.
- Hide the Morning Focus surface when there are no active candidates in the
  current weekly pool.
- When only one horizon has candidates, show the strongest single priority.
- When today, tomorrow, and this week all have candidates, show three ranked
  priorities as first, second, and third.
- Trigger a fresh query and ranking pass immediately when the user clicks the
  refresh or decision button.
- Keep ranking logic in a shared Priority Resolver, not inside the visual
  component.
- Initial ranking may be deterministic by horizon and recency; later ranking can
  add explicit priority score, due date pressure, review signals, and AI
  explanations.

Candidate contract: `/api/life/priorities` or an equivalent shared resolver
used by web, mobile, Telegram, Feishu, and future agents.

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
- Mobile: keep Goal Board and Schedule as first-class tabs; hide Workspace from
  the primary mobile tab bar until a mobile-native orchestration design exists.
- Web and mobile may use separate UI logic if that produces better interaction
  quality. Consistency should happen at the API and data model layer, not by
  forcing identical layouts.

### Calendar Design Direction

Google Calendar is the preferred reference for calendar structure and detail
quality. Better designs may replace it, but any replacement should preserve
scanability, predictable time grids, and fast event manipulation.
