# R43.01 — executable legacy GUI characterization

Baseline: isolated checkout `3f2efdd`, knowledge-reader foundation based on
`origin/main` `27a394f`. This change adds tests and documentation only; it does
not implement the redesign, change production behavior, or certify PF01–18.

Specification read: sections 2–4 of
`research/refactor-plan-2026-09-13/OSBORN-PA-重构技术产品开发测试验证方案.md`
in the adjacent `Osborn-PA` workspace. That specification is an input, not a
runtime dependency of these tests.

## Run

From the repository root, using the already installed dependencies:

```sh
node apps/web/scripts/test-legacy-gui-ui.mjs
cd apps/web
../../node_modules/.bin/vitest run __tests__/completion-sync.test.js __tests__/refactor-legacy-contract.test.js __tests__/goal-board-column-menu.test.js __tests__/life-calendar-views.test.js
```

The standalone UI script resolves imports relative to itself and can also run
from `apps/web` as `node scripts/test-legacy-gui-ui.mjs`. It bundles in memory
with esbuild (including JSX in `components/lib.js`) and mounts React in fresh
jsdom windows. It writes no bundles, profiles, screenshots, or reports into the
checkout. No Next server, credentials, real notes, or external HTTP are used.
Every unexpected fetch, runtime error, and uncharacterized console error fails
the run. Windows and React MessageChannel ports are closed after each scenario.

## Executed evidence

Local execution on 2026-09-13: **7 rendered-component scenarios passed**, plus
**21 Vitest checks in 4 files passed**. Of those Vitest checks, 10 execute the
completion service (2 reused, 8 added); 11 reused checks inspect source text.
The 11 source checks are supplementary wiring evidence, not rendered UI evidence.

| Contract | Executed real code and assertions | Simulated boundary / limit |
| --- | --- | --- |
| PF02 nine horizons | Actual `GoalBoard.jsx`, `GCard`, shared `COLS` and sorting render Inbox, today, tomorrow, this/next week, this/next month, this year, lifetime in their existing order; assert each ID and displayed label | Synthetic goal props; no workspace/goal-page shared cache or filtering integration |
| PF04 / F08 column movement | Actual drag-start, drag-over and drop handlers; separately exercise the card menu at `innerWidth=390`. Assert exact `onMove(id, column)` arguments, no other mutation callbacks, source card removal and destination rendering. For blocked cards with both `done=false` and `done=true`, GoalBoard emits only `onMove`; it does not request status or completion changes. The harness applies that callback and verifies rendered due-date, done control and blocked label | DOM drag events and DataTransfer are synthetic, not native pointer dragging. The parent applies only the received column argument in memory; `TideCalendar.patchGoal`, API writes, rollback and cross-device sync are not executed |
| PF05 hidden-column protection | Actual localStorage loading excludes Inbox and an unknown ID; hidden tomorrow restores and remains restored on remount. Inbox delete control is disabled and clicking it has no effect. Empty-column deletion requires confirm plus exact typed name; cancellation/wrong text produces no callback. Successful hide invokes `onDeleteColumn` once and is recoverable | Fresh jsdom storage; confirm/prompt answers are synthetic. Tests execute the component's view state and callback, not the parent's migration of nonempty columns to Inbox |
| PF06 month grid and date dispatch | Actual `MonthCalendarView.jsx`, timezone/date helpers, fetch effect and buttons. Fixed September 2026: 42 cells from Aug 31 to Oct 11, Monday-first weekday labels, synthetic event on Sep 18. Clicking leading, current and trailing month dates passes their full ISO dates. Previous/next/current navigation checks August/September/October grids, exact fetch ranges and further date clicks | Clock fixed at `2026-09-13T04:00:00Z`, host TZ explicitly fixed to Asia/Shanghai. `/api/notion-schedule` responses are synthetic. Callback is recorded; the parent's switch to day view is source-checked only |
| PF09 / F07 completion linking | Actual `syncLinkedCompletion` service. Reused tests cover explicit-true goal→event completion excluding a false link, and explicit-true event→goal reopening. New tests cover false-only links issuing zero writes for both directions and both done values; missing/null flags retain legacy enabled behavior while false links remain unchanged | Existing mocks and new in-memory repository fakes; no Supabase, ownership enforcement, HTTP route, transactions, recurrence or database state restoration proof |

