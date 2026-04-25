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

- [ ] Confirm `apps/web/public/clipper-safari/manifest.json` exists before build.
- [ ] Confirm deployed `https://humaner.me/clipper-safari/manifest.json` returns 200.
- [ ] Run local and remote verifier.

Verify:

```bash
npm run verify:safari-bundle
BASE_URL=https://humaner.me npm run verify:safari-bundle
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

- [ ] Add hover-only completion circle to goal cards.
- [ ] Add Achieve/archive affordance to eligible goal cards.
- [ ] On completion or achievement, update canonical state and remove the card
  from the active column.
- [ ] Preserve completed and achieved goals in review/history.

Verify:

```bash
npm --prefix apps/web test -- goals
```

Manual check:

- Hover over a card on desktop.
- Click the completion circle.
- Confirm the card leaves the active column and appears in review/history.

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
- [ ] Calendar: use Google Calendar as the baseline for time grid structure.
- [ ] Add mobile manual QA scenarios for voice-first flows.

Verify:

```bash
npm --prefix apps/web test -- voice-command
```

## Task 10: Design Desktop Goal-Schedule Split Workspace

- [ ] Keep project tracking and standalone calendar entrances visible but
  secondary.
- [ ] Design desktop split layout where goals and schedule are visible at once.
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
