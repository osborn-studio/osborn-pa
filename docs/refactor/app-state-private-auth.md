# App-state private authentication boundary

**Unknown-owner legacy-cache beta: UNSAFE.** Browser/origin-wide cache keys and
merge flags do not establish account ownership. This follow-up does not resolve
that risk or record risk acceptance on the user's behalf.

## Current F4/F5 scope and evidence

This repair starts at exact candidate
`37f6337547bbbda20f61dd82d20412a16097c65d`. Parent-reported actual Opus 5
bounded-code PASS, Node 22/24 CI 3,190/164, native 48+12, real-auth 24 and
refresh 4 are historical evidence for that source only. They do not establish
an audit, production-owner, live-auth, or native GUI PASS for these changes.

The matrix now renders only actual local items after an unverified read; an
empty failed-read fallback cannot seed fabricated projects into a later cloud
union. Usable empty/null GETs retain their previous default seeding. The shared
helper bounds each network operation to 15 seconds with best-effort AbortSignal
cancellation and a promise race that fences late results even when transport
ignores abort. GET includes body JSON consumption; PUT includes fetch. Each
operation has its own budget, so initial GET plus consolidation can take roughly
30 seconds. Timer delivery remains subject to browser scheduling.

GET timeout means `source: local`, `cloudRead: false`, actual local items, and
no PUT or loader storage writes. Controls unlock with failed status and permit
local edits. Consolidation timeout preserves the complete cloud-primary union,
`source: local`, `cloudRead: true`, and untouched loader cache/merge flag. The
preexisting matrix post-hydration union PUT remains; its independent success
may update cache/status without acknowledging consolidation. Ordinary saves
retain immediate local caching and now also time out. Late success/rejection
cannot change a settled result, permission, loader storage, or UI status.

No GUI structure, status hook, milestone component, route, resolver, dependency,
or authentication scope changes. Cookie credentials and explicit trusted-token
forwarding remain intact, and PUT diagnostics add only fixed category `timeout`.
Only the helper, matrix, their two test files, and these two notes changed.
Prior three-argument regex removal and all 80 existing React tests are retained.

Actual current-source **Node v24.21.0** normal Vitest verification:

- RED helper/React: **21 failed / 200 passed** before implementation.
- GREEN focused route/sync/gate/resolve/status: **396 passed / 5 files**, with
  **143 helper tests** and **87 React tests**.
- Full Web: **3,215 passed / 164 files**. This establishes controlled
  transport/storage and React DOM/jsdom behavior, not live identity verification.

