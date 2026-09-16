# First app-state consolidation: retry after a failed PUT

## Current F4/F5 repair and verification

Base: exact candidate `37f6337547bbbda20f61dd82d20412a16097c65d`.
The parent-reported actual Opus 5 bounded-code PASS, Node 22/24 CI 3,190/164,
native 48+12, real-auth 24 and refresh 4 describe that base only. They are not
proof for this changed source. Independent final-source review and production
owner verification remain pending; no production or audit PASS is claimed here.

F4: when `cloudRead !== true`, the matrix renders only returned local items.
An empty fallback stays empty, so the first local add cannot cache fabricated
default projects for a later healthy consolidation to upload. Usable empty/null
GETs retain default seeding. GUI layout, controls, StrictMode guards, initial
mutation blocking, and the existing post-hydration union PUT remain intact.

F5: each GET and PUT has its own **15-second deadline**. GET includes fetch and
body JSON consumption together; PUT includes fetch. A GET followed by initial
consolidation can therefore take up to roughly 30 seconds to settle. The helper
races each operation against its deadline and best-effort aborts its signal.
Timers are cleared on normal success/failure. Even transports ignoring abort
cannot use late completion to grant read permission, write loader cache/flags,
or change the completed UI status; late rejections are observed.

A timed-out GET returns actual local items, `source: local`, `cloudRead: false`,
and no loader writes or PUT. Initial controls unlock with failed status; edits
remain local-only. A timed-out consolidation returns the full cloud-primary
union, `source: local`, `cloudRead: true`, without loader cache/flag writes.
Matrix hydration may then perform its preexisting union PUT; milestones wait
for user edits. That separate save can update cache/status but cannot mark
consolidation complete. Ordinary saves also have the same PUT deadline and
retain their existing immediate best-effort cache write. Cookie credentials,
explicit trusted tokens, and redacted diagnostics are preserved; `timeout` is
the only added fixed PUT failure category.

Abort cannot undo a PUT already accepted by the server. A timed-out write has
an unknown server outcome, and successful concurrent writes can still race.
This adds no automatic retry, serialization, CAS, delete-durability repair,
cache ownership, or protocol migration. Background timer throttling or a blocked
event loop can delay JavaScript deadline delivery; this is not a server deadline.

Only these six paths changed: `apps/web/lib/app-state-sync.js`,
`apps/web/components/ProjectPriorityMatrix.jsx`,
`apps/web/__tests__/app-state-sync.test.js`,
`apps/web/__tests__/app-state-sync-status.test.jsx`, and the two app-state notes
in `docs/refactor/`. The prior three-argument regex removal is retained; its
route test file, milestone component, status hook, and allowlist are unchanged.

Actual current-source verification with **Node v24.21.0**, normal Vitest CLI:

- RED before implementation: **21 failed / 200 passed** across helper and React
  suites, reproducing fabricated seeds and requests that never settle.
- GREEN focused: **396 passed / 5 files**, including **143 helper tests** and
  **87 React tests**. All prior 80 React cases remain; seven existing empty-cache
  assertions now require zero fabricated projects. Added cases exercise healthy
  remount contents, 14,999/15,000 ms boundaries, hanging fetch/JSON/PUT, separate
  deadlines, aborted signals, timer cleanup, late success/rejection, cancellation
  unavailable/throwing, and real component mutation controls after timeout.
- Actual full Web: **3,215 passed / 164 files**. These are React DOM/jsdom and
  controlled transport/storage results, not live auth or native GUI verification.

```sh
export PATH="/Users/osborn/.npm/_npx/538786c08bcb9442/node_modules/node/bin:$PATH"
node --version
npm test --workspace human-calendar -- \
  __tests__/app-state-route.test.js __tests__/app-state-sync.test.js \
  __tests__/route-gate-hardening.test.js __tests__/resolve-user.test.js \
  __tests__/app-state-sync-status.test.jsx
npm test --workspace human-calendar
git diff --check
```

Parent osstack owns commits. No agents, commit, push, deployment, dependency
change, DB operation, or environment-secret reading was performed in this task.

## Verified-read write fence (current follow-up)

Opus closure review at `1a0a46e1f79b16b8c961d741ad64ec47bc198812`
identified a real loss path: matrix GET fails, hydration selects local/default
items, and a healthy automatic PUT replaces the unseen cloud list and displays
synced. This follow-up fixes that path and fences user edits in both components.
**Final source is pending independent Opus closure and the real-owner rollout
gate.** No production PASS, ownership assignment, migration, or account cutover
is established. Unknown-owner legacy-cache beta remains **UNSAFE**.

