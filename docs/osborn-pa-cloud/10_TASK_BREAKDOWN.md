# 10 Task Breakdown

Status rebaselined on 2026-08-02. Checked items have source and automated/local
QA evidence. Production migration and deployment truth is tracked separately in
`docs/audits/2026-08-02-osborn-pa-closeout-execution.md` so this list does not
confuse implementation with release state.

## Task 1: Establish Canonical Docs

- [x] Keep `docs/osborn-pa-cloud/README.md` as the documentation index.
- [x] Update this folder when architecture changes.
- [x] Link future PRs to the relevant numbered doc.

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
- [x] Keep local and remote verifier in the release checklist.

Verify:

```bash
npm run verify:safari-bundle
BASE_URL=https://osbornpa.com npm run verify:safari-bundle
```

## Task 3: Stabilize Materialization Status

- [x] Return explicit materialization state from canonical knowledge save.
- [x] Keep queue, reader, corpus, action, and materialization states separate.
- [x] Preserve `saved/queued/duplicate` top-level semantics.

Verify:

```bash
npm --prefix apps/web test -- knowledge-save knowledge-markdown
```

## Task 4: Consolidate Markdown Builders

- [x] Route save, queue sync, materialization, and import flows through
  `buildKnowledgeMarkdown`.
- [x] Preserve legacy fields while adding canonical metadata.
- [x] Add tests for frontmatter compatibility.

Verify:

```bash
npm --prefix apps/web test -- knowledge-markdown
```

## Task 5: Prepare Brain Adapter Contracts

- [x] Define Brain API, Reader, Knowledge Store, and Review Queue contracts in
  `06_API_AND_MCP_CONTRACTS.md`.
- [x] Identify stable fields needed by memory/indexing systems.
- [x] Ship the Knowledge MCP adapter over canonical HTTP contracts without
  exposing raw database or vault implementation details.

## Task 6: Improve Life OS Goal Board Interactions

- [x] Add hover-only completion circle to goal cards.
- [x] Move six-dot drag handle to the lower-left corner.
- [x] Restore the three-dot menu in the lower-right corner.
- [x] Add archive/achievement icon to the upper-right corner after a card is
  checked done.
- [x] Keep completed cards visible until explicit archive/achievement.
- [x] Preserve achieved/archive/restore transitions in the unified daily review
  flow and Review Center.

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

- [x] Define rollover policy for today, tomorrow, week, month, year, and lifetime.
- [x] Add boundary tests using `Asia/Shanghai`.
- [x] Run owner-scoped, idempotent rollover on canonical goal reads.
- [x] Ensure pinned, blocked, deferred, completed, and manual-policy goals do not
  move unexpectedly.

Verify:

```bash
npm --prefix apps/web test -- goal-rollover
```

## Task 8: Upgrade Telegram and Feishu Life OS Commands

- [x] Define the shared, versioned Life OS command payload in the SDK.
- [x] Route Telegram goal and schedule actions through the shared command path.
- [x] Route Feishu Life OS actions through create, update, query, complete, and
  review command coverage.
- [x] Keep channel-specific reply formatting outside canonical business logic.

Verify:

```bash
npm run test:bot
npm --prefix apps/web test -- life-command
```

## Task 9: Optimize Terminal-Specific Interaction Modes

- [x] Web: prioritize keyboard shortcuts, mouse hover actions, and drag where it
  is ergonomic.
- [x] Mobile: prioritize voice commands and simple tap flows over precision drag.
- [x] Mobile: keep Goal Board and Schedule visible.
- [x] Mobile: hide the desktop split Workspace from primary tab navigation.
- [x] Calendar: use Google Calendar as the baseline for time grid structure.
- [x] Add authenticated mobile browser QA for Today, Calendar, Goal, and
  Knowledge; real microphone permission remains a physical-device release
  checklist item.

Verify:

```bash
npm --prefix apps/web test -- voice-command
```

## Task 10: Design Desktop Goal-Schedule Split Workspace

- [x] Keep project tracking, Morning, Reader, daily summary, Knowledge, and small
  AI tools visible but compact in utility navigation.
- [x] Create direct `/calendar` route for Calendar Skill.
- [x] Create direct `/goal` route for Goal Skill.
- [x] Keep the OSBORN PA Shell split layout where Calendar Skill and Goal Skill
  are visible at once.
- [x] Define the first shared SDK/API contract for dragging goals into schedule
  slots.
- [x] Wire goal-to-time-slot drag/drop to call `POST /api/life/links`.
- [x] Support schedule-card-to-goal intent from the event action flow.
- [x] Persist initial goal-event link metadata through the canonical API.
- [x] Synchronize completion and reopening in both directions for linked goals
  and events.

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

- [x] Implement day, 3-day, week, and month views.
- [x] Support Agenda/Event/TimeBlock scheduling plus canonical Task creation.
- [x] Add the standalone task side panel.
- [x] Support drag-to-reschedule and 15-minute duration resize.
- [x] Keep Calendar Skill usable without Goal Skill links.

## Task 12: Goal Skill Module

- [x] Implement direct `/goal` view.
- [x] Keep the Asana/Trello-style goal board independent from Calendar internals.
- [x] Support goals, milestones, action items, completion, achievement, archive,
  restore, and review history.
- [x] Emit canonical link intents when scheduling into Calendar Skill.

## Task 13: Morning Focus Priority Resolver

- [x] Extract priority selection from `MorningView` into a shared resolver.
- [x] Query active goals across today, tomorrow, and this week.
- [x] Hide Morning Focus when the active weekly candidate pool is empty.
- [x] Show one to three ranked goals when candidates exist.
- [x] Refresh immediately when the user clicks the related decision/refresh
  action.
- [x] Keep the resolver reusable by web, mobile, bots, and future agent reviews.

Verify:

```bash
npm --prefix apps/web test -- morning-priority
```

Manual check:

- Create one today goal and refresh Morning Focus.
- Create today, tomorrow, and this-week goals and confirm three ranked items.
- Complete or archive all current weekly goals and confirm Morning Focus hides.
