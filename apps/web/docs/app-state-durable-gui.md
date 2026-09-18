# Retained durable app-state GUI (R42)

Base: `3a6e149`. This integrates the audited PR16 outbox into the existing
`ProjectPriorityMatrix` and `MilestoneView`; it does not change the outbox,
protocol, routes, SQL, migration, Gantt, navigation, or production activation.
PR16 stays draft. Merge, deployment, independent Kimi K3 review, and actual local
GoTrue/Next/PostgreSQL acceptance belong to the parent process.

## Activation and ownership

Both public panels accept `durable` and `accountScoped`. Their defaults are the
exact comparisons `NEXT_PUBLIC_APP_STATE_DURABLE === 'on'` and
`NEXT_PUBLIC_APP_STATE_ACCOUNT_SCOPED === 'on'`. Values such as `true` do not
activate the environment flags.

| Context / props | Behavior |
| --- | --- |
| Existing account context | Its capability and mode are authoritative, including explicit false/true nested props. |
| No context, durable true | Create a durable account boundary, even if accountScoped is false. |
| No context, durable false, accountScoped true | Preserve the existing account-scoped session contracts. |
| No context, both false | Preserve legacy loading, saving, caching, defaults and status. No reliability widgets. |

Landscape keeps the original Gantt and milestone markup. Its nested milestone
panel inherits the matrix's capability, outbox and auth subscription. Each
verified capability owns one outbox and at most one controller per key. Switching
views does not create a second scheduler for the same key. StrictMode effect
cleanup disposes instances; the following effect constructs fresh instances.

## Lifecycle and privacy

`createAppStateAccountLifecycle` keeps subscription-before-verification and
performs real `auth.getUser()` before mounting business content. Auth callbacks
are synchronous hints: revocation occurs inside them, but SDK verification is
scheduled in a later task. There is no getSession or owner fallback. Repeated
visible same-principal SIGNED_IN / INITIAL_SESSION / TOKEN_REFRESHED retains the
capability and editing form after successful verification.

Durable options are additive: `durable`, `createOutbox`, `page`, `document`, and
`onRevoke`. The capability adds `durable`, `outbox`, and `getController(key)`.
`getActivePrincipal` closes over that exact capability's `isCurrent()`, not a
mutable latest account reference. Every outbox authentication invocation calls
real `auth.getUser()` again:

- A successful response with a different/invalid principal or explicit null
  revokes the exact current capability, closes its outbox and controllers, hides
  and makes private DOM inert synchronously, then notifies React. No SDK auth
  event is required. Late responses from an old capability cannot revoke a new
  one, including A → B → A.
- A thrown transport/service error, an error-bearing response, or an incomplete
  response pauses cloud work without treating it as proof of another identity.
  An already-verified warm page can still commit locally. Raw errors are neither
  displayed nor logged.
- A cold page without successful getUser remains on identity verification UI.
  Its local database is left intact.

Only durable mode binds pagehide, pageshow and visibilitychange. Suspension
revokes authority and hides/inerts private DOM synchronously (and closes native
conflict/history dialogs). Visibility/pageshow resume, including persisted page
restores, requires fresh getUser before private actions. Old pointer callbacks,
functional updates and async completions remain capability-fenced. Cleanup
cancels listeners/timers/channels and closes the outbox; it never deletes caches
or queue records. Only the audited outbox can release its own fenced leases.

## Controller API and data flow

`createDurableAppStateController({ outbox, key, isCurrent, schedule,
channelFactory, eventTarget })` exposes:

- `getSnapshot()`, `subscribe(listener)`, `start()`, `dispose()`.
- `submit(value, observedSnapshot)` → boolean local-commit result;
  `retryLocal()` repeats the exact captured request.
- `refresh()` reads cloud then local state; `retry()` requests a fresh read and
  bounded recovery; `replay()` calls only audited `replayNext(key)`.
- `prepareResolution()`, `resolve(choice, selectedOperationId)`, `history()`.