Tests cover exact deadline boundaries, never-settling GET/JSON/PUT, normal timer
cleanup, best-effort cancellation, late success/rejection, preserved union/flags,
failed-read local controls, and empty-cache add then healthy remount with only
real cloud items plus that intent. See [commands and detailed limits](app-state-consolidation-retry.md#current-f4f5-repair-and-verification).

Abort cannot undo server-accepted PUTs: unknown timeout outcomes and concurrent
writes remain limitations. No automatic retry or protocol rewrite is introduced.
Independent final-source audit and production-owner rollout checks remain
pending. Parent osstack owns commits; no agents, commit/push/deploy, DB change,
or environment-secret reading was performed.

Historical integration base: private-auth candidate `01d29ed`. Reviewed PR8
follow-up `03f0d35526c68e0676a240795458d748dc807bc8` supplies the safe PUT
diagnostics and response validation, read via `git show`. Its independent Opus
PASS is parent/user-reported upstream evidence, not a review of this integration.
The earlier private-auth audit at `5889648` was **CONDITIONAL; closure pending**.
Parent-reported local GoTrue + Next + PostgreSQL + Chromium verification
**PASSED at 5889648**: 7 groups, 24 HTTP checks, fixtures restored. That evidence
covers that base, **not this integrated source**. No Fable PASS is claimed.

The original boundary work began at `521fa57` (app-state consolidation retry).
The preceding follow-up repaired configuration handling and added static server
diagnostics and visible sync status. That integration added client PUT diagnostics
and fixed default test discovery within its five authorized paths. The read-fence
candidate `2f36b9a` changed the two components and helper. This follow-up changes only the six authorized helper/matrix/test/documentation files;
the status hook, route, resolver, and identity scope remain unchanged. Parent
osstack owns commits and independent verification. No agents, commits, pushes, deployment, DB migrations, or DB data
changes were performed here. The original exposure was identified by code
inspection, not exploited against production.

## Current verified-read write fence and rollout gate

Opus closure review at `1a0a46e1f79b16b8c961d741ad64ec47bc198812` found
that failed matrix GET followed by successful hydration PUT could overwrite
unseen remote items and falsely display synced. The current follow-up closes
that path and the equivalent user-edit path in both real components.

`loadSyncedList` now returns additive `cloudRead`. Unavailable/unauthorized/error
GETs, invalid JSON, malformed DTOs, and non-null/non-array values return false
and do not write list cache or merge flag. Successful usable null/array GETs
return true, including when consolidation PUT fails. That failure still returns
the full cloud-primary union with `source: local` and no loader storage writes.
`source` keeps its existing operation-completion meaning; it is not permission.

Both components initialize read permission false and set it only from their
current mount's usable read. Matrix hydration autoPUT requires that permission.
User saves always pass it through `{ cloudRead }`; false attempts only the
best-effort local cache, returns false without network, and emits fixed
`read_unverified` diagnostics. Actual local content remains visible with failed
cloud status, without claiming cache durability. A subsequent usable GET after
remount/reload follows the existing union/flag policy. Successful GET plus failed
consolidation still permits full-union component saves; milestone unchanged
hydration still sends no automatic PUT. Trusted helper callers omitting the
option preserve their prior behavior.

Both components now also block mutations while their initial loader is pending,
including an awaited consolidation PUT. Create/submit controls are disabled and
handlers reject keyboard/programmatic submission; the readable loading status
remains. Matrix title typing is safe and retained for explicit submission after
settlement. Milestone creation cannot open before settlement. No user add is
accepted into cache or remote state for a late GET to erase. A distinct
`initialReadPending` state ends on success or actual failure, guarded against
unmount and stale StrictMode callbacks. After a failed read, actual local edits
are available with failed sync status and no PUT; cache durability is not promised.
Each network operation now has a 15-second deadline. There is no automatic
retry, identity assignment, or cache migration.

**Final source remains pending independent Opus closure and real-owner rollout
verification.** Parent must verify owner mapping, origin login, and expired real
sessions against the final source. Historical local verification and upstream
reviews below do not satisfy this gate. No production PASS is claimed.
This follow-up adds no DB change, migration, latent owner assignment,
lock, or account-cutover guarantee. It does not recover previously lost records.

## API contract

`/api/app-state` stores private matrix and milestone data. Its previous
capture-tier gate accepted the public `INBOX_TOKEN`, then used an owner-fallback
resolver. API routes are exempt from the application's middleware gate, so the
route itself must authenticate before handling keys, bodies, or the database.

GET and PUT now await the existing `resolveAuthorizedUser`. That resolver calls
Supabase `auth.getUser()` to verify the session, even when `MULTI_TENANT_READS`
is off or unset. **MULTI_TENANT_READS intentionally does not disable this private
route** or its authentication/user scoping. It does not trust `getSession()`. A verified owner or member
session uses that user's ID. A session takes precedence over an accompanying
private integration bearer or public inbox bearer.

Without a verified session, only the private `INTEGRATION_TOKEN` can authorize
the request, and it maps to the configured `OWNER_USER_ID`. If its configured
value equals either nonempty `INBOX_TOKEN` or `NEXT_PUBLIC_INBOX_TOKEN`, this
route passes explicit `integrationToken: null` to the existing resolver to
disable integration bearer fallback. Verified owner/member sessions still work,
including with that colliding Authorization bearer. A distinct private token
remains supported. Unset, empty, or whitespace-only integration configuration
also passes explicit null. Nonblank secrets are passed unchanged, never silently
trimmed into a match. Explicit null must not be `??` defaulted back to the
environment value; undefined would select the resolver's environment default.
An unset or blank owner fails closed for integration-only requests. There is no implicit owner
fallback. Anonymous callers, public inbox tokens alone, cron credentials alone,
and stale sessions alone receive `401 { error: "unauthorized" }` before key
validation, body parsing, or database initialization.

Session lookup failures without another valid credential are denied. The
existing resolver still permits a valid private integration credential when
session lookup is unavailable. If the resolver itself rejects, the route
returns the same fixed 401 without its native error message. Static server
logging emits only `app-state` plus an allowlisted stage/code pair:
`auth/auth_resolver_rejected`, `get/database_error`, or `put/database_error`.
It never receives native errors, causes, messages, stacks, native codes,
request values, keys, tokens, URLs, identities, or database content. Logger
exceptions are caught so they cannot alter the fixed 401/500 DTOs.

**Diagnostic limitation:** the existing resolver catches session lookup errors
internally by design. The route cannot diagnose those swallowed errors; its auth
diagnostic covers only unexpected rejections escaping the resolver. Resolver
logic is unchanged; only its explicit-null contract JSDoc was clarified.

Reads always filter by the authorized `user_id` and requested key. Upserts
always stamp that same ID and retain `onConflict: "user_id,key"`. Both allowed
keys (`project-priority-v2`, `milestones`), the success DTO
`{ key, value, updated_at }`, the absent-row DTO with null value/timestamp, and
existing value/upsert semantics remain intact. Returned or thrown database
errors become fixed `500 { error: "internal_error" }` responses with no native
message. No new body limits or storage schemas were introduced.

PUT requires a non-null, non-array object with its own `value` field. JSON
primitives, null, arrays, and objects missing that field return the existing
`400 { error: "validation_error", message: "value is required" }` DTO before
database initialization. Values inside the field retain existing semantics,
including `value: null`, arrays, and objects. Authentication still precedes body
parsing, so an unauthorized primitive body receives the fixed 401 response.

All explicit route responses, including validation errors, authorization errors,
database failures, and OPTIONS, carry `Cache-Control: no-store` and
`X-Content-Type-Options: nosniff`. Existing CORS behavior remains bounded to
GET/PUT/OPTIONS and Content-Type/Authorization, with wildcard origin and the
existing preflight max-age. It neither reflects arbitrary origins nor enables
`Access-Control-Allow-Credentials`. Keeping this behavior preserves existing
explicit bearer callers; browser session requests use same-origin cookies.

Rejecting the public capture token is an intentional security contract change
for this private endpoint. Private integration callers remain supported.
Canonical `/api/knowledge-save` ingest and all other route contracts are unchanged.

## Browser transport and remaining cache risk

`app-state-sync` now attempts GET and PUT using `credentials: "same-origin"`
without requiring `NEXT_PUBLIC_INBOX_TOKEN`. That environment default was
removed entirely. Authorization is added only when a trusted explicit caller or
test supplies `opts.token`. No private token was copied into browser environment
configuration, and no client-side auth-state or ownership inference was added.

Failed GETs return the local fallback with `cloudRead: false`. The `521fa57` failed-consolidation
fix remains: failed PUT returns the full cloud-primary union with source `local`
and `cloudRead: true`, and leaves that loader invocation's raw cache and merge flag untouched, allowing
a later load to try again. That guarantee ends at the loader boundary: a later
component save can write the union cache. A save still attempts local cache even
if its PUT fails or read permission fences the network request. Existing
concurrency and storage-write limitations remain as
documented in [the consolidation retry note](app-state-consolidation-retry.md).

**Account-scoped legacy cache handling is unresolved and remains unsafe for
beta.** Cache keys and merge flags remain browser/origin-wide rather than
account-scoped. Unknown-owner or previous-account data can still be displayed
as fallback, and existing consolidation can submit that data under the current
session. The private boundary and verified-read fence do not establish ownership
of local or in-memory state. This follow-up adds no implicit ownership assignment or migration of old cache data. The GUI now
includes sync status; no database schema or database records were modified.
A verified API session does not prove that legacy cached items belong to that
account.

### Visible cloud status

MilestoneView and ProjectPriorityMatrix now expose small JARVIS-colored text in
a polite, atomic status region: loading, sync pending, cloud operation complete,
or `云同步未完成，请检查登录或网络`. They observe the actual load `source` and
save boolean, with separate `cloudRead` permission preventing saves over unseen
cloud data, including after local fallback. A successful current cloud operation
after a usable read may clear the failure. The status does not claim a successful
localStorage write, offline durability, automatic retry, or account isolation.
There is no retry button or migration.

A small status hook invalidates older completions at new user intent and on
unmount/StrictMode effect cleanup. Matrix mutations invalidate status before the
save effect runs. Status never removes or replaces list items. Existing list,
filter, edit, add, milestone status/delete, project archive, matrix, and drag
handlers remain available after initial settlement. The matrix retains its
post-hydration items PUT only after a usable GET; unreadable GET hydration is now fenced.

This is operation-status tracking, not write serialization or cancellation.
Concurrent cloud writes can still complete out of order. Initial hydration
replaces the initial view, but these two components no longer accept user list
mutations before it settles. The hook does not cancel requests or helper
cache side effects. The prior fence changed the helper and both consumers;
F4/F5 changes the helper to fence timed-out results and attempt cancellation,
while the status hook remains unchanged. A usable initial read does not serialize
subsequent successful writers.

### Observable client PUT failures

Consolidation and normal saves now share the reviewed `putFailed` and response
validation. Each failed PUT attempts one console warning with only the static
`[app-state-sync] PUT failed` prefix, a fixed category, and an optional validated
integer HTTP status (100–599). Categories are `auth_rejected`, `client_rejected`,
`server_error`, `network_error`, `timeout`, `unavailable`, `invalid_transport`, and
`read_unverified` (a fenced save, with no network request). There
are no request values, keys, tokens, URLs, identities, bodies, native errors,
causes, or stacks in the diagnostic. A throwing warning sink cannot change the
boolean result or persistence behavior.

Missing fetch is unavailable; missing token is valid cookie transport. Responses
need boolean `ok`; `{ ok: true }` remains supported for injected transports.
If supplied, status must be valid and consistent with success (200–299).
Malformed PUT responses fail without acknowledging consolidation. GET now also
validates boolean success, any supplied 2xx status, JSON object DTO with an own
`value`, and null/array value before granting permission. It never substitutes
`[]` for malformed values. Union behavior and `credentials: "same-origin"`
are unchanged. Only explicit `opts.token` may add Authorization; there is no default public token or
missing-token gate. See the [retry note](app-state-consolidation-retry.md) for
categories, the loader-only guarantee, and remaining delete/concurrency risks.

## Historical initial-read follow-up verification

Using actual **Node v24.21.0** and normal Vitest discovery, including JSX:

- RED on the unchanged `2f36b9a` components: **16 new cases failed**, with 64
  other React cases excluded by the name filter.
- GREEN: **80 React tests passed**; **371 tests passed across the five focused
  route/sync/gate/resolve/status suites**.
- Actual full Web suite: **3,101 passed across 163 files**. `git diff --check`
  passed; only the six authorized paths changed. No commit, push, deployment,
  or agent nesting was performed.

The two prior allowlist-related verifier failures were the matrix and milestone
exact-three-argument save assertions in `app-state-route.test.js`. The earlier
parent allowlist excluded that file, leading to module aliases and shadowing
component wrappers. The expanded allowlist now permits removing only those two
obsolete assertions. Both components call the actual imported helper directly
with `{ cloudRead: cloudReadRef.current }` as the fourth argument. Permission
logic and import/load, route, key, and auth assertions remain intact; stateful
React tests establish behavior rather than incidental call spelling.

Sixteen deferred-server cases replace the two old tests that accepted local edits
while GET was pending. They cover pending controls/submission, late success and
failure, preserved drafts, working controls after settlement, unchanged remote
state after failed reads, pending consolidation, and stale StrictMode callbacks.
Existing overwrite/race/recovery cases remain. These are real React DOM/jsdom
components with fake transport/storage, not live identity or browser verification.

Historical `2f36b9a` evidence recorded in the prior candidate: baseline 112 passed;
expanded helper/UI RED 132 failed / 59 passed; isolated component fence RED
48 failed / 2 passed; helper/UI GREEN 191 passed; focused 357 passed; full Web
3,087 passed across 163 files. The verifier-repair rerun also recorded 48 failed /
2 passed before restoring that candidate. Those counts describe the prior source,
including its wrapper workaround, and are not this follow-up's result.
See [the retry note](app-state-consolidation-retry.md) for commands and limits.
New final-source Opus audit and production-owner rollout verification remain
pending. No production PASS is claimed.

## Historical verification and pending work

The original boundary change's tests were written and run before implementation:

```sh
npm test --workspace human-calendar -- \
  __tests__/app-state-route.test.js \
  __tests__/app-state-sync.test.js \
  __tests__/route-gate-hardening.test.js \
  __tests__/resolve-user.test.js
```

- RED: 61 failed, 76 passed (137 total). Failures reproduced public-token access,
  session rejection, missing response headers, native DB error disclosure, and
  skipped no-token browser transport.
- GREEN: all 137 passed across four suites. All 21 prior sync tests were retained;
  the helper suite then had 27 tests. The other route-gate cases remain unchanged.
- Route behavior tests execute the real resolver with a mocked server client
  exposing `getUser`, plus an in-memory database fake. They cover owner/member
  scoping, session precedence, flags off/on/unset, missing owner, anonymous,
  public/cron/stale credentials, auth failures, malformed unauthenticated PUTs,
  sanitized DB failures, DTOs, and response headers. One test per method injects
  an unexpected resolver rejection to verify the route's catch boundary.
- Browser-like helper tests use the default global fetch/localStorage path with
  no options or token. They verify GET plus consolidation/save PUTs, same-origin
  credentials, and absence of Authorization with the public environment variable
  either unset or populated. These are mocked transport tests, not a browser or
  live authentication run.
- `git diff --check` passed.

### Historical scoped follow-up to b170224

Parent source review identified public/private token value collisions and a
top-level primitive PUT body throwing outside the database catch. That follow-up
changed only `apps/web/app/api/app-state/route.js`, its route test file, and this
note. It does not rotate credentials or change the global resolver, other
endpoints, browser transport, or payload limits. Parent osstack retains
orchestration and commit ownership; no nested agents or loops were used.

The added regressions were run with the same four-suite command above before
the minimal route fix:

- RED: 8 failed, 163 passed (171 total). GET and PUT returned 200 instead of 401
  for each public environment alias collision (four failures). Nonempty string,
  positive/negative number, and true bodies threw a TypeError (four failures).
- GREEN: all 171 passed across the app-state route/sync, route-gate-hardening,
  and resolve-user suites after the route fix.
- New authorization cases execute the actual resolver with only the `getUser`
  server boundary mocked. They verify both public aliases, rejection before
  body/DB access, and owner/member session scoping with and without the
  colliding bearer. Existing distinct-private-token cases remain covered.
- Body cases cover truthy/falsy primitives, null, arrays, and an empty object,
  asserting the exact fixed DTO, no-store/nosniff headers, and no database
  initialization. Unauthorized bodies are not parsed. Explicit null, array,
  and object values retain the success DTO and stored value.

### Historical Opus 5 audit follow-up based on 5889648

Prior-task evidence retained from candidate `01d29ed` (not current-task runs):

- Before edits: all **171 tests passed** across app-state-route, app-state-sync,
  route-gate-hardening, and resolve-user.
- Added-regression RED before implementation: **24 failed, 175 passed (199)**.
  Failures pinned missing explicit-null configuration handling, missing static
  diagnostics, and missing rendered cloud status. The UI failures asserted real
  component DOM, not just source text or a mocked status hook.
- First GREEN: **199 passed**. Additional boundary/lifecycle cases then brought
  the final run to **209 passed across five suites**, including **16 React status
  tests**, using an explicit programmatic include override. All original route
  tests remained; shared resolver logic and the sync helper were unchanged in
  that task. The parent-reported default verifier ran **193 tests**, omitting
  the 16 `.test.jsx` status tests before the current configuration fix.
- New route cases use the real resolver with the server getUser boundary mocked
  (except deliberate unexpected-resolver-rejection tests). They cover unset,
  empty, whitespace-only and empty-bearer inputs, unchanged nonblank secrets,
  no owner fallback, explicit-null versus undefined behavior, and the exact two
  key allowlist. Existing collision/session precedence cases remain.
- Diagnostics tests assert the entire logged argument list against fixed
  stage/code values for returned/thrown DB errors and resolver rejection, then
  repeat with a throwing logger and assert fixed DTOs/headers. A separate test
  pins the honest limitation for swallowed session errors.
- React DOM/jsdom tests render both actual components and use the real sync
  helper with controlled fetch and cache boundaries. They cover failed GET/PUT,
  successful recovery, failed consolidation retaining the union, cache-write
  failure without durability claims, stale completions, intent-time invalidation,
  StrictMode replay, and pending load/save unmount cleanup. Decorative shared
  exports and the unrelated Gantt view are stubbed.
- The real UI modules also bundled successfully with the installed esbuild.
  A local Chromium smoke attempt was **blocked before browser startup** by the
  sandbox's macOS bootstrap/Mach-port permission denial. No rendered Chromium
  result, screenshot verification, or new-source browser PASS is claimed.
- `git diff --check` passed. Only the eight authorized paths changed.

### Historical PR8 integration verification

The default Vitest include is now `__tests__/**/*.test.{js,jsx}`. Normal npm/CI
runs discover the existing React status suite without a programmatic override
or added dependency. Actual runtime: **Node v24.21.0**, using the requested
`/Users/osborn/.npm/_npx/538786c08bcb9442/node_modules/node/bin` first in PATH.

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

- Integration RED before the helper port: **64 failed / 32 passed (96)** in the
  sync suite. This is distinct from the upstream 65/25 RED at 90 tests.
- Normal focused CLI: **278 passed across five suites**, including **96 sync**
  and **16 React status** tests. All six cookie/explicit-token auth transport
  tests are retained. Upstream token-absence assumptions alone were adapted:
  empty token succeeds through cookies; unavailable transport uses absent fetch.
- Full workspace CLI: **3,008 passed across 163 files**. Normal CLI
  `vitest list` discovery also confirmed all **16 status tests**.
- `git diff --check` passed; only the five authorized paths changed.
- No new GUI, live identity/authentication, or browser verification is claimed.
  The existing React/jsdom status suite runs with mocked transport/cache.

Parent's real local GoTrue + Next + PG + Chromium verification **PASSED at
5889648**, 7 groups / 24 HTTP checks, with fixtures restored. It is not
verification of this follow-up source. Opus 5 initial audit remains
**CONDITIONAL; closure pending**. Fable remains pending/quota-blocked; there is
**no Fable PASS**. Production owner mapping, origin login, and expired real
session verification remain pending parent. No production probing or production
data access was performed here. The unknown-owner legacy-cache beta remains
**UNSAFE**; there is no inferred user risk acceptance.
