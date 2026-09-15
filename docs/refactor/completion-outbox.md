# Bounded R42 prerequisite: completion-command outbox with causal v2 transport

This increment extends only `apps/web/lib/local/completion-outbox.js`, adds
`apps/web/__tests__/completion-outbox-v2.test.js`, and updates this document.
The existing 146-case `completion-outbox.test.js` suite remains unchanged. This is
a bounded R42 prerequisite. No current page imports it. Legacy `outbox.js`, `db.js`, caches, flags, server routes, and deployment
remain unchanged; no legacy row is migrated or deleted. This is a prerequisite only,
pending full UI/outbox/canonical cutover and Fable final review.

The original candidate documented these design inputs: repository `AGENTS.md`, the
`app/api/lib/services/life-completion-command.js`, `life-completion-rollout.js`,
`app/api/life/completion/route.js`, existing `lib/local/outbox.js` and `db.js`, and
`completion-api.md`, `completion-contract.md`, and `routes-and-rollout.md` here.
This correction follows the parent R42 command-outbox audit and test-driven-development
workflow. Browser-safe validation follows the reviewed service, with a stricter
explicit-precondition requirement at enqueue. The browser module imports Dexie and the pure shared
`lib/life/completion-v2-contract.js`, never the service-role server module.
V1 validation remains unchanged; v2 request and receipt validation use the shared
contract directly, without a browser mirror. This queue is unreleased and has no production consumers.

## Construction and identity