`useDurableAppState(account, key)` subscribes with `useSyncExternalStore`, starts
the shared controller once, and returns `{ controller, state, enabled, submit,
locked }`. Local commit/recovery and uncertain decisions fence new submissions;
cloud network delivery does not lock an otherwise ready editor indefinitely.

The durable data plane uses only the audited outbox. It does not call legacy
load/save helpers, scoped-session.save, read/import/delete old global caches, or
guess an owner. Initial zero-intent reads never enqueue or PUT. Recovery schedules
only existing explicit user intents. A present empty list stays empty, including
reload; matrix default seeds and hydration writes are disabled in durable mode.

Projection uses the newest unresolved retained local full-list candidate ahead
of the current-cloud snapshot. A newer or failed GET cannot discard it. An
acknowledgement receipt is history, never the current-cloud projection. The UI
labels local versus cloud projection and warns that cached cloud cannot prove
current state. A failed initial cloud read does not enable new writes.

Each submit synchronously copies its full list, shown generation and shown cloud
revision and allocates one operation ID before awaiting. Forms retain their
original observation across peer updates. A stale intent becomes a retained
conflict rather than silently adopting the latest generation. Empty arrays are
valid. IDB transaction completion is the only “本机已保存” boundary. If a subsequent
snapshot fails, the committed operation is retained in controller state with an
explicit reread notice; it is not mislabeled as the previous cloud success.

## Scheduling, statuses and notifications

One controller owns one timer and one active replay. Network failures get a
bounded exponential retry run (five attempts, 1/2/4/8-second delays before the
fifth attempt). Conflict, blocked and auth pauses stop automatic replay. Manual
recheck or an online hint can start another bounded run, always with the original
operation ID. Disposal prevents further delivery to subscribers.

`busy` means another writer still owns a lease, not a failed network request.
The core intentionally omits lease expiry from its public snapshot. Controllers
therefore wait 30.25 seconds, through the unmodified default 30-second lease,
without consuming the network retry budget or force-clearing ownership. Five
consecutive busy observations bound contention; explicit recheck/online can
restart it. A crash/reload lease can thus recover automatically after 30 seconds.

BroadcastChannel sends only the constant string `refresh`: no principal, token,
body, key or value. Receivers reread their own DB under their own capability and
use the core's generation CAS. Receipt of a hint emits no new hint. Notifications
do not grant authority, replace dirty form inputs, or supersede auth/page fences.

Status text distinguishes initial reading, saving locally, local pending,
unknown/reconciling responses, cloud acknowledged, cloud acknowledged with
current-read failure, conflict, blocked, storage failure and unavailable identity.
Local retry retains the original immutable request; cloud recheck never invents
a replacement ID to bypass conflicts. No “synced” inference is made from IDB.

## Retained actions and recovery UI

The matrix retains its JARVIS palette, table, quadrant canvas, add, inline rename,
numeric/date fields, drag, archive, sorting, quadrant filters, selection, desktop
splitter and Landscape. On narrow screens the table and canvas stack while the
table remains scrollable. Numeric/date typing commits once on blur/Enter; drag
updates visually and commits one full-list intent at pointerup. Old-identity
pointerup cannot submit. Failed saves leave inline input or an explicit
recoverable full-list preview; there is no success notice on storage failure.
The add title clears only after that operation's local commit.

Milestones retain cards/countdowns, create/edit, all form fields, status cycling,
filters and delete. Deleting the last card commits a real `[]`. The modal closes
only after local commit. A failed local submission locks its visible original
name/date/status/note and exposes **重试本机保存（原提交） inside the dialog**. It never
uses a generic Save button to send a hidden older value after visible edits.
Retry uses the original operation ID/value/generation/revision. Cancel/Escape
closes the form without deleting the retained recovery candidate. Focus goes to
the retry action after failure and returns to the opener after closing.

Only submitted, locally committed candidates survive full navigation. Merely
typed drafts and failed, uncommitted form inputs are memory-only. The UI says so;
no claim is made that arbitrary unsubmitted drafts survive BFcache or navigation.

