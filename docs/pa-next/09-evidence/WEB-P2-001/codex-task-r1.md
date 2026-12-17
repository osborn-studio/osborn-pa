# Codex task WEB-P2-001: `/today` schedule summary must not turn unknown into "0 events"

You are working in a git worktree of the `osborn-pa` monorepo. Working directory for commands: `apps/web`.
Write the tests first, watch them fail against the current code, then implement. Do NOT run any git command
that changes state (no commit, no stash, no checkout, no branch, no add). The coordinator reviews and commits.

## 1. Goal

`apps/web/components/today/TodayCommandCenter.jsx` section 5 ("今日日程摘要") renders a schedule line from
`activeDecision.scheduleSummary` via `scheduleSummaryLine()` (currently lines ~224-234):

```js
const events = typeof summary.eventCount === 'number' ? summary.eventCount
  : Array.isArray(summary.blocks) ? summary.blocks.length : 0;
...
if (focus != null) parts.push(`可用专注 ${focus} 分钟`);
```

Two user-facing defects:

1. Missing/unknown schedule data is shown as a definite "0 个事件":
   - v1 fallback (`POST /api/life-horizon/daily-decision`): the component sends only `date/timezone/now`, and the
     v1 privacy projection (`packages/life-horizon/src/privacy.js` `projectScheduleSummary`) emits only
     `scheduleSummary: { blocks: [] }`, with no status. So an empty list there means "no source", not "no events".
   - v2 (`/api/life-horizon/v2` action `generate`): `apps/web/lib/life-horizon-v2-adapter.js` emits
     `scheduleSummary: { eventCount, focusMinutes, focusMinutesKind, conflicts, status }` with
     `status: 'unavailable', eventCount: null` when no schedule was supplied (the current server always does
     this, see `app/api/lib/life-horizon-v2/service.js:29`). The component still prints "0 个事件".
   - v2 `status: 'partial', eventCount: 0` (all supplied blocks invalid) also prints "0 个事件".
2. `focusMinutes` is labelled 可用专注 ("available focus"). In v2 it is the observed/recorded focus duration
   (`focusMinutesKind: 'observed'`), never remaining free capacity. Label it as recorded focus time and never
   infer available time from it.

## 2. Files

Allowed to create/modify (nothing else):

```
apps/web/components/today/TodayCommandCenter.jsx
apps/web/components/today/schedule-summary.js          (new, pure module, no React, no I/O)
apps/web/messages/zh-CN.json                           (only NEW keys inside the existing "today" object)
apps/web/messages/en.json                              (only the matching NEW keys inside "today")
apps/web/__tests__/today-schedule-summary.test.js      (new)
apps/web/__tests__/today-schedule-state.test.jsx       (new)
```

Read-only references (read, do not modify):

```
apps/web/lib/life-horizon-v2-adapter.js
apps/web/lib/life-horizon-adapter.js
apps/web/lib/life-horizon-feedback-client.js
apps/web/app/api/lib/life-horizon-v2/service.js
apps/web/app/api/life-horizon/daily-decision/route.js
apps/web/app/api/life-horizon/v2/route.js
apps/web/__tests__/life-horizon-v2-domains.test.js
apps/web/__tests__/today-command-center.test.js       (source-text contract; must keep passing)
apps/web/__tests__/today-module.test.js               (must keep passing)
apps/web/__tests__/i18n-foundation.test.js            (catalog parity; must keep passing)
apps/web/__tests__/knowledge-source-settings.test.jsx (example of the repo's jsdom + createRoot + act pattern)
packages/life-horizon/src/privacy.js
packages/life-horizon/src/daily-decision.js
```

Forbidden:

- Any change outside the allowed list, including: database migrations, Agent Gateway, auth/account code,
  goal/schedule write services, the knowledge system (`/api/knowledge-save` etc.), the Life Horizon privacy
  filter, the v1/v2 adapters, API routes, `packages/**`, existing tests, `AGENTS.md`, `package.json`,
  lockfiles, vitest config.
- Any new network request, new `fetch` URL, new API route, or new read of user calendar data. The component
  must keep calling exactly the endpoints it calls today (`/api/life-horizon/v2`, and the v1 fallback
  `/api/life-horizon/daily-decision`, plus the existing action endpoints).
- New dependencies (no `@testing-library/*`). Use `react-dom/client` `createRoot` + `act` like
  `__tests__/knowledge-source-settings.test.jsx`.
- Changing the order of the six sections, the existing `aria-label`s, the `/workspace`, `/today/health`,
  `/goal`, `/review`, `/strategic-radar` links, retry/last-successful behavior, feedback, undo or actions.
- Changing any existing message key or value. Only add new keys.

## 3. Pure module contract (`components/today/schedule-summary.js`)

Export:

```js
export function deriveScheduleSummaryState(decision)
// returns { state, count?, focusMinutes?, conflicts? }  — data only, no strings
export function formatScheduleSummary(derived, t)
// t is a next-intl style translator for the "today" namespace: t(key, values) -> string
// returns the single display line (parts joined with ' · ')
```

Definitions:

