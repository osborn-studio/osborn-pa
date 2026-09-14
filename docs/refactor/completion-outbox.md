# Bounded R42 prerequisite: completion-command outbox

This increment adds only `apps/web/lib/local/completion-outbox.js`, its dedicated
behavioral tests, and this document. It is not the full R42 package. No current page
imports it. Legacy `outbox.js`, `db.js`, caches, flags, server routes, and deployment
remain unchanged; no legacy row is migrated or deleted. This is a prerequisite only,
pending full UI/outbox/canonical cutover and Fable final review.

The original candidate documented these design inputs: repository `AGENTS.md`, the
`app/api/lib/services/life-completion-command.js`, `life-completion-rollout.js`,
`app/api/life/completion/route.js`, existing `lib/local/outbox.js` and `db.js`, and
`completion-api.md`, `completion-contract.md`, and `routes-and-rollout.md` here.
This correction follows the parent R42 command-outbox audit and test-driven-development
workflow. Browser-safe validation mirrors the reviewed service; the browser module
imports only Dexie, never the service-role server module.

## Construction and identity

```js
const outbox = createCompletionOutbox({
  principalId: approvedServerUser.id,
  // Synchronous provider snapshot of the ACTIVE UI's last server-approved UUID.
  getActivePrincipal: () => authProvider.activeApprovedPrincipalId,
  getAuthenticatedUser: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    return data.user;
  },
});
```

This is a future integration contract, not an implemented auth provider or page
wiring. Both adapters are REQUIRED. The future provider must obtain the principal
from an approved, authenticated server decision before constructing this queue and
setting its active snapshot. Do not adopt an arbitrary owner from stored commands,
local metadata, or a default account. Syntax validation cannot prove server approval.
UUID versions 1–8 and RFC variants are accepted, lowercased, and permanently captured
by the factory; there is no owner fallback or rebinding.

`getActivePrincipal()` MUST synchronously return that active UI's last server-approved
UUID string or null. It is a local correctness/lifecycle snapshot, not permission to
access the API. Enqueue, read, list, status, retry, and dismissal check it before and
after DB awaits, including within transactions. These local operations never call
`getAuthenticatedUser()` and never reject merely because `navigator.onLine` is false.
A matching active snapshot permits durable offline enqueue/read/status and reopening
that principal's queue while offline; it cannot establish a new identity from storage.
A null/invalid or different active identity denies local access.

`getAuthenticatedUser()` MUST call the actual `auth.getUser()` each time, returning
its verified user (`{id, ...}`) or null, and throwing on verification failure. Never
substitute `getSession()`, the active snapshot, cached/local metadata, decoded cookies,
or an unverified ID. The adapter's user object is not persisted or forwarded. Replay
checks BOTH the active snapshot and fresh server identity on entry, after claiming
immediately before POST, after reading the response body, and after committing the
unconfirmed response. Offline, unavailable/missing verification, or a mismatch pauses
without a POST at the dispatch boundary. An identity change after POST suppresses its
receipt and retains the unconfirmed command for same-ID replay. Online status proves
no auth; cached identity is never used as API authorization.

On sign-out/account switch/unmount, the provider must synchronously clear its active
snapshot, call `close()` on the old queue, and clear already-rendered private state.
A new account requires a new server-approved snapshot and factory. Closing prevents
further delivery immediately. Cleanup releases only this instance's claims, including
when the old principal is no longer active; it does not expose private records. The
provider implementation and event wiring are outside this ticket.

Checks are point-in-time: they cannot atomically lock browser cookies against POST,
revoke already-returned objects, or detect a switch away and back if a provider ignores
this lifecycle contract. The server route/RPC still enforce authentication and row
ownership. The principal-specific database is a correctness namespace, NOT XSS
isolation: same-origin scripts can access IndexedDB, which is not encrypted here.

## Small public API

All methods except the factory return promises. The returned API object is frozen.
Records are detached snapshots:
`{seq, command, status, attempts, lastError, dismissedAt, receipt}`.
`dismissedAt` is epoch milliseconds for a tombstone and null otherwise.
`receipt` is null until acknowledged. `principalId` is readable and immutable.