`loadSyncedList` adds `cloudRead` independently of the existing `source` meaning:

| Load outcome | `source` | `cloudRead` | Loader writes cache/flag? |
| --- | --- | --- | --- |
| GET unavailable, unauthorized, failed, or malformed | `local` | `false` | No |
| Usable GET, failed consolidation PUT | `local` | `true` | No; return full cloud-primary union |
| Usable GET, no consolidation needed or successful PUT | `cloud` | `true` | Existing best-effort writes |

A usable GET requires boolean `ok: true`, a 2xx status if supplied, valid JSON,
and a non-array object with its own `value` equal to null or an array. Null means
an absent list. Missing fields, primitive/array DTOs, and non-list values are
unreadable; they cannot be coerced to `[]` and gain write permission. Status-less
injected transports remain supported. This validates the list envelope, not an
item schema or ownership.

`saveSyncedList(..., { cloudRead: false })` attempts the existing best-effort
local cache write, returns false, and performs no network request. It emits only
the fixed diagnostic `read_unverified` through the existing safe warning sink.
It never sets the merge flag or claims localStorage succeeded. Omitted options
preserve existing trusted helper callers; this is an explicit client fence,
not server authorization or a universal conflict-prevention protocol.

The current F4/F5 follow-up to `37f6337547bbbda20f61dd82d20412a16097c65d`
changes only the six authorized helper/matrix/test/documentation paths; the
milestone component, status hook, route, and resolver remain unchanged.
Parent osstack owns commits and integration. No DB, production, credential,
deployment, or nested-agent work was performed.

## Historical integration context

The earlier private-auth candidate `01d29ed` integrated reviewed PR8 follow-up
`03f0d35526c68e0676a240795458d748dc807bc8`. Its retry fix began at `68816e1`;
the diagnostics follow-up used base `521fa573e844ac50621691d64977aa773fefb1b3`.
Parent/user-reported upstream Opus evidence does not review this final source.

## Reproduced loss and fix

Starting with one synthetic unsent item in localStorage and no valid
`:cloudmerged` flag, a GET returning `[]` followed by a PUT returning 503 used to
mark consolidation complete anyway. The next load trusted the empty cloud,
returned `[]`, and overwrote the local cache with `[]`. The loader ignored the
boolean returned by `cloudPut`.

The loader now checks that boolean before writing either the flag or the cache.
On HTTP failure (including 401), a thrown network error, or an absent response,
it returns `{ list: merged, source: 'local', cloudRead: true }` without calling
`setItem`. The existing raw cache, including JSON formatting, and existing flag value remain
untouched by that invocation. It does not reset the flag or restore a snapshot.

The returned list is the full `unionById(cloud, local)`, with cloud values winning
shared IDs. `source: 'local'` indicates the consolidation was not acknowledged;
it does not mean the list excludes cloud items. The next load reads localStorage
again, makes a fresh GET, and attempts consolidation with those current inputs.
There is at most one PUT per load and no new automatic request retry loop.

After a successful PUT, the existing flag and cache writes proceed. A valid
boolean `true` flag still bypasses consolidation and sends no PUT, so items
deleted from the cloud are not resurrected from the cache. The empty-local path
still requires no consolidation PUT. `unionById`, including its existing
handling of items without IDs, is unchanged.

## Caller behavior

Both `ProjectPriorityMatrix.jsx` and `MilestoneView.jsx` start each mount with
read permission false, set it only from that mount's usable GET result, and
pass it explicitly on every save. A stale StrictMode load cannot grant the
current effect permission. An unreadable GET leaves actual local content
visible with `云同步未完成，请检查登录或网络` and cannot be cleared by a
healthy PUT endpoint. Subsequent edits attempt local caching and remain visibly
unsynced. No automatic fetch/retry loop is added; remount/reload makes a fresh
read and follows the existing merge-flag policy.

Both components call the imported `saveSyncedList` directly with the explicit
fourth argument `{ cloudRead: cloudReadRef.current }`. The module aliases and
component-local shadowing wrappers have been removed. Permission logic is
unchanged; tests no longer require an incidental three-argument call spelling.