- `summary = decision?.scheduleSummary`. Not a plain object (or no decision) → `state: 'none'`.
- "Valid count" = `Number.isSafeInteger(x) && x >= 0 && x <= 10000`.
- **Status-driven shape** (the key `status` is present on `summary`, i.e. `summary.status !== undefined`; this is
  what v2 produces and what any future v1 source must produce to be trusted):
  - `status` is not one of `'ready' | 'partial' | 'unavailable'` (including non-strings) → `unavailable`.
  - `status === 'unavailable'` → `unavailable`, regardless of any counts present.
  - `eventCount` present (not `null`/`undefined`) but not a valid count (negative, fractional, NaN, Infinity,
    string, > 10000) → `unavailable`.
  - `ready` + valid count 0 → `empty`; `ready` + valid count N>0 → `events` (count N); `ready` + missing count →
    `unavailable`.
  - `partial` + valid count N>0 → `partial` (count N); `partial` + count 0 or missing → `partial_empty`.
- **Legacy shape** (no `status` key; this is the v1 response):
  - if `eventCount` is present: valid count → use it; invalid → `unavailable`.
  - else if `blocks` is an array → count = `blocks.length`; else if `blocks` is present but not an array →
    `unavailable`; else count = 0.
  - count 0 → `unavailable` (an empty list without a declared source is not proof of an empty day).
  - count N>0 → `observed` (count N): "N events were read", no completeness claim.
- **Extras**, only for the status-driven states `empty | events | partial | partial_empty`:
  - `focusMinutes`: include only if `summary.focusMinutesKind === 'observed'`, `focusMinutes` is a finite
    number, and `Math.round(focusMinutes)` is between 1 and 1440 inclusive; value = the rounded number.
  - `conflicts`: include only if `Number.isSafeInteger(conflicts)` and `1 <= conflicts <= 10000`.
  - Never include extras for `none | unavailable | observed`.

### Input → display table (zh-CN copy is normative; en copy is the matching translation)

New keys go inside the existing `"today"` object of both catalogs. Placeholders must be identical across the
two locales (`i18n-foundation.test.js` checks `{name}` placeholders), so do NOT use ICU plural syntax.

| Input (scheduleSummary) | state | key | zh-CN | en |
|---|---|---|---|---|
| no decision / no summary object | none | `scheduleNone` | 暂无可用日程信息。 | No schedule information yet. |
| `status: 'unavailable'` (any counts) | unavailable | `scheduleUnavailable` | 暂未取得可用的日程数据，可打开 Workspace 查看。 | No usable schedule data yet. Open Workspace to check. |
| invalid status / invalid count / ready without count | unavailable | `scheduleUnavailable` | (same) | (same) |
| legacy v1 `{ blocks: [] }` (current v1 fallback) | unavailable | `scheduleUnavailable` | (same) | (same) |
| `ready, eventCount: 0` | empty | `scheduleEmpty` | 今日没有已记录的日程。 | No events on record for today. |
| `ready, eventCount: 3` | events | `scheduleEvents` | 今日 {count} 个事件 | Events today: {count} |
| `partial, eventCount: 2` | partial | `schedulePartial` | 已读取 {count} 个事件，部分日程不可用。 | Events read: {count}. Some schedule data is unavailable. |
| `partial, eventCount: 0` or missing | partial_empty | `schedulePartialEmpty` | 日程数据不完整，不能确认今天是否空闲。 | Schedule data is incomplete, so we can't confirm whether today is free. |
| legacy v1 with N>0 blocks | observed | `scheduleObserved` | 已读取 {count} 个事件。 | Events read: {count}. |
| extra: observed focus minutes | — | `scheduleFocusRecorded` | 已记录专注 {minutes} 分钟 | Focus time on record: {minutes} min |
| extra: conflicts > 0 | — | `scheduleConflicts` | {count} 处冲突 | Conflicts: {count} |

`formatScheduleSummary` joins the main line and extras (focus first, then conflicts) with `' · '`.
Example: v2 ready with one 60-minute focus block → `今日 1 个事件 · 已记录专注 60 分钟`.
The words 可用专注 / "available focus" must never be produced.

## 4. Component change (`TodayCommandCenter.jsx`)

- Delete `scheduleSummaryLine` and render section 5's line from
  `formatScheduleSummary(deriveScheduleSummaryState(activeDecision), t)` (memoised on `activeDecision` and `t`;
  `t` is the existing `useTranslations('today')`).
- Keep the section element, its `aria-label="今日日程摘要"`, its `<h2>今日日程摘要</h2>`, and the
  `/workspace` link exactly as they are. Keep everything else in the file unchanged.
- No new state, effects, requests, or props.

## 5. Tests (write first; they must fail on the current code before you implement)

### `__tests__/today-schedule-summary.test.js` (node environment, pure)