```js
const outbox = createCompletionOutbox({
  principalId: approvedServerUser.id,
  protocolVersion: 2, // Optional: 1 (default) or 2; selects ENQUEUE only.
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
`{seq, protocolVersion, command, status, attempts, lastError, serverCode, dismissedAt, receipt}`.
`dismissedAt` is epoch milliseconds for a tombstone and null otherwise.
`receipt` is null until acknowledged. `principalId` is readable and immutable.

| Method | Result / behavior |
| --- | --- |
| `enqueue(command)` | Resolves with the durably stored record; never dispatches |
| `read(eventUuid)` | Record or null, with synchronous active-principal checks |
| `list({afterSeq = 0, limit = 50} = {})` | Ascending sequence page, limit 1–100; includes acknowledged and dismissed history |
| `status()` | Counts `pending`, `in_flight`, `blocked`, `acknowledged`, `dismissed`, and earliest unresolved `head` record or null |
| `replayNext()` | Attempts at most one durable head command; see states below |
| `retryBlocked(eventUuid)` | Rechecks local claim guards; returns the blocked head to pending only if they pass, retaining its exact command and attempt count |
| `dismissBlocked(eventUuid)` | Explicitly dismisses a definitively rejected or never-attempted predecessor-dismissed blocked head; retains a timestamped tombstone and exact command; repeated dismissal returns that tombstone |
| `requestPersistence()` | Explicit future user-gesture call to optional `navigator.storage.persist()`; returns the storage status string described below |
| `persistenceStatus()` | Queries optional `navigator.storage.persisted()` without requesting a grant; returns the storage status string described below |
| `close()` | Immediately prevents delivery, ends this instance's auth/request/storage waits, releases its own claims with fencing, then closes its connection; idempotent |

V1 command fields match POST `/api/life/completion`: `source` is `goal` or `event`,
`sourceId` is a UUID, `done` is boolean, `eventUuid` is a UUID, `expectedUpdatedAt`
is null or a valid ISO timestamp, and `applyLinks` is boolean. Unknown keys,
non-plain objects, accessor fields, and malformed values reject with
`INVALID_COMMAND`. Caller-supplied valid `eventUuid` and an own `expectedUpdatedAt`
property are REQUIRED; null must be an explicit choice. Missing or undefined values
reject before opening storage. Only omitted `applyLinks` defaults to true. The queue
never generates a command UUID or silently discards a supplied CAS precondition.
UUIDs normalize to lowercase; timestamps retain their exact spelling, timezone,
and up to six fractional digits. Calendar components are validated without Date
conversion. Different spellings of the same timestamp remain distinct local payloads.

The module snapshots inputs before any await and persists one canonical JSON body.
A unique event UUID index plus an IndexedDB transaction makes identical normalized
reenqueue idempotent across instances, including acknowledged and dismissed commands.
Both stored protocol and body must match. Reusing an ID with a different protocol or body throws `IDEMPOTENCY_CONFLICT` without modifying the record.
Completion and reopening are different intents and require different IDs; there is
no shallow merge. Callers must generate the ID before invoking asynchronous enqueue
and retain that ID and original input for retries of enqueue itself. Storage errors
propagate, never become queued success.
An operation denied after its commit may still have persisted: read/reenqueue by the
same ID after identity is verified again, rather than inventing another command.

## Protocol and causal admission

The optional factory `protocolVersion` accepts exactly numeric 1 or 2 and defaults
to 1 only when omitted. It selects normalization and the protocol of NEW enqueue
operations. Each new row stores an unindexed `protocolVersion` beside its immutable
JSON body. The existing database name, version, table and indexes are unchanged.
Only a missing stored field means legacy v1. Explicit null, undefined, strings, and
unknown versions remain invalid; they never fall back to v1. Views expose the stored
value (or 1 for a missing legacy field). An unsupported head blocks before a new
claim/POST with `UNSUPPORTED_PROTOCOL`, null `serverCode`, and no safe dismissal.

Replay selects BOTH the route and receipt validator from the persisted row:
v1 uses `/api/life/completion`, v2 uses `/api/life/completion/v2`. A default-v1 factory
can replay stored v2, and a v2 factory can replay legacy v1. Changing the factory
never rewrites a body, UUID, precondition, or existing row protocol.

V2 uses `validateCompletionV2Command` from the pure shared contract. Both
`expectedUpdatedAt` and `predecessorUuid` must be own keys, with exactly one non-null:
a direct timestamp command has a null predecessor; a causal command has a null
timestamp and a predecessor UUID. The timestamp spelling and microseconds remain
unchanged. See [the portable protocol](completion-v2-api.md) for the exact shape.

All admission checks and insertion run in the SAME existing IndexedDB read/write
transaction, including competing tabs, in this order:

1. Same UUID plus same stored protocol and exact normalized JSON returns the
   existing row, including acknowledged history and dismissed tombstones. Any
   mismatch throws `IDEMPOTENCY_CONFLICT` before dependency checks.
2. A NEW UUID referenced as predecessor by ANY existing nonterminal v2 command
   rejects with `FORWARD_DEPENDENCY`. This prevents an unknown remote UUID later
   being introduced locally as a forward edge or cycle: A(pred B missing), then
   B(pred A), including cross-source commands. There is no DAG scheduler.
3. Find the latest nonterminal same `source` kind AND `sourceId` by sequence.
   Nonterminal means pending, in flight, or blocked. Any such row prevents a direct
   non-null timestamp command, retaining the old v1 CAS guard. V1 explicit-null CAS
   also rejects when ANY nonterminal same-source v2 exists. V2 predecessor form
   must reference the latest nonterminal same-source row when one exists.
4. A known local predecessor must have an earlier sequence and must not be
   dismissed. An acknowledged predecessor's stored receipt must validate against
   its OWN protocol and immutable body, and contain the requested target ID in
   the correct goals/events array. A pending/in-flight/blocked predecessor must
   share the source kind/ID or have `applyLinks: true`. This establishes only
   plausibility; it invents no offline link graph. Failures use
   `DEPENDENT_PRECONDITION` (or `FORWARD_DEPENDENCY` for sequence order).

An unknown local predecessor is allowed as a remote/server UUID; the server checks
ownership and versions. **Do not compare it against the latest acknowledged local
row**: another device may have acknowledged newer state. These explicit decisions
supersede the inaccurate local-ACK comparison and dependency assumptions in the
parent-consulted Fable5.1 design. No new Fable run is claimed by this increment.

V1 null CAS behind only v1 intents retains its existing explicit opt-out behavior;
it is never selected automatically. Global FIFO remains mandatory across protocols
and sources. The queue does not refresh/rebase preconditions, rewrite links, reorder
work, or skip a blocked head.

Read-only inspection of the actual route/service confirmed that `eventUuid` is
already required and error JSON is `{error: {code, message}}`. The v1 server still allows
omitting `expectedUpdatedAt` for other callers; this unreleased outbox intentionally
requires an explicit choice and always sends it. No server schema/API change is needed.

Other API errors have `.code`: `INVALID_OPTIONS`, `INVALID_ID`, `INVALID_PAGE`,
`NOT_BLOCKED_HEAD`, `NOT_DISMISSIBLE`, `CLOSED`, `AUTH_REQUIRED`, `AUTH_UNAVAILABLE`,
`PRINCIPAL_MISMATCH`, `OFFLINE`. Raw Dexie/storage failures propagate as errors.
Auth exception details and server free text/details are neither returned nor persisted;
only the allowlisted `serverCode` is retained from error bodies.

## Storage persistence limits

IndexedDB is **best-effort by default**. Import, factory construction, and database
open never call `persist()` or `persisted()` and never trigger a persistence prompt.
A future UI may call `requestPersistence()` deliberately from a user gesture; there
is no UI wiring here. Both methods check the active principal before/after awaits,
use `requestTimeoutMs` as a bound, and require no fresh server auth, network, or DB
open. Close cancels all this instance's outstanding waits, including concurrent
storage/auth/request waits. The browser storage operation itself cannot be cancelled;
late results are ignored, and no result is cached as a grant.

| Returned string | Meaning |
| --- | --- |
| `persistent` | That explicit browser API call returned boolean true |
| `best-effort` | It returned boolean false (including a denied persistence request) |
| `unsupported` | The requested optional storage method is absent or not callable |
| `unknown` | The API threw, timed out, or returned a non-boolean result |

Identity/close failures still reject with their normal lifecycle error codes, rather
than returning a storage status. `persistenceStatus()` reports only what `persisted()`
says now; it does not infer a grant from a prior successful request. A persistence
grant is an origin-level browser policy signal, not per-principal isolation or a
backup. IndexedDB never guarantees survival of eviction, device loss, or user-cleared
site data. Safari/iOS behavior requires later real-device validation. Navigator doubles
in these tests are API/lifecycle checks, not browser persistence or durability proof.

## Replay, leases, and blocked commands

Database name is `osborn_pa_completion_outbox_v1:<lowercase principal UUID>`.
Version 1 contains only `commands: '++seq, &eventUuid, status'`. No database is
constructed/opened on import or factory creation. There is no module singleton,
background poller, subscription, or cache materialization. Database access is lazy;
SSR import/construction/close works without IndexedDB. A verified operation needing
unavailable IndexedDB rejects rather than pretending to save.

A read/write transaction chooses the earliest sequence excluding acknowledged and
dismissed history and claims it with an instance UUID, incremented durable fencing token, and lease deadline.
Normal live claims (remaining duration > 0 and <= this instance's configured `leaseMs`)
return `busy`; a blocked head prevents every later command from
running, even for other sources. Concurrent calls on one instance also return
`busy`. Expired leases can be reclaimed by another tab using the SAME stored body
and event UUID. An in-flight lease whose remaining duration exceeds `leaseMs` is
suspicious after clock rollback and can also be reclaimed under a NEW fence. Tabs
should use the same lease configuration; differing durations can cause early reclaim.
Receipt/error updates require the unchanged owner and fencing token in the same readwrite transaction. Expiry only permits a peer to reclaim; it does not revoke an unreclaimed owner. Slow successful auth/HTTP can therefore settle after the deadline without looping forever. An old request cannot overwrite a successor's acknowledgment,
block its queue, or deliver its stale receipt. Closing one instance cannot release
a different instance's claim.

Response persistence has two phases: commit the validated receipt/error under the
still-owned `in_flight` claim, then verify both identities again outside the transaction.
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
wall-clock leases can expire early on forward jumps or suspension. The suspicious
remaining-duration check bounds rollback recovery on the next replay attempt, but
small rollbacks within the configured duration can still delay recovery. Fencing
prevents stale queue mutation; server UUID idempotency remains the effects authority.
No lease renewal timer is needed. Defaults are `leaseMs: 30000` and `requestTimeoutMs: 15000`. Both must
be positive integer milliseconds up to 2147483647, with request timeout STRICTLY
shorter than the lease. Explicit invalid combinations reject with `INVALID_OPTIONS`.
An omitted timeout is `min(15000, floor(leaseMs / 2))`, so a shorter custom lease has
a valid default (minimum usable lease: 2ms). After pre-dispatch auth, request timeout
is further clamped to `min(requestTimeoutMs, leaseUntil - Date.now() - 1)`; an exhausted
lease returns `superseded` without POST. Timer scheduling and clock jumps can still
expire a lease; transactional owner/fence checks protect both success and error writes; an elapsed deadline alone cannot suppress an otherwise owned result.

Every fresh auth wait is independently bounded by `requestTimeoutMs`, outside DB
transactions. A timeout returns `paused/AUTH_UNAVAILABLE` with durable pending intent.
`close()` ends an unresolved auth wait without needing its promise to settle. This
only cancels the queue's wait; it does not cancel a shared provider's `auth.getUser`
request or another queue's work. Late auth results are ignored. A separate bounded
request wait covers fetch AND JSON reading and aborts its own fetch signal on timeout
or close. Late responses cannot deliver receipts even if the fetcher ignores abort.
Each wait cleans up its timer/listener on success, failure, timeout, or close. Tests
control `Date.now()` for deterministic lease expiry/rollback without sleeps and use
short actual timeout waits for hung adapters.

The optional `fetcher` defaults to global fetch. Transport is fixed to same-origin
the persisted protocol's `/api/life/completion` or `/api/life/completion/v2`, POST, JSON, `credentials: 'same-origin'`, and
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
| `superseded` | Claim taken over, or pre-dispatch lease budget exhausted; no receipt exposed; another explicit replay can recover |
| `idle` | No unresolved commands (acknowledged/dismissed history may remain) |
| `closed` | Instance closed; no receipt exposed |

HTTP 401 after verified identity is an auth race: it returns `paused/HTTP_401`,
leaves the command pending, and stops that replay without a second POST.
400/403/404 (including disabled rollout), 409, 413, 422 and other non-retryable
HTTP failures block with `HTTP_<status>`. A TypeError/network failure or AbortError
while reading a successful body returns retryable `NETWORK_ERROR`, leaving the same
UUID/body pending because the server may already have committed. SyntaxError/malformed
JSON and invalid/mismatched 2xx receipt shapes block with `INVALID_RECEIPT`. Successful
v1 receipts require version 1, matching event/source/ID/done/link mode, goals/events arrays, valid completion-only rows with matching event
UUID and done value, and source membership. Unexpected metadata is rejected. Receipt
and optimistic-lock timestamps preserve microseconds; no legacy entity caches are
updated. Receipt shape cannot prove ownership; the authenticated server/RPC does.
V2 uses `validateCompletionV2Receipt` from the pure shared contract: version 2,
matching predecessor, valid resolved timestamp equal at microsecond precision to a
direct precondition, and a source version strictly later than the resolved token.
Any shared validation exception becomes blocked `INVALID_RECEIPT`, with null server
code and no safe dismissal. Returned/stored receipt snapshots are never rewritten.

For HTTP errors, parsing the optional JSON body shares the EXISTING fetch deadline;
there is no second timeout allowance. Only `error.code` matching one of these exact,
bounded strings survives as `serverCode`: `VERSION_CONFLICT`, `IDEMPOTENCY_CONFLICT`,
`LINK_OWNERSHIP_CONFLICT`, `PREDECESSOR_UNKNOWN`, `PREDECESSOR_MISMATCH`, `INVALID_COMMAND`, `BODY_TOO_LARGE`, `NOT_FOUND`,
`UNAUTHORIZED`, `INTERNAL_ERROR`, `TEMPORARILY_UNAVAILABLE`. Missing, invalid, or
unknown codes become null. Messages, details, and other error fields are never stored
or returned. `lastError`/replay `reason` remain `HTTP_<status>` and alone govern the
existing dismissal policy; `serverCode` does not change retry or dismissal behavior.

All HTTP response outcomes and repeated blocked-head results expose `serverCode`,
as do stored/read/list records and `status().head`. Successful receipts and local
network/invalid-receipt results expose null. Idle/busy/superseded/closed and local auth
pauses have no server response code. A blocked retry that passes local guards and each new claim clear
the previous code/error; every new response replaces them. Dismissal retains both.
Older stored rows without the field read as null; no IndexedDB schema bump is needed.

Error-body parse failure, timeout, or even receipt-shaped error JSON retains the known
HTTP rejection with null code; it cannot acknowledge a command or turn a 409 into a
network-only result. HTTP 401 remains pending/paused even if its body cannot be read.
Close or an identity change still suppresses response delivery through the existing
principal fences. Late error bodies cannot overwrite a newer result.

A blocked head prevents all later work until an explicit operation resolves it:

- `retryBlocked(eventUuid)` only requeues that exact blocked head if the local guards pass. It cannot edit the
  precondition, body, or UUID, and does not itself dispatch. Same-ID replay is needed
  after an ambiguous result; repeated blind retry is not reconciliation.
- `dismissBlocked(eventUuid)` retains the existing HTTP policy for a supported-protocol blocked head whose `lastError` is one of
  `HTTP_400`, `HTTP_403`, `HTTP_404`, `HTTP_409`, `HTTP_413`, or `HTTP_422`. It sets `status: dismissed` and `dismissedAt`,
  retains the error, sequence, attempts, exact body/UUID, and all history, and allows
  later work to proceed. It never deletes user data or automatically dismisses.
  Calling it again for that tombstone is idempotent. Identical-payload enqueue still
  returns the tombstone; changed payload with the same UUID still conflicts.
- Network/timeout/408/429/5xx pending commands cannot be dismissed this way. Neither
  `INVALID_RECEIPT` nor unknown-response errors are dismissible. These
  may have been applied: retry the identical command ID or use a future reviewed
  server-reconciliation flow. Dismissal is not a general-purpose “assume no effect”.

Before a v2 head is newly claimed or POSTed, the claim transaction checks whether
its known local predecessor is now dismissed. A live peer lease remains protected.
An available head with zero attempts becomes blocked `PREDECESSOR_DISMISSED`, with
null `serverCode`, unchanged body/UUID, and no POST or attempt increment. Explicit
`dismissBlocked` may tombstone that never-attempted intent. Its next descendant then
blocks recursively when it reaches the head; there is no automatic dismissal.
`retryBlocked` rechecks the same guard and leaves this intent blocked.

If the descendant already has any attempts, this local guard instead blocks it as
`DEPENDENCY_UNCERTAIN`, which is NOT dismissible. Even a claim that never actually
reached fetch counts as ambiguous. An expired claim blocked this way loses its
owner under a new fence, so a late response cannot publish. No dependency is rewired.
This guard also applies after a predecessor's 409 `IDEMPOTENCY_CONFLICT`: that UUID
could already exist on the server, but a locally dismissed predecessor must never
cause an unsent descendant to POST. Dismissal is not proof that the predecessor UUID
is absent remotely. Enqueue referencing a known tombstone rejects outright.

For a definitive 409 version conflict, the future caller can explicitly dismiss the
old head, fetch canonical state, and create a NEW intent with a NEW UUID and fresh
`expectedUpdatedAt`. For example (separate deliberate operations, not an auto-flow):

```js
await outbox.dismissBlocked(conflictedEventUuid); // retains the old command
const replacementIntent = {
  source: 'goal', sourceId: refreshedGoal.id, done: desiredDone,
  eventUuid: crypto.randomUUID(), expectedUpdatedAt: refreshedGoal.updated_at,
  predecessorUuid: null, // v2 direct form; omit this key for a v1 factory
  applyLinks: true,
};
await outbox.enqueue(replacementIntent); // retain this exact input for enqueue retries
```

Any already-queued tail keeps its original sequence and payload; dismissal does not
rebase dependent commands, so each may need its own explicit conflict decision.
No UI action, canonical refresh implementation, replacement, retention/GC, or automatic
conflict workflow is included. The existing SQL already checks immutable duplicate
receipts BEFORE version checks and returns the frozen receipt on same-ID replay; this
revision does not change SQL, API, or legacy-outbox behavior.

## Historical v1 evidence (2026-09-14 UTC)

Previously reviewed v1 implementation: `66a3c21762002e9b8bb4aeff5e6f7a8a4056dd98`.
The machine-readable [verification record](evidence/completion-outbox.json) binds
these results to that exact source, with the Fable closure and native scenarios.
Those results apply to that earlier module, not to the causal v2 changes below.

- Actual osstack final correction `task_da640581`: 264 tests / 4 related suites passed.
- Parent full Web suite on Node22.22.1: 2,426 tests / 157 files passed.
- Queue-specific unit suite: 146 cases using Dexie/fake-indexeddb and controlled
  auth/fetch doubles. These are not browser or PostgreSQL proofs.
- Parent native Chromium + real local GoTrue/Next16.3.4/PostgreSQL: 10 groups passed.
  They cover true offline persistence without auth/network, frozen same-ID replay
  after a deliberately discarded successful response, native reload, exact timestamp
  reopen, two-tab claims, linked goal/event receipts, actual409/dismissal, dependency
  admission, slow auth/response convergence, and actual account switching.
- The slow native scenario adds real9second waits to each auth/response. It exceeds
  the30second lease after claim but acknowledges one actual operation without a loop.
- Actual Fable5.1 closure: PASS for this dormant module's bounded scope.

Test-first evidence: the preceding hardening stage observed43 failures before its
implementation; the final lease correction observed4 focused behavioral failures
before changing the module. An earlier executor attempt lacked dependencies and
ran no behavioral tests. Another verified attempt failed integration because a
root dependency symlink was unintentionally tracked. Neither attempt was accepted;
the successful task contains only the intended3source/document paths. Parent full
unit verification used an identical-lock installed dependency tree through ignored
package links, and native verification used a separately bundled fixture.

From `apps/web`, run the focused verifier:

```sh
../../node_modules/.bin/vitest run __tests__/completion-outbox.test.js   __tests__/life-completion-command.test.js __tests__/outbox.test.js   __tests__/outbox-heartbeat.test.js
```

No production data was used or modified. No UI/legacy-queue cutover is implemented.
Physical Safari/iOS persistence, eviction behavior and native causal chains remain
separate gates. Historical v1 evidence is not proof of v2 readiness. Repository CI runs the full web suite; the native local
integration fixture additionally requires the isolated synthetic Supabase environment.

## Final Fable convergence correction

A lease deadline is a takeover threshold, not a second publication authority. Both staged and terminal writes verify owner+fence inside their IndexedDB transactions. A peer reclaim increments the fence and still suppresses any old success/error; if no peer reclaims, slow successful auth and HTTP can acknowledge even after the nominal deadline. The regression advances the logical clock by9seconds per auth/POST and converges in one request. Idle/busy/blocked heads do not repeat server auth after selection. A non-object adapter rejection is preserved instead of producing a secondary TypeError.

`close()` prevents delivery synchronously, but its cleanup promise can reject on storage failure; callers must catch/report that durability failure. Do not silently describe failed cleanup as successful. HTTP403/404 dismissal is always an explicit user action, never automatic rollout fallback; the actual current flag-off API returns404. Future UI must distinguish rollout availability before offering destructive intent resolution.


## Causal v2 verification and cutover gates

This isolated coding increment ran Vitest with Dexie/fake-indexeddb and controlled
HTTP/auth doubles. The test-first run had 40 new failures while all 146 original
cases passed. After implementation, all 56 new v2 cases and all 146 unchanged v1
cases passed; the full focused run passed 541 tests across seven outbox/contract/service
suites. `git diff --check` also passed. These are behavioral checks, **not native IndexedDB, real HTTP/RPC,
PostgreSQL, or browser durability proof**. No mock is presented as a real RPC.
The parent actual osstack process owns commits and the separate native Chromium +
local API verification; this worktree ran no nested osstack or spawned agents.

The new cases cover mixed-protocol FIFO and opposite-default replay, missing legacy
versus invalid protocol metadata, exact offline chains/lost-response retries,
transactional sibling/cycle admission, v1 and cross-source predecessors, stale local
ACK/remote chains, receipt microseconds, dismissal recursion, ambiguous attempted
heads, live/expired fencing, account changes, and slow acknowledgment. The original
identity, timeout, close, lease and account suite is preserved without edits.

Run the outbox and adjacent contract/service regressions from `apps/web`:

```sh
../../node_modules/.bin/vitest run __tests__/completion-outbox.test.js __tests__/completion-outbox-v2.test.js __tests__/completion-v2-contract.test.js __tests__/life-completion-command.test.js __tests__/life-completion-command-v2.test.js __tests__/outbox.test.js __tests__/outbox-heartbeat.test.js
```

The UI cutover remains explicitly pending. The first actual UI consumer MUST
understand both protocols and persisted routing. An old v1-only bundle must NEVER
read or drain new v2 rows; retaining the same database is not backwards-compatible
with that old consumer. The parent must provide the bundle/tab lifecycle gate before
v2 enqueue is reachable. No UI, flags, database migration, API, or deployment changes
are part of this increment.

An acknowledged frozen receipt must NEVER override a later pending UI intent.
Future projection/reconciliation must retain the latest local intent while handling
historical acknowledgments; this module does not project UI or update local goal or
event rows. Generic legacy completion writers/outboxes must be cut over or excluded
from these intents before enabling the UI, so they cannot bypass causal preconditions
or race the canonical version. Native causal-chain verification, rollout availability,
old-bundle exclusion, and that UI/generic-writer reconciliation are release gates,
not functionality delivered here.


## Causal transport execution evidence — 2026-09-14

Runtime `ac19e7e8e7c2fdb7b42a1dbcf909f0b1e5335ac1` passed actual osstack514 focused tests; original146 v1 cases are unchanged and56 v2 cases were added. Parent Node22.22.1 full Web suite passed160 files/2,703 tests. Native Chromium with local GoTrue, Next and PostgreSQL passed9 v2 groups/10 command POSTs and10 v1 compatibility groups/12 POSTs. The v2 scenarios cover three truly offline chained intents, a lost real successful response, reload, two tabs, mixed protocol rows, stale local ACK plus newer remote predecessor, real UUID conflict and recursive local dismissal, forward-cycle rejection, unknown remote predecessor, and account switching. The v1 native suite also retains real9second auth/response delays that exceed the original lease without duplicating a committed operation. See [sanitized exact-source evidence](evidence/causal-outbox.json).

Fable5.1 completed the design consultation. Its **source-code audit remains pending** because the available session quota is exhausted until11am America/Los_Angeles. Native and unit tests do not replace that requested audit. This module remains unimported by business UI. Legacy generic-writer migration, optimistic UI reconciliation, physical-device validation and production activation remain separate gates. No production migration or new deployment was performed for this increment.


## Fable source audit closure — 2026-09-15 UTC

Actual `claude-fable-5-1` returned **PASS** for runtime `ac19e7e8e7c2fdb7b42a1dbcf909f0b1e5335ac1` within the bounded scope. Earlier pending/conditional notes above are historical and superseded for this source audit only. See [full review and host closure](evidence/completion-outbox-fable-review.json).

Before activation: receipt shape changes require a protocol/version contract change plus matching client release; unknown receipt fields intentionally block rather than drop data. Unsupported protocol, invalid receipt/response and uncertain dependencies require upgrade or supervised recovery, never automatic deletion. UI must call replay before presenting predecessor-dismissal recovery. `attempts` counts claims (not guaranteed sends); safety also depends on FIFO. Tabs must use uniform lease settings. Add an acknowledged-history bound, crash-between-settle-transactions proof and stored-ACK unknown-field proof before business UI activation. V1 callers can additionally see FORWARD_DEPENDENCY/DEPENDENT_PRECONDITION when v2 rows coexist; views add protocolVersion/dismissedAt.