## Conflict and history

The original status surface opens compact native dialogs labeled 处理冲突 and
处理历史. Desktop compares cloud and local sections; narrow screens stack them.
All affected candidates and their total count are displayed, including explicit
empty-list labels. Titles/names, status, dates, priority values, notes, rationales
and stakeholders use business labels; raw JSON/UUIDs are not normal UI content.

`prepareResolution` supplies the complete affected set and exact displayed cloud.
No local candidate is preselected. The user explicitly chooses 采用云端, or selects
one complete candidate and chooses 保留本机并重新提交. The resolution/preview IDs,
replacement operation ID and copied value are fixed once submission begins.
Double clicks and uncertain-result retries reuse that input. A stale decision
keeps the selection, requires a fresh displayed preview, then a new confirmation.
Unknown original requests must be rechecked; there is no dismiss-queue or forced
overwrite action. Closing a dialog never deletes or resolves anything.

History derives unique resolution IDs from retained operation markers and reads
each through `readResolution`. Both cloud/local choices, complete original
candidates, displayed cloud, and current replacement status survive reopen.
A cloud choice is not an ACK of originals. A local replacement uses the displayed
revision and can still receive 412 after a subsequent remote write. Dialogs
support focus, Escape and focus return.

## Validation and remaining gates

Unit/GUI tests use the real audited core with fake-indexeddb (including an actual
transaction abort), synthetic auth/HTTP and retained public panels. The suite
covers failed local retry, preserved fields/IDs, no load writes, empty lists,
pending projections, late completion, same-principal preservation, A/B/A,
suspension/resume, silent getUser mismatch/null, transient failures, stale
pointerup, notification privacy/disposal, dependent previews, competing/stale/
uncertain decisions, replacement 412 and retained history. A fake-clock test
keeps a crashed writer's real stored lease through 30 seconds and verifies one
same-ID eventual acknowledged replay without changing the core lease.

`node apps/web/scripts/test-app-state-durable-gui-browser.mjs` bundles actual
public React panels, their real imports (including Gantt), controller and outbox.
Only the Supabase adapter is aliased to synthetic auth. It uses native Chromium
IndexedDB, fresh profiles and a disposable synthetic HTTP server, never
fake-indexeddb. At 1440/390 it exercises real button/type/pointer actions,
transaction-abort retry inside the modal with every field and original ID,
reload/network recovery with eventual ACK, conflict/cloud/local/history,
keyboard/focus, sentinel caches, account changes and Landscape sharing. Failure
diagnostics include status text and operation metadata, excluding bodies,
principals and tokens. Optional `APP_STATE_DURABLE_GUI_EVIDENCE` writes screenshots
and JSON. Missing Chromium is a failure; cleanup closes browser, profile/server.
The Node 22/24 workflow runs it after the two unchanged native core harnesses.

BFcache is accepted only if a real navigation produces pageshow.persisted=true;
otherwise the harness reports **NOT ACCEPTED**. Synthetic page events only prove
unit-level fencing. The builder environment rejects all three scripts' local
HTTP listen with `EPERM`; native pointer/Chromium and BFcache acceptance must be
run by the parent's unsandboxed outer verifier. Actual Next/GoTrue/PostgreSQL
browser acceptance and independent Kimi K3 final-source review are not claimed
here. No production, credential, billing, agent, or deployment changes are made.

Builder result (2026-09-18, Node 26.5.0): `npm test --workspace human-calendar`
passed **175 files / 3,892 tests**, retaining all 3,842 baseline tests.
New regression tests were first observed RED for modal retry, silent auth
revocation, abandoned lease scheduling, and post-commit snapshot status, then
GREEN after their fixes. `git diff --check` passed. All three native scripts were
invoked and failed at localhost `listen EPERM` before browser execution; this is
an environment failure, not a native acceptance pass. Node 22/24 execution is
wired in the existing workflow but was not claimed from this builder runtime.