- Every row of the table above, asserting `deriveScheduleSummaryState` output exactly.
- Build the five reproduced inputs with the REAL adapters, not hand-written shapes:
  1. v1 no schedule: `buildCloudSafeDecision({ date, timezone, now })` from `lib/life-horizon-adapter.js` → `unavailable`.
  2. v2 no schedule: `buildCloudSafeDecisionV2({ date, timezone, now })` → `unavailable`.
  3. v2 real empty list: `buildCloudSafeDecisionV2({ ..., schedule: { blocks: [] } })` → `empty`, no `focusMinutes` extra rendered (0 is not shown).
  4. v2 one 60-minute focus block with explicit offsets → `events` count 1, `focusMinutes` 60.
  5. v2 invalid block (e.g. `{ kind: 'focus', start: '09:00', end: '10:00' }`) → `partial_empty`.
- Invalid values: negative, fractional, `NaN`, `Infinity`, string `'3'`, `10001`, `null` status, unknown status
  string, `blocks: 'x'`. None may produce a number in the formatted output.
- `formatScheduleSummary` with a fake translator that records `(key, values)` calls: correct keys, values,
  ordering and `' · '` joining; extras never added for none/unavailable/observed.
- Catalog check: every new key exists, non-empty, in both `messages/zh-CN.json` and `messages/en.json` under
  `today`; formatting with the real zh-CN and en catalogs (simple `{name}` substitution is fine here) never
  contains `可用专注` and never matches `/available focus/i`.

### `__tests__/today-schedule-state.test.jsx` (`// @vitest-environment jsdom`, real component render)

Render the real `TodayCommandCenter` inside `NextIntlClientProvider` from `next-intl` with the real catalog
(`locale="zh-CN"` + `messages/zh-CN.json`; and one `locale="en"` + `messages/en.json` case). Stub
`globalThis.fetch` with a router keyed on URL and, for `/api/life-horizon/v2`, on the JSON body `action`:
`state` → `{ available: true, ownerScope: 'owner-test', epoch: 1, serverNow: <ISO> }`, `generate` → payload,
`read` → `{ value: null, receivedAt: null, targetRevision: 0 }`; `/api/life-horizon/daily-decision` → v1 payload.
Build payloads with the real adapters (v2 payload: spread `buildCloudSafeDecisionV2(...)` and add
`generatedAt`; decisions may keep their shape). Mock `../components/KnowledgeBriefing` to a trivial stub if
needed. Query the schedule section with `section[aria-label="今日日程摘要"]`. Restore globals after each test.

Required cases:

1. v2 no source → schedule text is the `scheduleUnavailable` copy; does not match `/\b0\s*个事件/`, does not
   contain `可用专注` or `今日没有已记录的日程`.
2. v2 real empty list → `今日没有已记录的日程。`
3. v2 one 60-minute focus block → contains `今日 1 个事件` and `已记录专注 60 分钟`, not `可用专注`.
4. v2 partial with 0 valid → `日程数据不完整，不能确认今天是否空闲。`
5. v1 fallback: v2 `state` responds 503 `{ ok: false, error: 'feedback_unavailable' }`; v1 returns
   `buildCloudSafeDecision({date,timezone,now})` → `scheduleUnavailable` copy, no `0 个事件`. Assert the v1
   endpoint was actually called.
6. Request failure without prior data: v2 503 and v1 rejects (network error / timeout) or returns 500 →
   error banner (`简报生成失败`) and a `重试` button are shown, schedule shows `scheduleNone` copy, and the
   `/workspace` link is present. Clicking `重试` re-issues requests; when they now succeed, the new state renders.
7. Last successful result: first load succeeds with a v2 `events` payload; then click `重试` with both v2 and
   v1 failing → banner contains `展示上次成功结果` and the schedule line still shows the earlier `今日 3 个事件`
   (or whatever count was loaded).
8. English: same v2 no-source case under `locale="en"` → English `scheduleUnavailable` copy; the section text
   contains no raw key names (`scheduleUnavailable`, `today.`) and no `0 events`.
9. No new endpoints: across all cases, every requested URL is one of `/api/life-horizon/v2` or
   `/api/life-horizon/daily-decision`.
10. Navigation: the schedule section contains `a[href="/workspace"]`.

Tests must assert on rendered DOM text, not on source-file regexes.

## 6. Commands

```
cd apps/web
npx vitest run __tests__/today-schedule-summary.test.js __tests__/today-schedule-state.test.jsx   # red first, then green
npx vitest run __tests__/today-command-center.test.js __tests__/today-module.test.js __tests__/i18n-foundation.test.js __tests__/life-horizon-v2-domains.test.js __tests__/life-horizon-v2.test.js __tests__/life-horizon-api.test.js
npx vitest run    # full suite; note: review-goal-ui.test.jsx and local-isolation-render.test.jsx are known to flake under full-suite load and pass alone
```

## 7. Acceptance

- Without a trusted source the UI never states "0 events"/"没有事件"; observed focus is never labelled available.
- All new tests pass; the listed existing tests pass; full suite has no new failures.
- No new API requests, no database/permission/adapter/route changes; diff limited to the allowed files.
- Both catalogs gain exactly the same new keys under `today`.
- Rollback = revert the single commit; no data migration involved.

## 8. Final message

Report: files changed, the red test run (failing count and the key failure reasons) before implementation,
the green runs after, the full-suite totals, and any deviation from this contract with the reason.