A separate `initialReadPending` state blocks user mutations until the current
initial loader settles, including any awaited consolidation PUT. While pending,
the polite status reads `正在加载云端数据…`, create/submit buttons are disabled,
and mutation handlers reject submissions, including implicit keyboard and
programmatic form submits. Matrix title typing is allowed and the draft remains
available for explicit submission after settlement. No add is acknowledged or
cached while pending. Milestone creation cannot open its modal while pending.
Mounted/StrictMode guards prevent stale load callbacks from unlocking controls.

A usable GET or an actual failed GET releases the UI once loading settles.
Failure leaves actual local items editable with failed sync status: saves only
attempt best-effort local caching, make no PUT, and cannot claim cloud success.
`cloudRead: false` is not an indefinite UI lock. Each network operation now has
a 15-second deadline. No automatic retry, identity assignment, or cache migration
is introduced.

The matrix skips its hydration save when `cloudRead` is false, leaving the
list cache and merge flag untouched. With a usable GET, it retains the existing
post-hydration PUT, including the full union after a failed consolidation. That
save may succeed and update status/cache, but never marks consolidation complete.
Milestones still do not autoPUT unchanged hydration; user edits can save the full
union after failed consolidation because the read itself succeeded.

Status still observes `source` and save success through the existing hook. It
does not promise cache durability, account ownership, or automatic retries.
Older/out-of-order completions, unmount, and StrictMode protections remain.
Filters, editing, adding, milestone deletion/status, project archiving, layout,
and drag behavior remain available after initial settlement. No status-hook or
protocol rewrite is added.

## Delete durability tradeoff

Browser A's initial consolidation can fail, returning a union containing X
while leaving its merge flag unset. A later component save (including matrix
hydration) can successfully upload and cache that union without setting the
flag. Browser B can then delete X from the cloud. When A reloads, its unset
flag permits unioning the stale local X into the current cloud again, potentially
resurrecting X. This risk remains until A's consolidation is acknowledged and
its merge flag is stored. The bounded failure fix preserves local data instead
of falsely marking a failed consolidation successful; it does not solve delete
durability across subsequent saves and other browsers.

## Observable PUT failures

Initial consolidation and permitted saves call the same boolean `cloudPut`
helper. Fenced saves use its safe diagnostic sink without calling the transport. Each failed call attempts one `console.warn` with the static
prefix `[app-state-sync] PUT failed` and an object containing only a fixed
category and, when available, an integer HTTP status in the range 100–599:

| Category | Meaning |
| --- | --- |
| `read_unverified` | Explicit false read permission; no network request is attempted |
| `auth_rejected` | HTTP 401 or 403 |
| `client_rejected` | Other HTTP 4xx, including 400, 413 and 422 |
| `server_error` | HTTP 5xx |
| `timeout` | The 15-second PUT fetch deadline expired; server outcome may be unknown |
| `network_error` | The request throws or rejects (including request preparation failure) |
| `unavailable` | Missing fetch implementation; absence of a token is valid cookie transport |
| `invalid_transport` | Non-callable fetch, missing/malformed response, invalid status, or inconsistent `ok`/status |

No response body, URL, cloud/local key, list contents, token, credentials, native
error, cause, or stack is logged. Status is validated without coercion; invalid
values are omitted. Response payloads are not read for diagnostics. The helper
returns `false` for missing responses or non-boolean `ok`, rather than treating
truthy malformed values as success. To preserve the existing injected transport
contract, `{ ok: true }` remains successful without a status; a supplied status
must be valid and in 200–299 for success. Successful PUTs emit no failure warning.

Warning-sink exceptions are swallowed so the helper still returns a boolean
and loader/cache/flag behavior is unchanged. Permanent failures are now
observable in the console. The existing status UI continues to observe load
source and save success; it is not extended to display these categories.
No dependency, network/telemetry endpoint, or automatic retry loop is added.

GET and PUT retain `credentials: "same-origin"`. Only a supplied, truthy
`opts.token` adds Authorization; there is no public environment token default
and no missing-token gate. An omitted or explicit empty token still attempts
cookie transport. A missing fetch remains unavailable. Storage keys and the
private route's authentication contract are unchanged by this integration.

## Concurrency and storage limits

Two loads can overlap within the same browser. A pending PUT does not set the
flag. The failed branch performs no writes, so a late failure cannot roll back
a flag or cache successfully written by another load. Deferred-response tests
cover a late failure overlapping another failure and another success, with one
PUT for each invocation.