| Method | Result / behavior |
| --- | --- |
| `enqueue(command)` | Resolves with the durably stored record; never dispatches |
| `read(eventUuid)` | Record or null, with synchronous active-principal checks |
| `list({afterSeq = 0, limit = 50} = {})` | Ascending sequence page, limit 1–100; includes acknowledged and dismissed history |
| `status()` | Counts `pending`, `in_flight`, `blocked`, `acknowledged`, `dismissed`, and earliest unresolved `head` record or null |
| `replayNext()` | Attempts at most one durable head command; see states below |
| `retryBlocked(eventUuid)` | Explicitly returns only the blocked head to pending, retaining its exact command and attempt count |
| `dismissBlocked(eventUuid)` | Explicitly dismisses only a definitively rejected blocked head; retains a timestamped tombstone and exact command; repeated dismissal returns that tombstone |
| `close()` | Immediately prevents delivery, ends this instance's auth/request wait, releases its own claims with fencing, then closes its connection; idempotent |

Command fields match POST `/api/life/completion`: `source` is `goal` or `event`,
`sourceId` is a UUID, `done` is boolean, `eventUuid` is a UUID, `expectedUpdatedAt`
is null or a valid ISO timestamp, and `applyLinks` is boolean. Unknown keys,
non-plain objects, accessor fields, and malformed values reject with
`INVALID_COMMAND`. Explicit undefined values are malformed. Only omitted fields
receive defaults: generated `eventUuid`, null precondition, and `applyLinks: true`.
UUIDs normalize to lowercase; timestamps retain their exact spelling, timezone,
and up to six fractional digits. Calendar components are validated without Date
conversion. Different spellings of the same timestamp remain distinct local payloads.

The module snapshots inputs before any await and persists one canonical JSON body.
A unique event UUID index plus an IndexedDB transaction makes identical normalized
reenqueue idempotent across instances, including acknowledged and dismissed commands.
Reusing an ID with a different body throws `IDEMPOTENCY_CONFLICT` without modifying the record.
Completion and reopening are different intents and require different IDs; there is
no shallow merge. Omitting the ID generates it once for that enqueue, not per retry.
Callers requiring safe retries of the enqueue operation itself should supply an ID
and retain the original input. Storage errors propagate, never become queued success.
An operation denied after its commit may still have persisted: read/reenqueue by the
same ID after identity is verified again, rather than inventing another command.

Other API errors have `.code`: `INVALID_OPTIONS`, `INVALID_ID`, `INVALID_PAGE`,
`NOT_BLOCKED_HEAD`, `NOT_DISMISSIBLE`, `CLOSED`, `AUTH_REQUIRED`, `AUTH_UNAVAILABLE`,
`PRINCIPAL_MISMATCH`, `OFFLINE`. Raw Dexie/storage failures propagate as errors.
Auth exception details and server error bodies are neither returned nor persisted.

## Replay, leases, and blocked commands

Database name is `osborn_pa_completion_outbox_v1:<lowercase principal UUID>`.
Version 1 contains only `commands: '++seq, &eventUuid, status'`. No database is
constructed/opened on import or factory creation. There is no module singleton,
background poller, subscription, or cache materialization. Database access is lazy;
SSR import/construction/close works without IndexedDB. A verified operation needing
unavailable IndexedDB rejects rather than pretending to save.

A read/write transaction chooses the earliest sequence excluding acknowledged and
dismissed history and claims it with an instance UUID, incremented durable fencing token, and lease deadline.
Active claims return `busy`; a blocked head prevents every later command from
running, even for other sources. Concurrent calls on one instance also return
`busy`. Expired leases can be reclaimed by another tab using the SAME stored body
and event UUID. Receipt/error updates verify both owner and fencing token and require
an unexpired lease. An old request cannot overwrite a successor's acknowledgment,
block its queue, or deliver its stale receipt. Closing one instance cannot release
a different instance's claim.

Response persistence has two phases: commit the validated receipt/error under the
still-live `in_flight` claim, then verify both identities again outside the transaction.
Only after this post-commit verification does a second fenced transaction publish the
terminal status (or pending retry/pause) and release the lease. Synchronous principal
checks surround that final transaction and delivery. Public reads hide staged receipts;
peers cannot overtake the head during post-commit verification. Auth timeout, mismatch,
or close discards the staged receipt and leaves identical pending intent. A crash
between phases leaves an expiring claim for same-ID recovery. No auth or fetch awaits
occur inside Dexie transactions. A crashed instance needs no cleanup: lease expiry
permits recovery on a later explicit replay call.

