# App-state durable client core (R42, inactive)

`lib/local/app-state-outbox.js` exports `createAppStateOutbox(options)`. This is a
bounded core for `project-priority-v2` and `milestones`, with no GUI wiring,
automatic replay, subscriptions, feature activation, route changes, or server
schema changes. Existing GUI and old modules remain unchanged. Server flags
`APP_STATE_CAS_PROTOCOL` and `APP_STATE_OPERATION_RECEIPTS` stay OFF; this task
does not change production configuration. An unavailable protocol remains a
retryable original intent, with no legacy downgrade.

The database is lazily opened as
`osborn_pa_app_state_outbox_v1:<principalId>`. Import and factory construction do
not open/enumerate databases, access localStorage, make requests, or start timers.
There is no old-cache adoption. The completion outbox and its schema are separate.
Browser storage is best-effort durability: successful commit survives normal
reload/reopen, but eviction, profile deletion, device loss, storage denial, and
browser failures remain possible. This is not an absolute durability guarantee.

## Options and identity lifecycle

```js
const outbox = createAppStateOutbox({
  principalId: verifiedUser.id, // canonical lowercase UUID
  getActivePrincipal: () => activeVerifiedPrincipal,
  getAuthenticatedUser: async () => {
    const { data, error } = await supabase.auth.getUser(); // actual fresh verification
    return error ? null : data.user;
  },
  // fetcher: optional fetch-compatible function, defaults to globalThis.fetch
  leaseMs: 30_000,
  requestTimeoutMs: 15_000,
});
```

`getActivePrincipal` synchronously returns the currently approved canonical
principal or null; it is a capability fence, not a replacement for server auth.
`getAuthenticatedUser` MUST call the actual auth client's `auth.getUser()` and
return its verified user or null. A session snapshot, decoded token, local cache,
or a synthetic `{id}` is not production authentication. The browser and unit
tests deliberately use synthetic users. Credentials are neither an option nor
persisted by this core. Requests use same-origin cookies, never a configured bearer.

Durations must be positive safe integers no greater than 86,400,000 ms, with
`requestTimeoutMs < leaseMs`. The default request deadline is
`min(15_000, floor(leaseMs / 2))`; invalid combinations throw `INVALID_OPTIONS`.
Unknown option fields and noncanonical UUIDs are rejected.

The caller MUST synchronously invoke `close()` when an account changes, signs out,
or loses its lifecycle capability, before granting the next capability. This
includes A → B → A: sampling a synchronous getter cannot detect an unobserved
round trip. `close()` permanently revokes the old instance immediately, aborts its
local requests, and returns a promise for bounded lease cleanup and database close.
It never aborts the shared auth client. Ignored cancellation and late fetch/JSON
results cannot settle state or deliver private data. Failed cleanup leaves a finite
lease recoverable on expiry. Construct a new instance for the new verified identity.

## Exact public return shapes

All methods except `close()` are asynchronous; valid enqueue inputs are detached
synchronously before the first await. Returned data is detached JSON-safe data.
There are no Date objects, credentials, arbitrary server diagnostics, or internal
lease tokens in views. Invalid method input rejects with `Error` whose `message`
and `code` are `INVALID_INPUT`.

An **operation view** is:

```js
{
  principalId, key, operationId, expectedRevision, observedGeneration,
  value,                  // original JSON array of records
  body,                   // immutable JSON string: {"value": ...}
  protocol: 'cas-v2',
  sequence,               // database-wide increasing admission sequence
  status,                 // pending | in_flight | conflict | blocked | acknowledged | resolved
  attempts,               // number of lease claims, including expired takeovers
  reason,                 // null or fixed safe code
  responseStatus,         // null or original HTTP status, even if body was malformed
  receipt,                // null or validated HISTORICAL PUT receipt
  // resolution: {resolutionId, priorStatus} when explicitly resolved
}
```

