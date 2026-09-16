# First app-state consolidation: retry after a failed PUT

Baseline: `68816e1`. This change is limited to `apps/web/lib/app-state-sync.js`,
its existing test file, and this document. Parent osstack handles commits and
integration. No production action was taken.

## Reproduced loss and fix

Starting with one synthetic unsent item in localStorage and no valid
`:cloudmerged` flag, a GET returning `[]` followed by a PUT returning 503 used to
mark consolidation complete anyway. The next load trusted the empty cloud,
returned `[]`, and overwrote the local cache with `[]`. The loader ignored the
boolean returned by `cloudPut`.

The loader now checks that boolean before writing either the flag or the cache.
On HTTP failure (including 401), a thrown network error, or an absent response,
it returns `{ list: merged, source: 'local' }` without calling `setItem`. The
existing raw cache, including JSON formatting, and existing flag value remain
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

`ProjectPriorityMatrix.jsx` hydrates `items` from the returned list and sets
`hydratedRef.current = true` in the same promise callback. Its effect watching
`items` can consequently call `saveSyncedList` with the just-hydrated nonempty
list, despite the nearby comment about suppressing hydration writes. This is an
existing additional save from the component, not a retry loop in the loader.
Returning only local items after a failed consolidation would let that effect
overwrite cloud-existing items. Returning the full union preserves the items
observed by that GET in the subsequent save payload. A focused test models this
load-then-save sequence; it does not mount React or claim browser validation.

`MilestoneView.jsx` also hydrates from the returned list. It calls its save
function for user edits, additions, deletions, and status changes; it has no
equivalent automatic post-hydration write effect. Both callers ignore `source`.
Neither component is changed. Cache preservation here describes the failed
loader invocation: a later component save still writes its list to the cache
under the existing `saveSyncedList` contract, and does not set the merge flag.

## Concurrency and storage limits

Two loads can overlap within the same browser. A pending PUT does not set the
flag. The failed branch performs no writes, so a late failure cannot roll back
a flag or cache successfully written by another load. Deferred-response tests
cover a late failure overlapping another failure and another success, with one
PUT for each invocation.

This minimal change adds no mutex, cross-tab lock, conditional server write, or
global atomicity. Successful concurrent writers can still race; a GET captured
before another load completes can be stale when the flag is read. Edits made
while a load is in flight are not transactionally protected. Each returned view
reflects that invocation's inputs, not a promise of the newest concurrent state.

Local storage writes remain best-effort and independently swallow errors. Tests
cover flag-only, cache-only, and both writes failing after an acknowledged PUT.
`source: 'cloud'` then describes cloud success, not durable local writes or an
atomic flag/cache transaction. If the flag write fails, a later load may repeat
consolidation; if only the cache write fails, the valid flag can coexist with an
old cache. This patch does not strengthen those existing guarantees.

## Verification

Actual local Vitest runs used installed dependencies:

```sh
npm test --workspace human-calendar -- __tests__/app-state-sync.test.js
```

- RED before changing the helper: 8 failed, 13 passed (21 total). All 10 original
  tests were retained. New failures covered 503, 401, network throws, no response,
  the full union, recovery, and overlapping calls.
- A targeted RED run with `-t '503 preserves'` used soft assertions to reach the
  second refresh: the returned list and raw local cache both became `[]`, and
  only the first load attempted a PUT.
- GREEN after the helper fix: 21 passed. Repeated failures preserve absent,
  false, and non-boolean flags and the exact cache; recovery uses changed remote
  and local data, updates the flag/cache on success, and still prevents later
  resurrection without another PUT. Storage-write limitations are characterized.

Actual Fable validation is unavailable due to quota, as reported in the task.
No Fable PASS is claimed. No production or browser end-to-end validation was run.

## Separate issues

This only fixes failure during the first consolidation. Later unsynced edits
after a valid merge flag, generic offline queues, and conflict resolution remain
separate work. Cache ownership for an unknown or changed account is unresolved;
this patch does not establish account isolation. Credentials, routes,
authorization, and public-token authentication remain unchanged and are separate
issues. Existing records already lost through the old behavior are not recovered.