Requests are at-least-once after expiry or ambiguous failure. Exactly-once effects
depend on the reviewed server RPC's principal/event UUID idempotency ledger. Local
wall-clock leases can expire early on clock jumps or late on suspension/clock
rollback; fencing still prevents stale queue mutation. No lease renewal timer is
needed. Defaults are `leaseMs: 30000` and `requestTimeoutMs: 15000`. Both must
be positive integer milliseconds up to 2147483647, with request timeout STRICTLY
shorter than the lease. Explicit invalid combinations reject with `INVALID_OPTIONS`.
An omitted timeout is `min(15000, floor(leaseMs / 2))`, so a shorter custom lease has
a valid default (minimum usable lease: 2ms). After pre-dispatch auth, request timeout
is further clamped to `min(requestTimeoutMs, leaseUntil - Date.now() - 1)`; an exhausted
lease returns `superseded` without POST. Timer scheduling and clock jumps can still
expire a lease; token/deadline checks fence both success and error writes.

Every fresh auth wait is independently bounded by `requestTimeoutMs`, outside DB
transactions. A timeout returns `paused/AUTH_UNAVAILABLE` with durable pending intent.
`close()` ends an unresolved auth wait without needing its promise to settle. This
only cancels the queue's wait; it does not cancel a shared provider's `auth.getUser`
request or another queue's work. Late auth results are ignored. A separate bounded
request wait covers fetch AND JSON reading and aborts its own fetch signal on timeout
or close. Late responses cannot deliver receipts even if the fetcher ignores abort.
Each wait cleans up its timer/listener on success, failure, timeout, or close. Tests
control `Date.now()` for deterministic lease expiry and use short actual timeout waits.

The optional `fetcher` defaults to global fetch. Transport is fixed to same-origin
`/api/life/completion`, POST, JSON, `credentials: 'same-origin'`, and
`redirect: 'error'`. There are no URL/header/token/cookie options. Only browser-managed
same-origin credentials accompany the request; no bearer tokens or explicit cookies
are persisted or forwarded. Redirects cannot forward the command to another URL.

| Replay result `state` | Meaning and caller action |
| --- | --- |
| `acknowledged` | Includes validated `command` and `receipt`, durably acknowledged before return |
| `retryable` | Includes unchanged `command`, sanitized `reason`; network/timeout, 408, 429, or 5xx left pending; stop and explicitly retry later |
| `blocked` | Includes unchanged head `command` and `reason`; no later command may overtake |
| `paused` | Only `reason` (auth/offline/HTTP 401); pending immutable intent, no principal data; restore verified matching identity before retry |
| `busy` | Another replay/lease is active; no request made |
| `superseded` | Lease lost/expired; no receipt exposed; another explicit replay can recover |
| `idle` | No unresolved commands (acknowledged/dismissed history may remain) |
| `closed` | Instance closed; no receipt exposed |

HTTP 401 after verified identity is an auth race: it returns `paused/HTTP_401`,
leaves the command pending, and stops that replay without a second POST.
400/403/404 (including disabled rollout), 409, 413, 422 and other non-retryable
HTTP failures block with `HTTP_<status>`. Invalid/mismatched 2xx JSON blocks with
`INVALID_RECEIPT`. Successful receipts require version 1, matching event/source/ID/
done/link mode, goals/events arrays, valid completion-only rows with matching event
UUID and done value, and source membership. Unexpected metadata is rejected. Receipt
and optimistic-lock timestamps preserve microseconds; no legacy entity caches are
updated. Receipt shape cannot prove ownership; the authenticated server/RPC does.

A blocked head prevents all later work until an explicit operation resolves it:

- `retryBlocked(eventUuid)` only requeues that exact blocked head. It cannot edit the
  precondition, body, or UUID, and does not itself dispatch. Same-ID replay is needed
  after an ambiguous result; repeated blind retry is not reconciliation.