Manual, non-reproducible probes (not part of the delivered regression suite): three temporary, in-memory esbuild source substitutions were also run as negative
controls: remove the lifetime column, dispatch a drop to the wrong horizon, and
dispatch the wrong month date. Each caused an assertion failure. The source files
were not edited and the mutations are not part of the delivered runner.

The development React renderer emits one existing warning per drag scenario
about removing `borderColor` while the column also has the `border` shorthand.
The suite expects that exact warning in those two scenarios, and no console
errors elsewhere. This records existing behavior without fixing application CSS.

An initial esbuild/Playwright approach could not start the installed Chromium:
the managed macOS sandbox denied `bootstrap_check_in` for
`org.chromium.Chromium.MachPortRendezvousServer` (`Permission denied (1100)`).
No browser assertions ran successfully in that attempt. The delivered executable
uses jsdom and does **not** silently downgrade a browser command or claim browser
success. Native dragging, pixel/layout correctness, touch and real-device evidence
remain for osstack verification in a browser-capable environment.

## Source-reviewed boundaries and preserved differences

The actual `TideCalendar.jsx` move callback calls `patchGoal(id, { column: to })`;
the harness deliberately stops at that callback boundary. Its month callback sets
the anchor date and selects day view. Reused `life-calendar-views.test.js` checks
that wiring text; it does not mount `TideCalendar`.

The current board's “删除看板” action hides an empty column, or requests migration
of a nonempty column to Inbox before hiding it. The specification's proposed
default “hide view only” is not implemented or asserted as existing behavior.
Inbox is the protected fallback in both the stored preference and the menu.

Source review of `canonical-goals.js`, `canonical-schedule.js`,
`canonical-life-links.js`, `WeekGridView.jsx` and `completion-sync.js` confirms
the legacy linkage paths: drag-to-calendar supplies `sync_completion:true`,
link creation defaults to enabled unless explicitly false, and goal/event
completion changes invoke the sync service. The Supabase adapter writes linked
goal status `done`/`todo` and event status `done`/`scheduled`; reopening does not
restore a prior blocked status. These adapter writes and call-site execution
are **not** covered by this focused service run. Do not confuse the board's
column-move preservation with completion-state restoration or the future R42
compatibility mapping.

## Unmapped or incomplete coverage

| Capability | Remaining characterization in this slice |
| --- | --- |
| PF01 | Today focus, briefing, suggestions, feedback, references, confirm/undo |
| PF02 | Shared workspace/goal data, counts under filters, cache and cross-view consistency |
| PF03 | Create/rename, speech permissions/retry, title-date recognition, colors and reminders |
| PF04 | State cycling, cancellation/completion semantics, archive/delete, failed move rollback |
| PF05 | Nonempty migration, whole-column copy/move, unfiltered batch counts, hidden destination reveal |
| PF06 | Mounted day/3-day/week/list views, full parent day-view transition, other timezones and calendar boundaries |
| PF07–08 | Native grid drag/resize, overlap, edge scroll, touch equivalents, recurrence scopes/exceptions/DST |
| PF09 | Goal→event conversion, purpose/default archive choice, linked status restoration, multiple-event effects and atomicity |
| PF10–11 | Workbench dual area, independent tasks, priority and matrix interactions |
| PF12–14 | Morning/diary/review, radar judgments/history, health six-area flows and authorization |
| PF15–17 | Knowledge catalog/reader tools, settings, accounts, subscriptions and old direct links |
| PF18 | Offline recovery, durable retries, multi-user/space isolation and cross-device sync |

Only local portions of F07 and F08 are characterized; their full end-to-end
journeys are not complete. F01–06 and F09–14, redesign routing/layout/breakpoints,
loading/error/conflict/offline states, production login, migrations and deployed
behavior are unmapped here. Existing unrelated tests elsewhere are not counted
as executed evidence. Leave these files uncommitted for osstack artifact review;
this work performs no commit, push or deployment.

## Follow-up integration gate
R39 must add these focused commands to CI and declare their directly imported harness dependencies explicitly. This increment does not claim CI registration.
