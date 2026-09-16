# First app-state consolidation: retry after a failed PUT

Integrated into private-auth candidate `01d29ed` from reviewed PR8 follow-up
`03f0d35526c68e0676a240795458d748dc807bc8`, read via `git show` in the shared
repository. The upstream retry fix began at `68816e1` and its diagnostics
follow-up used base `521fa573e844ac50621691d64977aa773fefb1b3`.
The parent/user reports an independent Opus PASS for that upstream commit;
that review is not an independent review of this integrated source.

This integration changes only the sync helper, its existing tests, the default
Vitest include, and the two app-state refactor notes. The current isolated
osstack worktree retains the cookie transport and existing status UI. No status
hook, component, route, resolver, dependency, or identity scope is changed.
Parent osstack owns commits and integration. No merge, cherry-pick, commit,
push, deployment, or nested agent was used. This does not claim overall R42
completion. Unknown-owner legacy-cache beta remains **UNSAFE**.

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

The two runtime consumers are `ProjectPriorityMatrix.jsx` and
`MilestoneView.jsx`. In candidate `01d29ed`, both observe the load `source`
and save boolean through the existing status hook; neither consumer nor that
hook is changed by this integration. Status reports cloud operation completion
or failure, not cache durability, account ownership, or automatic retry.

`ProjectPriorityMatrix.jsx` hydrates `items` from the returned list and sets
`hydratedRef.current = true` in the same promise callback. Its effect watching
`items` can consequently call `saveSyncedList` with the just-hydrated nonempty
list. This is an existing additional save from the component, not a retry loop
in the loader. Returning only local items after a failed consolidation would
let that effect overwrite cloud-existing items. Returning the full union
preserves the items observed by that GET in the subsequent save payload.
A focused helper test models this load-then-save sequence; the separately
retained 16 React status tests render the actual components with mocked
transport and storage. Neither is live-browser authentication evidence.

`MilestoneView.jsx` also hydrates from the returned list. It calls its save
function for user edits, additions, deletions, and status changes; it has no
equivalent automatic post-hydration write effect. Cache preservation describes
only the failed loader invocation: a later component save still writes its list
to the cache under the existing `saveSyncedList` contract, even if its PUT fails,
and does not set the merge flag.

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
before another load completes can be stale when the flag is read. Edits made
while a load is in flight are not transactionally protected. Each returned view
reflects that invocation's inputs, not a promise of the newest concurrent state.

Local storage writes remain best-effort and independently swallow errors. Tests
cover flag-only, cache-only, and both writes failing after an acknowledged PUT.
`source: 'cloud'` then describes cloud success, not durable local writes or an
atomic flag/cache transaction. If the flag write fails, a later load may repeat
consolidation; if only the cache write fails, the valid flag can coexist with an
old cache. This patch does not strengthen those existing guarantees.

## Verification and evidence sources

Historical initial retry evidence, retained from the candidate retry note:
RED was 8 failed / 13 passed (21 total), then GREEN was 21 passed.

Historical upstream evidence, recorded in the document at `03f0d355` (not
rerun here against that commit): baseline 21 tests passed; diagnostics RED was
65 failed / 25 passed (90 total); GREEN was 90 passed. Its token-required
case cannot be kept verbatim under the final cookie contract.

Current integration runs used the installed dependencies and actual Node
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
production validation was performed in this task.

## Separate issues

This only fixes failure during the first consolidation. Later unsynced edits
after a valid merge flag, generic offline queues, and conflict resolution remain
separate work. Per-account caches and ownership of existing unscoped local data
for an unknown or changed account remain unresolved; this patch does not
establish account isolation. Concurrent successful writes and CAS remain later
work as described above. The candidate's private route authorization and
cookie transport remain intact; the public-token fallback from the upstream
helper was deliberately not imported. Existing records already lost through
the old behavior are not recovered.