- `dismissBlocked(eventUuid)` accepts ONLY a blocked head whose `lastError` is one of
  `HTTP_400`, `HTTP_403`, `HTTP_404`, `HTTP_409`, `HTTP_413`, or `HTTP_422`: the reviewed
  API's definitive no-effect rejections. It sets `status: dismissed` and `dismissedAt`,
  retains the error, sequence, attempts, exact body/UUID, and all history, and allows
  later work to proceed. It never deletes user data or automatically dismisses.
  Calling it again for that tombstone is idempotent. Identical-payload enqueue still
  returns the tombstone; changed payload with the same UUID still conflicts.
- Network/timeout/408/429/5xx pending commands cannot be dismissed this way. Neither
  `INVALID_RECEIPT` nor unknown-response/other blocked errors are dismissible. These
  may have been applied: retry the identical command ID or use a future reviewed
  server-reconciliation flow. Dismissal is not a general-purpose “assume no effect”.

For a definitive 409 version conflict, the future caller can explicitly dismiss the
old head, fetch canonical state, and create a NEW intent with a NEW UUID and fresh
`expectedUpdatedAt`. For example (separate deliberate operations, not an auto-flow):

```js
await outbox.dismissBlocked(conflictedEventUuid); // retains the old command
await outbox.enqueue({
  source: 'goal', sourceId: refreshedGoal.id, done: desiredDone,
  eventUuid: crypto.randomUUID(), expectedUpdatedAt: refreshedGoal.updated_at,
  applyLinks: true,
});
```

Any already-queued tail keeps its original sequence and payload; dismissal does not
rebase dependent commands, so each may need its own explicit conflict decision.
No UI action, canonical refresh implementation, replacement, retention/GC, or automatic
conflict workflow is included. The existing SQL already checks immutable duplicate
receipts BEFORE version checks and returns the frozen receipt on same-ID replay; this
revision does not change SQL, API, or legacy-outbox behavior.

## Executed evidence (2026-09-14 UTC)

From `apps/web`:

```sh
../../node_modules/.bin/vitest run __tests__/completion-outbox.test.js
../../node_modules/.bin/vitest run
```

TDD evidence for this correction of the reviewed `40b138a` candidate:

- Before module changes, offline enqueue rejected with `OFFLINE`, HTTP 401 returned
  `blocked`, dismissal was absent, and invalid timeout/lease combinations were accepted.
  The strengthened close regression timed out at 200ms when the auth promise was
  deliberately NOT resolved. These were observed behavioral failures.
- Adapter-contract expansion initially rejected the new required option. After the
  first implementation, 87 focused tests passed. Three additional post-commit auth
  regressions failed because a peer overtook the head while verification was pending.
  Staging under the live claim fixed those failures.
- Final focused suite: **95 tests passed** using actual Dexie and fake-indexeddb.
  Existing meaningful coverage was retained; HTTP 401 and local auth tests were updated
  to assert the corrected contract.
- Full web suite: **157 files, 2375 tests passed** (2280 other tests plus 95 outbox
  tests), Node v26.5.0 / Vitest v4.1.10.

Coverage includes durable offline enqueue/reopen with zero server-auth calls from
local operations; null/wrong active snapshots; mismatched fresh server identity;
immutable dedupe after dismissal; 409 → explicit tombstone → fresh UUID/version;
non-dismissible ambiguous outcomes; 401 pause; hung-auth timeout/close without resolving
the promise; late auth/receipt suppression; peer ownership; post-commit no-overtaking;
request timeout clamping; exact timestamp spelling; malformed receipts; stale success
AND error fencing; real IndexedDB operation failures; and timer cleanup. Auth/fetch
adapters are synthetic. No production credentials are used.

Native browser acceptance remains **unverified in this child**. The known Chromium
sandbox block was not retried or bypassed. Fake IndexedDB is not native IndexedDB
acceptance. The parent must run actual Chromium/native multi-tab IndexedDB and real
local GoTrue/Next/PostgreSQL with synthetic accounts, including a discarded successful
response followed by same-ID retry. No browser acceptance, real-server acceptance,
deployment, flag activation, or UI integration is claimed here. Full UI/outbox/canonical
cutover, reconciliation UX, and Fable final review remain pending.
