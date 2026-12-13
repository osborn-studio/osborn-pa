# WEB-P2-001 evidence — `/today` schedule summary states

Date: 2026-12-13. Branch `claude/web-p2-001-today-schedule-state-43b50a`, base `d4ce5917`.
Source of the task: Astra R1 strategy audit, sections 7.5 and 13.A (`WEB-P2-001`).
All data shown here is synthetic. No user data, credentials or production responses were used.

## 1. Problem (verified before implementation)

`apps/web/components/today/TodayCommandCenter.jsx` `scheduleSummaryLine()` (HEAD lines 224-234):

- defaulted the event count to `0` whenever `eventCount` was not a number, so the following all rendered `0 个事件`:
  - the v1 fallback, whose privacy projection returns `scheduleSummary: { blocks: [] }` when no source is sent (the component never sends one);
  - v2 `status: 'unavailable', eventCount: null`, which the current v2 server always returns (`service.js` passes only date, timezone and now);
  - v2 `status: 'partial', eventCount: 0`.
- labelled `focusMinutes` as `可用专注` (available focus), although v2 reports recorded/observed focus duration (`focusMinutesKind: 'observed'`).

## 2. Contract implemented

Pure module `apps/web/components/today/schedule-summary.js`: `deriveScheduleSummaryState(decision)` returns data only, and `formatScheduleSummary(derived, t)` builds the localized text.

| Input `scheduleSummary` | State | zh-CN | en |
|---|---|---|---|
| none / not a plain object | none | 暂无可用日程信息。 | No schedule information yet. |
| `status: 'unavailable'`, unknown status, invalid count, `ready` without count | unavailable | 暂未取得可用的日程数据，可打开 Workspace 查看。 | No usable schedule data yet. Open Workspace to check. |
| legacy v1 shape (no `status`) with 0 events | unavailable | (same) | (same) |
| `ready, eventCount: 0` | empty | 今日没有已记录的日程。 | No events on record for today. |
| `ready, eventCount: N` | events | 今日 N 个事件 | Events today: N |
| `partial, eventCount: N>0` | partial | 已读取 N 个事件，部分日程不可用。 | Events read: N. Some schedule data is unavailable. |
| `partial`, count 0 or missing | partial_empty | 日程数据不完整，不能确认今天是否空闲。 | Schedule data is incomplete, so we can't confirm whether today is free. |
| legacy v1 shape with N>0 blocks | observed | 已读取 N 个事件。 | Events read: N. |
| extra: `focusMinutesKind: 'observed'`, 1-1440 min after rounding | — | 已记录专注 M 分钟 | Focus time on record: M min |
| extra: conflicts 1-10000 | — | N 处冲突 | Conflicts: N |

The extras are added only to status-driven states. A valid count is a safe integer from 0 to 10000. A legacy v1 caller that wants an empty day to be trusted must send an explicit `status`, so a future trusted v1 source is not broken.

## 3. Before and after in a real browser

Method: the real `TodayCommandCenter` was bundled with esbuild (`harness/`) and served from localhost. Payloads were built by the real adapters (`buildCloudSafeDecision`, `buildCloudSafeDecisionV2`), with stubbed `fetch` responses, in Chromium (Playwright headless plus the Claude browser pane). The "before" bundle loads the HEAD versions of the component and catalogs. `next-intl` was aliased to its underlying `use-intl` 4.13.2.

| Scenario | Before (HEAD) | After |
|---|---|---|
| v2, no schedule source (production today) | 0 个事件 | 暂未取得可用的日程数据，可打开 Workspace 查看。 |
| v2, real empty list | 0 个事件 · 可用专注 0 分钟 | 今日没有已记录的日程。 |
| v2, one 60-minute focus block | 1 个事件 · 可用专注 60 分钟 | 今日 1 个事件 · 已记录专注 60 分钟 |
| v2, invalid block only (partial, 0) | 0 个事件 | 日程数据不完整，不能确认今天是否空闲。 |
| v2, three events incl. 60-min focus | 3 个事件 · 可用专注 60 分钟 | 今日 3 个事件 · 已记录专注 60 分钟 |
| v2 down, v1 fallback without schedule | 0 个事件 | 暂未取得可用的日程数据，可打开 Workspace 查看。 |
| v2 and v1 both fail, no prior data | 暂无日程信号。 + error banner + 重试 | 暂无可用日程信息。 + error banner + 重试 |
| en, v2 no source | (n/a, hard-coded Chinese) | No usable schedule data yet. Open Workspace to check. |
| en, one 60-minute focus block | (n/a) | Events today: 1 · Focus time on record: 60 min |

