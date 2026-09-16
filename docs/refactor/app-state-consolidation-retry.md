# First app-state consolidation: retry after a failed PUT

Audit follow-up base HEAD: `521fa573e844ac50621691d64977aa773fefb1b3`, verified
before edits. That base already contains the bounded retry fix originally
developed against `68816e1`. This follow-up adds safe observable PUT failure
diagnostics and response validation. Changes are limited to
`apps/web/lib/app-state-sync.js`, its existing test file, and this document.
Parent osstack owns commits and integration. No commit, push, or deployment was
performed; this does not claim overall R42 completion.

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

Repository search for `loadSyncedList` confirms exactly two runtime consumers:
`apps/web/components/ProjectPriorityMatrix.jsx:357` and
`apps/web/components/MilestoneView.jsx:126`. Both use `.then(({ list }) => ...)`;
neither destructures or branches on `source`. No consumer is changed.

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

Both initial consolidation and `saveSyncedList` call the same boolean
`cloudPut` helper. Each failed call attempts one `console.warn` with the static
prefix `[app-state-sync] PUT failed` and an object containing only a fixed
category and, when available, an integer HTTP status in the range 100–599:

| Category | Meaning |
| --- | --- |
| `auth_rejected` | HTTP 401 or 403 |
| `client_rejected` | Other HTTP 4xx, including 400, 413 and 422 |
| `server_error` | HTTP 5xx |
| `network_error` | The request throws or rejects (including request preparation failure) |
| `unavailable` | Missing token or fetch implementation |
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
observable in the console, but there is no full status UI or retry policy yet.
No dependency, network/telemetry endpoint, or automatic retry loop is added.
Token selection remains `opts.token ?? TOKEN`, including explicit empty-token
behavior and the existing environment fallback. Storage keys are unchanged.

## Concurrency and storage limits

Two loads can overlap within the same browser. A pending PUT does not set the
flag. The failed branch performs no writes, so a late failure cannot roll back
a flag or cache successfully written by another load. Deferred-response tests
cover a late failure overlapping another failure and another success, with one
PUT for each invocation.

This minimal change adds no mutex, cross-tab lock, conditional server write/CAS,
or global atomicity. Successful concurrent writers can still race; a GET captured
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

- Base helper suite before edits: all 21 existing tests passed and are retained.
- RED after adding diagnostics tests, before changing the helper: 65 failed,
  25 passed (90 total). Failures demonstrated absent warnings and malformed
  truthy responses incorrectly acknowledging consolidation or returning `true`.
- GREEN with the helper change: all 90 tests passed. Tests assert exact safe
  warning arguments for 401/403/400/413/422/5xx, network exceptions, missing and
  malformed responses, missing token/fetch, and non-callable fetch. Both
  consolidation and save paths are exercised. Sensitive sentinels and unread
  body spies guard against leakage. Warning spies/global stubs are restored.
- Success cases emit no failure warning. Throwing warning sinks cannot reject
  the load or alter its raw cache/flag; saves retain their existing cache write
  and boolean failure result. The existing retry, union, concurrency and
  best-effort storage tests still pass.

No independent model-audit PASS, production deployment, or browser end-to-end
validation is claimed.

## Separate issues

This only fixes failure during the first consolidation. Later unsynced edits
after a valid merge flag, generic offline queues, and conflict resolution remain
separate work. Per-account caches and ownership of existing unscoped local data
for an unknown or changed account remain unresolved; this patch does not
establish account isolation. Concurrent successful writes and CAS remain later
work as described above. Credentials, routes,
authorization, and public-token authentication remain unchanged and are separate
issues. Existing records already lost through the old behavior are not recovered.
