# Bounded R42 prerequisite: completion-command outbox

This increment adds only `apps/web/lib/local/completion-outbox.js`, its dedicated
behavioral tests, and this document. It is not the full R42 package. No current page
imports it. Legacy `outbox.js`, `db.js`, caches, flags, server routes, and deployment
remain unchanged; no legacy row is migrated or deleted.

Design inputs read before implementation: repository `AGENTS.md`, the exact
`app/api/lib/services/life-completion-command.js`, `life-completion-rollout.js`,
`app/api/life/completion/route.js`, existing `lib/local/outbox.js` and `db.js`, and
`completion-api.md`, `completion-contract.md`, and `routes-and-rollout.md` here.
The requested test-driven-development and api-and-interface-design skills informed
the tests and boundary. Browser-safe validation mirrors the reviewed service;
the browser module imports only Dexie, never the service-role server module.

## Construction and identity

```js
const outbox = createCompletionOutbox({
  principalId: approvedServerUser.id,
  getAuthenticatedUser: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    return data.user;
  },
});
```

This is a future integration example, not page wiring. The caller MUST obtain the
principal from an approved, authenticated server decision. Syntax validation cannot
prove that approval. UUID versions 1–8 and RFC variants are accepted, lowercased,
and permanently captured by the factory; there is no owner fallback or rebinding.
The explicit asynchronous adapter MUST call the actual `auth.getUser()` each time,
returning the verified user (`{id, ...}`) or null, and throwing on verification
failure. Never substitute `getSession()`, cached/local metadata, decoded cookies,
or an unverified ID. The adapter's user object is not persisted or forwarded.

Auth is checked before and after storage operations, after claiming immediately
before each completion request, after the response body, and after persistence and
cleanup before replay delivers data. Null/invalid identity, adapter rejection,
principal mismatch, or `navigator.onLine === false` denies reads/writes and pauses
replay without command/receipt data. No cached-auth offline fallback is provided:
new enqueue/read operations can fail offline, while already durable commands remain
available for recovery after fresh verification. Online status alone proves no auth.

On sign-out/account switch/unmount, future callers must call `close()`, clear their
already-rendered private state, and create a new factory only after new server
approval. These checks are point-in-time checks; they cannot atomically lock browser
cookie changes against a request or revoke objects already returned to a caller.
The server route and RPC still enforce authentication and row ownership. Separate
namespaces prevent accidental cross-account reads/replay through this API, not
same-origin malicious JavaScript access or physical access to unencrypted storage.

## Small public API

All methods except the factory return promises. The returned API object is frozen.
Records are detached snapshots: `{seq, command, status, attempts, lastError, receipt}`.
`receipt` is null until acknowledged. `principalId` is readable and immutable.

| Method | Result / behavior |
| --- | --- |
| `enqueue(command)` | Resolves with the durably stored record; never dispatches |
| `read(eventUuid)` | Record or null, with fresh principal checks |
| `list({afterSeq = 0, limit = 50} = {})` | Ascending sequence page, limit 1–100; includes acknowledged history |
| `status()` | Counts `pending`, `in_flight`, `blocked`, `acknowledged`, and earliest unacknowledged `head` record or null |
| `replayNext()` | Attempts at most one durable head command; see states below |
| `retryBlocked(eventUuid)` | Explicitly returns only the blocked head to pending, retaining its exact command and attempt count |
| `close()` | Immediately prevents further delivery, aborts this instance's request, releases its own claims with fencing, then closes its connection; idempotent |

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
reenqueue idempotent across instances, including acknowledged commands. Reusing an
ID with a different body throws `IDEMPOTENCY_CONFLICT` without modifying the record.
Completion and reopening are different intents and require different IDs; there is
no shallow merge. Omitting the ID generates it once for that enqueue, not per retry.
Callers requiring safe retries of the enqueue operation itself should supply an ID
and retain the original input. Storage errors propagate, never become queued success.
An operation denied after its commit may still have persisted: read/reenqueue by the
same ID after identity is verified again, rather than inventing another command.

Other API errors have `.code`: `INVALID_OPTIONS`, `INVALID_ID`, `INVALID_PAGE`,
`NOT_BLOCKED_HEAD`, `CLOSED`, `AUTH_REQUIRED`, `AUTH_UNAVAILABLE`,
`PRINCIPAL_MISMATCH`, `OFFLINE`. Raw Dexie/storage failures propagate as errors.
Auth exception details and server error bodies are neither returned nor persisted.

## Replay, leases, and blocked commands

Database name is `osborn_pa_completion_outbox_v1:<lowercase principal UUID>`.
Version 1 contains only `commands: '++seq, &eventUuid, status'`. No database is
constructed/opened on import or factory creation. There is no module singleton,
background poller, subscription, or cache materialization. Database access is lazy;
SSR import/construction/close works without IndexedDB. A verified operation needing
unavailable IndexedDB rejects rather than pretending to save.