- The set of requested URLs is identical before and after (`/api/life-horizon/v2`, plus `/api/life-horizon/daily-decision` on fallback). No new request was added.
- There were 0 `use-intl` missing-message errors.
- The `/workspace` link is present in every state. A click in the browser pane navigated to `/workspace`.
- Raw data: `states-before.json`, `states-after.json`. Images: `screenshots/`.

## 4. Tests

| Run | Files | Tests | Result |
|---|---|---|---|
| Baseline `apps/web` full suite at `d4ce5917` (after root `npm ci`) | 392 | 7288 | 7285 passed, 3 failed under load: `review-goal-ui` ×2, `local-isolation-render` ×1. Rerun alone: 37/37 passed. |
| Red run: new tests against the unchanged component (Codex) | 2 | 8 | 8 DOM failures (`0 个事件`, `可用专注 …`, `暂无日程信号。` instead of the contract), plus the pure suite failing to load because the module did not exist yet |
| New tests after implementation | 2 | 55 | 55 passed |
| Full suite after the change | 394 | 7343 | 7340 passed, 3 failed under load: `review-goal-ui`, `local-isolation-render`, `knowledge-merge-planner` (5 s timeout). Rerun alone: 88/88 passed. |

New tests:

- `apps/web/__tests__/today-schedule-summary.test.js` (node): every contract row; the five R1 inputs built with the real adapters; invalid values (negative, fractional, NaN, Infinity, string, >10000, null/unknown status, non-array blocks) never print a digit; keys, values and ordering; both catalogs through `createTranslator`; never `可用专注` / "available focus".
- `apps/web/__tests__/today-schedule-state.test.jsx` (jsdom): renders the real `TodayCommandCenter` inside `NextIntlClientProvider` with the real catalogs. It covers v2 with no source, the empty list, the 60-minute focus block, partial data, the real v1 fallback, initial failure (HTTP 5xx), network error plus timeout followed by a successful retry, keeping the last successful result after a failed refresh and retry, and English. Every test checks the `/workspace` link and an allowlist of requested URLs.

Existing source-contract tests (`today-command-center`, `today-module`, `i18n-foundation`, `life-horizon-*`) pass unchanged.

## 5. Implementation provenance

- The code and tests were written by the OpenAI Codex CLI 0.177.4, thread `01a2701c-f031-7e93-8eab-bda4ce8a9eed`, run with `codex exec … -s workspace-write --json`.
- The rollout `turn_context` was checked for both turns: model `gpt-6.3-astra`, effort `xhigh`, sandbox `workspace-write`, network off. Turn 1 started at 2026-12-13T15:54:37Z (implementation) and turn 2 at 2026-12-13T16:05:28Z (review fix).
- Thread totals: 2,919,629 input tokens (2,847,744 cached) and 13,059 output tokens.
- Task files: `codex-task-r1.md` (contract, scope and tests) and `codex-task-r2.md` (review fix that added the network-error/timeout case).
- Coordinator review (Claude Opus 5.5):
  - The diff stays in scope.
  - The module matches the contract row by row.
  - The tests render the real component, not source regexes.
  - The 9 new keys are identical in both catalogs and no existing key changed.
  - One gap (no rejected-fetch case) was sent back to Codex, not edited by hand.

## 6. Not verified / limits

- **The real `/today` route with a signed-in session is not verified.** Without Supabase env, `apps/web/proxy.js` redirects `/today` to `/login`, and a real session would need credentials. Browser evidence uses the harness above.
- **Visible behaviour change in production:** the v2 server never supplies a schedule yet, so every v2 user will now see the "unavailable" copy where they used to see `0 个事件`. This is the intended correction.
- **Only the schedule line is localized.** The rest of `/today` is still hard-coded Chinese, as it was before. The English screenshots show only the schedule section.
- **Out of scope** (R1 lists these separately):
  - the evidence panel still says "建议以目标和日程为主" and shows raw fallback codes when the schedule is unavailable;
  - the `topFocus` privacy projection;
  - connecting a real schedule source.

## 7. Rollback

Revert the single WEB-P2-001 commit on this branch. No migration, data, permission or API change is involved.