This minimal change adds no mutex, cross-tab lock, conditional server write/CAS,
or global atomicity. Successful concurrent writers can still race; a GET captured
before another load completes can be stale when the flag is read. These two
components now block edits during their own initial load. Other callers and
cross-tab edits are not transactionally protected. Each returned view
reflects that invocation's inputs, not a promise of the newest concurrent state.

Local storage writes remain best-effort and independently swallow errors. Tests
cover flag-only, cache-only, and both writes failing after an acknowledged PUT.
`source: 'cloud'` then describes cloud success, not durable local writes or an
atomic flag/cache transaction. If the flag write fails, a later load may repeat
consolidation; if only the cache write fails, the valid flag can coexist with an
old cache. This patch does not strengthen those existing guarantees.

## Historical read-fence verification at `2f36b9a`

Actual runtime: **Node v24.21.0**, using the installed binary shown in the
commands below. Normal Vitest configuration includes `.test.js` and `.test.jsx`;
no include override or dependency/config change is used.

- Prior-attempt baseline: **96 helper + 16 UI status tests passed (112)** before edits.
- Prior-attempt RED before implementation: the expanded helper/UI run had **132 failed /
  59 passed (191)**, including new return-shape expectations. A separate real
  component fence run had **48 failed / 2 passed**, with the 16 old cases outside
  that name filter. Stateful fake-server PUTs succeeded and replaced their
  fixture, reproducing the data loss and incorrect synced status.
- GREEN helper/UI: **125 helper + 66 React status tests passed (191)**. The 96
  old helper cases and 16 old UI cases retain their intent. Successful-edit
  recovery now starts with a verified GET; failed-GET recovery is tested through
  remount. Existing out-of-order, unmount, and StrictMode cases remain covered.
- Verifier-repair RED rerun: temporarily restoring only the helper and both
  components from HEAD reproduced **48 failed / 2 passed** real-component fence
  tests on Node v24.21.0 (16 existing tests excluded by the name filter). The
  candidate files were restored afterward. The focused candidate run also
  reproduced the reported two route-source failures before the adapter change.
- Prior normal focused route/sync/resolve/gate/status run: **357 passed**, with
  the route test file unchanged. That candidate used adapters to satisfy its
  original call shape; the current follow-up removes that workaround.
- Prior actual Node v24.21.0 full Web suite: **3,087 passed across 163 files**.
  `git diff --check` passed. Only the seven authorized paths changed.

## Historical initial-read follow-up verification

The two prior allowlist-related verifier failures were the exact-three-argument
`saveSyncedList` assertions for ProjectPriorityMatrix and MilestoneView in
`app-state-route.test.js`. The earlier parent allowlist excluded that test file,
which led to the wrapper workaround recorded above. They were source-shape
failures, not proof that the explicit fourth permission argument was wrong.
The parent expanded the allowlist for this follow-up. Only those two assertions
are removed; import/load, route, key, hydration, and authentication assertions
remain. A test comment points to actual stateful React behavior coverage instead.

- RED on the unmodified `2f36b9a` components: **16 failed**, with **64 other
  React cases excluded by the test-name filter**. Deferred GET snapshots
  reproduced accepted/cached additions that late load completion could erase.
- GREEN React suite: **80 passed**. The two obsolete tests that expected pending
  edits to be accepted locally were replaced with 16 initial-load regressions;
  all other existing overwrite, race, recovery, quota, and lifecycle cases remain.
- Normal focused route/sync/gate/resolve/status run: **371 passed across 5 files**.
- Actual Node v24.21.0 full Web suite: **3,101 passed across 163 files**.
  `git diff --check` passed; exactly the six authorized paths changed. No commit,
  push, deployment, dependency change, or nested agent was used.

The new stateful server defers GET and PUT, captures GET data at request time,
and applies successful PUTs to its remote fixture. Tests cover empty, local,
and already-merged caches; disabled create/submit controls and matrix keyboard/
programmatic submission; retained typed draft; controls after both success and
failure; no PUT or remote overwrite after a failed read; pending consolidation;
and a stale StrictMode GET settling before the current GET. The keyboard case
explicitly dispatches the implicit submit event because jsdom does not implement
that browser default. This is React DOM/jsdom evidence, not a browser or live
identity verification. New independent Opus audit and production-owner rollout
verification remain pending.

Historical initial-read verification commands (actual Node v24.21.0, normal config):

