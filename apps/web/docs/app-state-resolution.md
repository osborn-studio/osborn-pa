# Explicit app-state conflict resolution (inactive core)

This adds three methods to `createAppStateOutbox` for `project-priority-v2` and
`milestones`. It is a bounded capability for future matrix/milestone GUI work;
there is no GUI wiring, activation, scheduling, automatic replay, route or SQL
change. The [existing identity, transport and integration gates](app-state-outbox.md)
still apply. Both server flags remain OFF by default.

## API

```js
const preview = await outbox.prepareResolution(key);
// Detached {previewId, key, generation, cloud, operations}.
// Show ALL operations and the fresh cloud DTO to the user before deciding.

const input = {
  key, previewId: preview.previewId,
  resolutionId: crypto.randomUUID(), // retain this ID and exact input for recovery
  choice: 'cloud',
};
// Alternatively, after an explicit user choice:
// {key, previewId, resolutionId, choice: 'local',
//  replacementOperationId: crypto.randomUUID(), value: [{...}]}
const decision = await outbox.resolveConflict(input);
const recovered = await outbox.readResolution(key, input.resolutionId);
```

`prepareResolution(key)` performs an actual bounded cas-v2 GET, with live
`getAuthenticatedUser` verification before GET and again after the response.
The production adapter must call real `auth.getUser()`; cached sessions do not
qualify. Response validation is identical to `refresh`: matching principal,
protocol, key, revision/ETag, value and timestamp, or a fully absent DTO. Cached
cloud is never sufficient. GET/auth/validation/storage failure rejects; a raced
refresh rejects `RESOLUTION_STALE` instead of returning a usable cached preview.

The preview is persisted in that key's existing metadata row as
`resolutionPreview`, including private principal, refresh epoch and exact ordered
raw candidate binding. It survives reload. Only its detached public fields above
are returned. The full unresolved set is displayed, not just its head. Preview
storage alone does not advance business generation; accepting a changed cloud DTO
uses the existing generation increment. Starting any refresh or prepare advances
its refresh epoch, invalidating an earlier preview even when the request fails or
cloud is unchanged. A later prepare replaces the token. Enqueue, claim/settlement,
or any other generation change also invalidates it. Other-key changes do not.

`resolveConflict(input)` snapshots all input synchronously, before any await.
Only the fields shown above are accepted. IDs must be canonical lowercase UUIDs.
`choice: 'cloud'` accepts neither `value` nor `replacementOperationId`, even with
undefined/null values. `choice: 'local'` requires a fresh account-wide operation
ID and a lossless JSON array of plain records, using the same strict snapshot
validation as enqueue (including rejection of accessors, serialization hooks,
undefined, holes, cycles and lossy numeric values). Record keys are canonicalized.
Caller-supplied cloud, revision, generation, principal or candidate lists are
rejected. Editing the returned preview cannot alter its persisted binding.

Commit performs bounded real getUser verification before the transaction, then
uses **one IndexedDB read/write transaction** to:

1. Look up an existing decision first, before freshness checks.
2. Check the persisted token, principal/key, refresh epoch, generation, exact cloud
   DTO and exact ordered complete unresolved rows, then recheck eligibility.
3. Check account-wide replacement ID uniqueness, if choosing local.
4. Add `{resolutionId, priorStatus}` to every source row as its `resolution` marker.
5. Optionally create one new pending operation, persist the decision, clear the
   preview, and increment generation exactly once for the entire decision.

All original source fields stay intact: raw status, sequence, ID, original input
bytes, body, value, precondition, protocol, receipt, reason, response status,
attempts and lease fields. An abort rolls back rows, replacement, decision and
generation together. No source entry is deleted or acknowledged by a decision.

The local replacement derives principal and key from the bound capability/input,
`expectedRevision` from the displayed cloud revision (`null` means create-only),
and `observedGeneration` from the resulting generation. It has a new ID, body and
value; it is never a rebase of any original request. Resolve does not GET newer
cloud or send any PUT. Explicit `replayNext` later uses exactly that condition. An
intervening remote write naturally yields a retained 412 conflict, with no retry
under a newer revision. Choosing cloud creates no operation and fabricates no
receipt. User acceptance of cloud is not a server acknowledgment.

## Eligibility and uncertainty

The earliest unresolved row must be an explicit eligible conflict. Every
unresolved row of the key must be one of:

| Persisted state | Eligible evidence |
| --- | --- |
| `conflict` / `LOCAL_GENERATION_CONFLICT` | `attempts === 0` |
| `conflict` / `STATE_CONFLICT` | Validated prior cas-v2 412 response, positive attempts |
| Later dependent `pending` | `attempts === 0`, behind the explicit conflict |

A pending head with zero attempts is not a conflict and cannot be resolved here.
Any in-flight, unknown, blocked (including malformed success or operation_changed),
or attempted pending row makes the entire set `RESOLUTION_UNCERTAIN`. A 503 or
lost response can conceal an applied request. A fresh GET cannot prove an old
request never applied. Use normal replay under its original ID/body/precondition
to reconcile ambiguous outcomes; this API adds no force dismissal. A blocked or
ambiguous dependent behind a conflict can therefore keep the whole key stopped.

## Decisions, recovery and private delivery

The immutable decision shape is:

```js
{
  principalId, key, resolutionId, previewId,
  input,                  // detached canonical original resolution input
  operations,             // ordered source operation views with their prior statuses
  cloud,                  // exact displayed fresh cloud DTO
  choice,                 // cloud | local
  replacementOperationId, // UUID or null
  resultingGeneration,
}
```

Decisions are retained in `metadata.resolutions` per key. The resolution ID
namespace is **principal + key**. Same ID plus the exact canonical original input
returns the original persisted decision, including after reopening, a lost response,
replacement acknowledgment, or subsequent decisions. Changed valid input with that
ID returns `RESOLUTION_CHANGED` without writes. Invalid input is rejected before
lookup. A replacement ID collision anywhere in the account returns
`OPERATION_CHANGED` without writes. No previous ID is freed for reuse.

`readResolution(key, resolutionId)` returns a detached immutable history snapshot,
or null; it uses the existing bound private-read capability, like `read` and
`snapshot`, without HTTP/auth side effects. Mutating any return value cannot edit
stored history. `snapshot`, `read` and enqueue's idempotent return project a
marker-bearing operation as `status: 'resolved'` and include its marker. New
replay and preview selection skip marked rows. `resolved` is only a public view;
it is never a stored status. Other status and receipt semantics are unchanged.

A stale token/generation/cloud/candidate set rejects `RESOLUTION_STALE` and loses
no candidate. Keep the recoverable user input, prepare again and show the revised
set/cloud for a new explicit decision; never silently retarget the old choice.
Concurrent different decisions from one preview serialize: exactly one commits;
the loser is stale and retains its input. Concurrent identical decisions recover
the same history entry.

Storage failures expose only fixed `STORAGE_FAILED`, with detached `error.input`
for valid resolution input. Resolution domain failures (`RESOLUTION_STALE`,
`RESOLUTION_CHANGED`, `RESOLUTION_UNCERTAIN`, `OPERATION_CHANGED`,
`GENERATION_EXHAUSTED`) preserve their codes; commit errors also retain input.
Auth, network and validation errors preserve the existing safe codes. No raw
storage errors or private data are logged. Capability fences surround every await
and transaction commit. Close/revocation suppresses private delivery, including
recovery input; a commit that completed just before revocation can be recovered
later by a newly valid capability. The caller must synchronously close on all
account/lifecycle transitions, including A → B → A, as in the original core.

## Unchanged v1 storage and PR15 compatibility

The database name remains `osborn_pa_app_state_outbox_v1:<principalId>`, Dexie
version **1**, with exactly the same stores and indexes:

```js
{ operations: '++sequence, &operationId, key', metadata: '&key' }
```

No migration, version bump, new global database or old-cache adoption occurs.
Installed Dexie 4.4.4 retries VersionError opens without a version; a schema bump
would not fence unchanged PR15. Compatibility instead depends on preserving the
first explicit conflict's raw `conflict` status forever. Unchanged PR15 selects
that conflict and stops, so it cannot PUT any original, dependent or replacement,
even after the upgraded core acknowledges a replacement or makes later decisions.
Its enqueue and refresh preserve extra metadata and markers, though they can
stale an upgraded preview. It still opens and reads; replay remains conflict-stopped.
Users need to refresh to an upgraded GUI when such integration is implemented.
This core does not claim completed GUI acceptance.

History and decisions have **no TTL or pruning**. Quota pressure may eventually
return STORAGE_FAILED. Browser eviction, profile deletion, device loss and storage
failure remain possible; retaining history is not indefinite browser durability.
Future capacity policy and GUI presentation are separate work.

## Verification boundary

```sh
npm test --workspace human-calendar
node apps/web/scripts/test-app-state-outbox-browser.mjs
node apps/web/scripts/test-app-state-resolution-browser.mjs
git diff --check
```

Unit tests use real Dexie transactions with fake-indexeddb and synthetic adapters.
The new browser harness uses native Chromium IndexedDB, actual bundled new core,
and **unchanged** source from `git show 3226dbf7f6f1ea7d7d5bb6993474ce5243ce9cf2:apps/web/lib/local/app-state-outbox.js`,
bundled via esbuild stdin with the source directory as resolveDir. Baseline source
and Chromium must be available; missing prerequisites fail, never skip. CI fetches
history for this check in the existing knowledge-reader Node 22/24 matrix.

At 1440/390 it checks both keys/choices, old open/reopen and zero-PUT barrier before
and after replacement ACK, old enqueue/refresh preservation, exact raw history,
new replay progress, different-decision two-page races, profile recovery, fresh GET
failure/stale preview, retained replacement 412 and native transaction aborts.
Continuous response-loss injection drops even repeated receipt responses until
the test removes the fault, accounting for transparent Chromium retries. Synthetic
old-cache sentinels remain intact. Cleanup owns only its server, context and temp
profile. There is no fake-indexeddb in the browser fixture.

These are explicitly synthetic local HTTP/auth core fixtures, not actual
Next/Auth/Postgres stack validation, business GUI acceptance, cloud CI or deployment
proof. Sandbox listener EPERM prevents browser execution and must be reported as
blocked; the parent's outer verifier owns actual stack validation and independent
review. Payment-limited upstream jobs are not evidence of passing cloud CI.