A read/write transaction chooses the earliest non-acknowledged sequence and claims
it with an instance UUID, incremented durable fencing token, and lease deadline.
Active claims return `busy`; a blocked head prevents every later command from
running, even for other sources. Concurrent calls on one instance also return
`busy`. Expired leases can be reclaimed by another tab using the SAME stored body
and event UUID. Receipt/error updates verify both owner and fencing token and require
an unexpired lease. An old request cannot overwrite a successor's acknowledgment,
block its queue, or deliver its stale receipt. Closing one instance cannot release
a different instance's claim. A crashed instance needs no cleanup: lease expiry
permits recovery on a later explicit replay call.

Requests are at-least-once after expiry or ambiguous failure. Exactly-once effects
depend on the reviewed server RPC's principal/event UUID idempotency ledger. Local
wall-clock leases can expire early on clock jumps or late on suspension/clock
rollback; fencing still prevents stale queue mutation. No lease renewal timer is
needed. Defaults are `leaseMs: 30000`, `requestTimeoutMs: 15000`, configurable as
positive integer milliseconds up to 2147483647. Tests shorten/advance these without
sleeping through long leases. The only timer is an explicit request timeout, covering
fetch and JSON reading; success, error, and close clean it up. Custom fetchers should
honor AbortSignal, but even an ignoring fetcher cannot cause late acknowledgment.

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
| `paused` | Only `reason` (auth/offline); no principal data; restore verified matching identity before retry |
| `busy` | Another replay/lease is active; no request made |
| `superseded` | Lease lost/expired; no receipt exposed; another explicit replay can recover |
| `idle` | No unacknowledged commands |
| `closed` | Instance closed; no receipt exposed |

400/401/403/404 (including disabled rollout), 409, 413, 422 and other non-retryable
HTTP failures block with `HTTP_<status>`. Invalid/mismatched 2xx JSON blocks with
`INVALID_RECEIPT`. Successful receipts require version 1, matching event/source/ID/
done/link mode, goals/events arrays, valid completion-only rows with matching event
UUID and done value, and source membership. Unexpected metadata is rejected. Receipt
and optimistic-lock timestamps preserve microseconds; no legacy entity caches are
updated. Receipt shape cannot prove ownership; the authenticated server/RPC does.

A future caller should show the blocked head and its reason, stop draining, and let
the user explicitly retry the same command after fixing authentication, rollout,
or a server-side issue. `retryBlocked()` only removes the block; `replayNext()` is a
separate deliberate action. It cannot edit the precondition, regenerate the UUID,
skip the head, or erase history. Persistent VERSION_CONFLICT/IDEMPOTENCY_CONFLICT
needs a later reviewed reconciliation flow with refreshed canonical state and
explicit decisions for this intent and its dependent tail. This bounded module does
not resolve that conflict by discard/rebase. Until that flow exists, the command and
its tail stay blocked. Repeated blind retry is not reconciliation. No discard,
replacement, retention/GC, or automatic conflict UI is included in this prerequisite.

## Executed evidence (2026-09-14 UTC)

From `apps/web`:

```sh
../../node_modules/.bin/vitest run __tests__/completion-outbox.test.js
../../node_modules/.bin/vitest run
```

TDD evidence from actual runs:

- Initial suite against the absent module failed to import (no behavioral assertion
  executed). An earlier shell invocation used the wrong relative destination and
  found no tests; neither is counted as behavioral red evidence.
- After adding only a throwing factory stub: **52 failed, 1 passed of 53**. Persistence,
  auth boundaries, replay, receipt validation, fencing, and close behavior failed
  before implementation. The sole pass checked rejection of invalid configuration.
- Initial implementation: **52 passed, 1 failed**. The storage-open fault timed out;
  explicitly awaiting Dexie open made the focused run **53/53 pass**.
- Expanded suite: **60 passed, 1 failed of 61**. The explicit-offline regression
  dispatched and acknowledged when it should pause. Adding offline checks made
  **61/61 pass**.
- Final full web suite: **157 files, 2341 tests passed**, comprising all **2280
  existing tests (2278+2)** unchanged and **61 new tests**. Node v26.5.0, Vitest v4.1.10.

Tests use actual Dexie and fake-indexeddb, not a fake queue/storage implementation.
They exercise persistence across close/reopen, concurrent duplicate enqueue, principal
namespace collisions, pre/post-await identity checks, strict commands, microseconds,
ambiguous network failures, hung-fetch timeout, durable blocking and explicit retry,
malformed receipts, independent leases and expiry with stale success/error fencing,
open/write/receipt-persistence failures, close during fetch/auth, peer-close ownership,
pagination, and request-timer cleanup. SSR runs in a fresh Node process without the
IndexedDB shim. Fetch/auth are synthetic adapters; no production credentials are used.

An esbuild browser bundle completed in memory. A separate Playwright two-page runtime
probe was attempted with isolated context and intercepted page routes, but Chromium
failed at launch with `bootstrap_check_in ... Permission denied (1100)` under the
managed sandbox. **No browser assertion ran; real browser/multi-tab runtime is
unverified, not passed.** Fake IndexedDB concurrency is not evidence of real browser
lifecycle behavior. No real HTTP/auth server, RPC/PostgreSQL, production network,
staging, deployment, or flag activation was exercised. These integration gates,
new UI wiring, callback fanout, user-facing conflict reconciliation, receipt cache
application, generic migration, and production activation remain later tickets.