```sh
export PATH="/Users/osborn/.npm/_npx/538786c08bcb9442/node_modules/node/bin:$PATH"
node --version
(cd apps/web && ../../node_modules/.bin/vitest run \
  __tests__/app-state-route.test.js __tests__/app-state-sync.test.js \
  __tests__/route-gate-hardening.test.js __tests__/resolve-user.test.js \
  __tests__/app-state-sync-status.test.jsx)
npm test --workspace human-calendar
git diff --check
```

The real-component tests assert outgoing requests, unchanged server fixtures,
failed status, and cache behavior for 503/401, invalid JSON, malformed DTOs, and
non-array values. They cover default/empty, local, and previously merged caches;
blocked edits while GET is pending; quota failure; remount union recovery; and usable
GET plus failed consolidation allowing full-union hydration/edit saves. Helper
tests additionally pin fixed diagnostic redaction, throwing warning sinks,
no loader storage writes, explicit token/cookie behavior, and unusable transport.
These are React DOM/jsdom tests with fake fetch/storage, not live identity or
production verification. Independent final-source Opus review and real-owner
rollout verification remain pending.

## Historical verification and evidence sources

Historical initial retry evidence, retained from the candidate retry note:
RED was 8 failed / 13 passed (21 total), then GREEN was 21 passed.

Historical upstream evidence, recorded in the document at `03f0d355` (not
rerun here against that commit): baseline 21 tests passed; diagnostics RED was
65 failed / 25 passed (90 total); GREEN was 90 passed. Its token-required
case cannot be kept verbatim under the final cookie contract.

The preceding integration runs used the installed dependencies and actual Node
**v24.21.0**, selected with:

```sh
export PATH="/Users/osborn/.npm/_npx/538786c08bcb9442/node_modules/node/bin:$PATH"
node --version
npm test --workspace human-calendar -- \
  __tests__/app-state-route.test.js \
  __tests__/app-state-sync.test.js \
  __tests__/resolve-user.test.js \
  __tests__/route-gate-hardening.test.js \
  __tests__/app-state-sync-status.test.jsx
npm test --workspace human-calendar
```

- Before porting the helper, the adapted sync tests reproduced **64 failed /
  32 passed (96 total)**. This is the integration RED, distinct from upstream.
- After the port, the normal focused CLI passed **278 tests across five suites**:
  route 113, sync 96, resolve-user 27, gate 26, status 16.
- All 27 existing helper tests remain, including the six auth transport tests.
  The 69 added upstream diagnostics cases retain the 90-test upstream intent:
  the no-token failure case becomes a successful empty-token cookie GET/PUT
  test; the throwing-sink unavailable case uses truly absent fetch instead of
  absent token. All other diagnostics cases are retained.
- Tests assert exact safe warnings, no sensitive data or response-body reads,
  success without warnings, and failure even if the warning sink throws. Retry,
  raw-cache/flag preservation, full union, concurrency, and best-effort local
  writes remain covered.
- The default include now discovers both `.test.js` and `.test.jsx`, with no
  dependency added. Normal CLI discovery includes all **16 status tests**.
  The prior task's **209** used an explicit programmatic include override;
  the parent-reported default verifier ran **193**, omitting those 16 before
  this configuration fix. These are historical counts, not this run's result.

The full workspace CLI passed **3,008 tests across 163 files**. A normal
`npm exec --workspace human-calendar -- vitest list` with the same five suite
filters and `--json` independently confirmed discovery of 113 route, 96 sync,
27 resolve-user, 26 gate, and 16 status tests. `git diff --check` passed, and
only the five authorized paths changed. See also the final integration evidence
in [the private-auth note](app-state-private-auth.md). No live authentication,
GUI/browser run, independent integrated-source review, Fable PASS, or
production validation was performed in that integration.

## Separate issues

The write fence prevents replacing cloud state that this mount could not read.
It does not solve successful concurrent writers or generic offline queues.
On recovery without a valid merge flag, current cloud and local-only items union
normally. With an existing true flag, a fresh GET still trusts cloud and can
replace unsent local edits; the fence does not reset that flag. Cloud values
still win shared IDs during consolidation, so offline edits to an existing ID
can also be superseded. The initial-load mutation guard in these two components
does not protect edits in other tabs or unrelated helper callers.
Per-account caches and ownership of existing unscoped local data
for an unknown or changed account remain unresolved; this patch does not
establish account isolation. Concurrent successful writes and CAS remain later
work as described above. The candidate's private route authorization and
cookie transport remain intact; the public-token fallback from the upstream
helper was deliberately not imported. Existing records already lost through
the old behavior are not recovered.
