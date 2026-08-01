# 10 Task Breakdown

## Task 1: Establish Canonical Docs

- [ ] Keep `docs/osborn-pa-cloud/README.md` as the documentation index.
- [ ] Update this folder when architecture changes.
- [ ] Link future PRs to the relevant numbered doc.

Verify:

```bash
find docs/osborn-pa-cloud -maxdepth 1 -type f -name '*.md' | sort
```

## Task 2: Fix Safari Bundle Publishing

- [x] Confirm `apps/web/public/clipper-safari/manifest.json` exists before build.
- [x] Export generated Safari popup/content artifacts without placeholder
  fallback bundles.
- [x] Confirm deployed `https://osbornpa.com/clipper-safari/manifest.json` returns
  200 after production deployment.
- [ ] Keep local and remote verifier in the release checklist.

Verify:

```bash
npm run verify:safari-bundle
BASE_URL=https://osbornpa.com npm run verify:safari-bundle
```

## Task 3: Stabilize Materialization Status

- [ ] Add explicit materialization state if current fields are insufficient.
- [ ] Ensure queue state and reader state are not conflated.
- [ ] Preserve `saved/queued/duplicate` top-level semantics.

Verify:

```bash
npm --prefix apps/web test -- knowledge-save knowledge-markdown
```

## Task 4: Consolidate Markdown Builders

- [ ] Route save, queue sync, and import flows through `buildKnowledgeMarkdown`.
- [ ] Preserve legacy fields while adding canonical metadata.
- [ ] Add tests for frontmatter compatibility.

Verify:

```bash
npm --prefix apps/web test -- knowledge-markdown
```

## Task 5: Prepare Brain Adapter Contracts

- [ ] Draft Brain API and Reader contracts in `06_API_AND_MCP_CONTRACTS.md`.
- [ ] Identify fields needed by future memory/indexing systems.
- [ ] Avoid exposing implementation-only database details as the final API.

## Task 6: Improve Life OS Goal Board Interactions

- [x] Add hover-only completion circle to goal cards.
- [x] Move six-dot drag handle to the lower-left corner.
- [x] Restore the three-dot menu in the lower-right corner.
- [x] Add archive/achievement icon to the upper-right corner after a card is
  checked done.
- [x] Keep completed cards visible until explicit archive/achievement.
- [ ] Preserve achieved goals in a richer review/history surface.

Verify:

```bash
npm --prefix apps/web test -- goals
```

Manual check:

- Hover over a card on desktop.
- Click the completion circle.
- Confirm the card shows a check mark and remains visible.
- Confirm the archive/achievement icon appears in the upper-right corner.
- Click archive/achievement.
- Confirm the card leaves active planning and remains recoverable in
  review/history.

## Task 7: Add Beijing-Time Dynamic Horizon Rollover

- [ ] Define rollover policy for today, tomorrow, week, month, year, and lifetime.
- [ ] Add tests for day-boundary rollover using `Asia/Shanghai`.
- [ ] Add a scheduled or on-read rollover mechanism.
- [ ] Ensure pinned or manually deferred goals do not move unexpectedly.

Verify:

```bash
npm --prefix apps/web test -- goal-rollover
```

## Task 8: Upgrade Telegram and Feishu Life OS Commands

- [ ] Define shared Life OS command payload.
- [ ] Route Telegram goal and schedule actions through the shared command path.
- [ ] Add Feishu support for create, update, query, complete, and review flows.
- [ ] Keep bot-specific reply formatting outside canonical business logic.

Verify:

```bash
npm run test:bot
npm --prefix apps/web test -- life-command
```

## Task 9: Optimize Terminal-Specific Interaction Modes

- [ ] Web: prioritize keyboard shortcuts, mouse hover actions, and drag where it
  is ergonomic.
- [ ] Mobile: prioritize voice commands and simple tap flows over precision drag.
- [ ] Mobile: keep Goal Board and Schedule visible.
- [ ] Mobile: hide the desktop split Workspace from primary tab navigation.
- [ ] Calendar: use Google Calendar as the baseline for time grid structure.
- [ ] Add mobile manual QA scenarios for voice-first flows.

Verify:

```bash
npm --prefix apps/web test -- voice-command
```

## Task 10: Design Desktop Goal-Schedule Split Workspace

- [ ] Keep project tracking, Morning, Reader, daily summary, Knowledge, and small
  AI tools visible but compact in utility navigation.
- [ ] Create direct `/calendar` route for Calendar Skill.
- [ ] Create direct `/goal` route for Goal Skill.
- [ ] Design OSBORN PA Shell split layout where Calendar Skill and Goal Skill
  are visible at once.
- [x] Define the first shared SDK/API contract for dragging goals into schedule
  slots.
- [ ] Wire desktop drag/drop to call `POST /api/life/links`.
- [ ] Support dragging schedule cards into goals.
- [x] Persist initial goal-event link metadata through the canonical API.
- [ ] Synchronize completion state between linked cards in the UI.

Verify:

```bash
npm --prefix apps/web test -- goal-event-links
```

Manual check:

- Drag a goal into a time slot.
- Confirm a schedule card is created or linked.
- Mark the goal done.
- Confirm the schedule card reflects completion.
- Mark a schedule card done.
- Confirm the linked goal/action item updates or prompts appropriately.

## Task 11: Calendar Skill Module

- [ ] Implement day, 3-day, week, and month views.
- [ ] Support Agenda, Event, Task, and TimeBlock creation.
- [ ] Add task side panel.
- [ ] Support drag-to-reschedule and resize-to-change-duration.
- [ ] Keep Calendar Skill usable without Goal Skill links.

## Task 12: Goal Skill Module

- [ ] Implement direct `/goal` view.
- [ ] Keep Asana/Trello-style goal board independent from Calendar internals.
- [ ] Support goals, milestones, action items, completion, achievement, archive,
  restore, and review history.
- [ ] Emit link intents when scheduling into Calendar Skill.

## Task 13: Morning Focus Priority Resolver

- [ ] Extract priority selection from `MorningView` into a shared resolver.
- [ ] Query active goals across today, tomorrow, and this week.
- [ ] Hide Morning Focus when the active weekly candidate pool is empty.
- [ ] Show one to three ranked goals when candidates exist.
- [ ] Refresh immediately when the user clicks the related decision/refresh
  action.
- [ ] Keep the resolver reusable by web, mobile, bots, and future agent reviews.

Verify:

```bash
npm --prefix apps/web test -- morning-priority
```

Manual check:

- Create one today goal and refresh Morning Focus.
- Create today, tomorrow, and this-week goals and confirm three ranked items.
- Complete or archive all current weekly goals and confirm Morning Focus hides.