A **cloud DTO** is exactly `{key, value, state_revision, updated_at}`. A verified
absent row has all three of `value`, `state_revision`, and `updated_at` equal to
null. A present row has an array of records, a lowercase UUID revision, and a
parseable timestamp string (matching the route's validation). A **receipt** is
that present-row DTO plus `{operation_id, replayed}` with a boolean `replayed`.

- `snapshot(key)` → `{generation, cloud, cloudFresh: false, operations}`.
  `operations` contains ALL admitted intents in sequence order, including local
  conflicts, blocked input, acknowledged receipts, and resolution-marked history.
  `cloud` is null until a successful verified GET has committed; thereafter it is
  the last such DTO.
  A snapshot always labels that persisted DTO as cached, never fresh verification.
- `enqueue({key, operationId, expectedRevision, observedGeneration, value})` →
  operation view after transaction commit. `pending` means durable local admission,
  not a remote save. `conflict` with `LOCAL_GENERATION_CONFLICT` means durable
  preservation of a stale candidate, which will never be sent automatically.
- `read(operationId)` → operation view or null. IDs must be canonical lowercase UUIDs.
- `refresh(key)` → `{generation, cloud, cloudFresh, error}`. A new accepted verified
  read returns `cloudFresh: true, error: null`. If another refresh has started or
  the key's generation changed while awaiting auth/HTTP, it returns the cached
  DTO with `cloudFresh: false, error: 'STALE_REFRESH'`. Other failures reject with
  a fixed safe code and leave prior cloud/intents intact. A fresh result is evidence
  of that GET, not a promise that another writer cannot immediately change cloud.
- `replayNext(key)` → the following shape on every nonthrowing path:

```js
{
  state,        // idle | busy | paused | closed | retryable | superseded |
                // conflict | blocked | acknowledged
  reason,       // null or fixed safe code
  operation,    // operation view or null
  response,     // null or {status: number|null, data: receipt|null}
  cloud,        // cloud DTO or null, separate from response.data
  cloudFresh,   // boolean
  cloudError,   // null or fixed safe code
}
```

`idle`, `busy`, `superseded`, `paused`, and `closed` have null operation/response/
cloud. Paused/closed never disclose private result data. A previously conflict or
blocked head returns its operation and reason without a network write. A settled
write returns its operation and response; rejected response bodies are not exposed
or persisted. `superseded` means another lease holder won; read current state using
a still-valid capability. For acknowledged writes, `response.data` is the historical
receipt and `cloud` is the separate post-ack refresh result. If that GET fails,
`state` remains `acknowledged`, `cloud` is null, `cloudFresh` is false, and
`cloudError` is explicit. The stored receipt is never resent. If post-ack auth
fails, the result is instead privacy-safe `paused`; the durable operation remains
acknowledged. Reading it later requires a valid capability.

Before settling any PUT result, the core performs another bounded live getUser
lookup after HTTP/body completion and before entering the status transaction.
Failure or mismatch at this third lookup returns privacy-safe `paused` (or
`closed` after revocation), releases the owned lease, and preserves the original
pending intent with no terminal receipt/conflict/blocked status. The remote write
may already have committed; this does not imply rollback. A newly verified
capability can retry the same operation ID/body/precondition and recover its
historical receipt. In contrast, failure at the fourth lookup, for the subsequent
refresh after an acknowledged commit, leaves that acknowledgment durable.

`close()` → `Promise<void>` after immediate synchronous revocation. Repeated calls
return the same closing promise. Reads/writes/refresh reject `CLOSED`; replay
returns its privacy-safe `closed` result. No method restarts the instance.

## Admission, generations, and strict offline preconditions

```js
const snapshot = await outbox.snapshot('milestones');
const operationId = crypto.randomUUID(); // caller retains this stable ID + original input
const input = {
  key: 'milestones', operationId,
  expectedRevision: snapshot.cloud?.state_revision ?? null,
  observedGeneration: snapshot.generation,
  value: [{ id: 'm1', title: 'Draft milestone' }],
};
const admitted = await outbox.enqueue(input);
// Show durable local pending OR durable local conflict, not a cloud-saved label.
const result = await outbox.replayNext(input.key);
// Use result.state, response receipt, and cloudFresh independently.
```

`expectedRevision: null` means **create only**, not “overwrite whatever exists.”
Otherwise it is the explicit original server revision. A missing local cloud DTO
is not proof that the server row is absent; refresh when online before choosing a
revision. A cached revision can legitimately conflict later.

Values must be arrays of plain records with JSON-safe members. Undefined,
nonfinite numbers, negative zero, functions, symbols, bigint, cycles, array holes,
custom prototypes, accessors, nonenumerable properties, and serialization hooks
are rejected rather than silently dropped/coerced. Record keys are canonicalized
in sorted order for stable equality with JSONB. Shared acyclic subobjects are copied.
Only the documented enqueue fields are accepted.

Each key has a transactional monotonic generation. Intent admission, local conflict
creation, status/attempt/receipt changes, and changed cloud DTOs advance it.
Lease owner/fence/deadline bookkeeping and refresh request epochs alone do not.
Two tabs with the same generation cannot both admit pending input: the second
transaction preserves its candidate as an explicit conflict and advances generation.
Same ID + exact original input (including observed generation) is idempotent even
after generation advances. Changed input with that ID rejects `OPERATION_CHANGED`
without mutation. Retry the same input and ID; never mint a new ID to evade conflict.

A storage open/write/commit failure rejects with `STORAGE_FAILED`.
Enqueue additionally supplies `error.input`, a detached recoverable snapshot of its
validated original input. Do not log this private content. It is safe to retry that
same input/ID after storage recovers: a commit followed by lost delivery may already
exist. No result calls an uncommitted add “saved.” Revocation suppresses this private
recovery payload and takes precedence over storage error delivery.

Multiple pending intents may retain their original explicit revisions. No coalescing,
rebasing, revision substitution, or implicit predecessor chaining occurs. Thus repeated
offline edits based on one cloud revision will generally conflict after the first
successful change. Per-key FIFO selects the earliest nonacknowledged intent without
a resolution marker. A conflict/blocked head stops that key; the other key can progress.
The additive `prepareResolution`, `resolveConflict`, and `readResolution` APIs are
defined in [Explicit app-state resolution](app-state-resolution.md). They retain raw
statuses and add markers; only public views project marked rows as `resolved`. The
v1 schema is unchanged. Unchanged PR15 replay stays stopped at the earliest retained
conflict, even after replacement ACK; users must refresh to an upgraded GUI. There
is no history TTL, pruning or fabricated acknowledgment. GUI wiring is out of scope.
This core does not claim seamless repeated offline editing or complete GUI/offline
acceptance.

## Transport and failure distinctions

GET/PUT use `/api/app-state?key=...`, `credentials: 'same-origin'`,
`redirect: 'error'`, `cache: 'no-store'`, `X-PA-Expected-Principal`, and
`X-PA-State-Protocol: cas-v2`. PUT uses immutable `{value}` plus
`X-PA-Operation-ID` and either `If-None-Match: *` or a strong `If-Match`.
Fresh bounded getUser checks occur before GET, before claim, immediately before
PUT, and after its HTTP/body result before settlement. No network/auth executes
inside an IDB transaction. Deadlines cover body
parsing, and a write deadline is strictly shorter than the remaining finite lease.
An unexpired lease yields `busy`; only expiry allows takeover. Only the matching
owner/fence may settle or release a claimed operation.

Success requires status 200, matching principal/protocol, strong ETag matching
revision, matching key/value, and (for PUT) operation ID/header, boolean replay flag,
new revision, and timestamp. GET permits a fully absent row with no ETag. A receipt
never updates cloud; only a verified current GET can do that.

- Live auth failure, 401, or `principal_changed`: original pending intent, safe paused
  result. Auth checks are bounded and late results cannot trigger a request.
- Network/deadline errors, 408, 429, or 5xx: original pending intent, retryable result.
- A success body that disconnects with `TypeError`/`AbortError` is retryable under
  the original ID, body, and condition. Malformed JSON (`SyntaxError`) or an invalid
  well-formed receipt is blocked. Failed/hung error-body parsing preserves the
  known non-200 HTTP status classification and never retains raw diagnostics.
- Valid 412 `state_conflict`: preserved conflict; valid 409 `operation_changed`:
  preserved blocked intent. The route's error responses need not have success headers.
- Malformed/unsupported success: blocked `INVALID_RECEIPT`. Other nonretryable HTTP
  errors are blocked with safe `HTTP_<status>` reasons. No arbitrary error text is kept.

Safe errors include `INVALID_OPTIONS`, `INVALID_INPUT`, `OPERATION_CHANGED`,
`STORAGE_FAILED`, `GENERATION_EXHAUSTED`, `AUTH_REQUIRED`, `AUTH_UNAVAILABLE`,
`PRINCIPAL_MISMATCH`, `CLOSED`, `TIMEOUT`, `NETWORK_ERROR`, `INVALID_RECEIPT`, and
`HTTP_<status>`. State reasons additionally include `LOCAL_GENERATION_CONFLICT`,
`STATE_CONFLICT`, `LEASE_EXPIRED`, and `STALE_REFRESH` where documented above.

## Evidence and future integration gates

Run:

```sh
npm test --workspace human-calendar
node apps/web/scripts/test-app-state-outbox-browser.mjs
node apps/web/scripts/test-app-state-resolution-browser.mjs
git diff --check
```

Unit tests use real Dexie transactions with fake-indexeddb and synthetic auth/HTTP.
The browser script bundles the actual core with installed esbuild and uses installed
Playwright Chromium, native IndexedDB, and an ephemeral localhost HTTP fixture.
It fails if Chromium is missing. At 1440 and 390 viewport widths it exercises reload,
close/reopen of the same persistent profile, two-page admission races, explicitly
injected native transaction abort/open failure/blocked upgrade, 503 + old GET,
synthetic committed-response-loss + later write + same-ID historical replay, and
unchanged synthetic old localStorage/global IDB sentinels. Browser state, HTTP server,
and profiles are cleaned up. No remote libraries or production services are used.
These are core fixtures at two viewport sizes, not business GUI QA. No screenshots
are required. HTTP/auth fixtures do not prove actual Next/Auth/Postgres integration.
The response-loss fault drops every response for that operation, including stored
receipt responses, until the test explicitly removes it after the retryable result.
Chromium may transparently retry connection resets; all observed attempts must
retain the exact ID/body/precondition, with only one fixture revision committed
for that operation. This script is separate from the parent's native full local
chain verification and does not claim that verification as its own evidence.
The knowledge-reader CI Node 22/24 job reuses its existing Chromium install and
retains its existing checks.

Future GUI integration must provide actual auth.getUser wiring, synchronous account
and BFcache/page lifecycle revocation, deliberate pending/conflict/blocked/receipt/
cloud-freshness presentation, and an explicit conflict resolution policy. Real auth,
server flags, and database integration still need their own acceptance evidence.
This R42 core does not activate any of those paths.
