# App-state private authentication boundary

Baseline: `521fa57` (app-state consolidation retry). This bounded change repairs
API access and browser transport. Parent osstack owns orchestration, commits,
and independent HTTP verification. No nested agents or loops were used. The
original exposure was identified by code inspection, not exploited against
production. No production action was taken.

## API contract

`/api/app-state` stores private matrix and milestone data. Its previous
capture-tier gate accepted the public `INBOX_TOKEN`, then used an owner-fallback
resolver. API routes are exempt from the application's middleware gate, so the
route itself must authenticate before handling keys, bodies, or the database.

GET and PUT now await the existing `resolveAuthorizedUser`. That resolver calls
Supabase `auth.getUser()` to verify the session, even when `MULTI_TENANT_READS`
is off or unset. It does not trust `getSession()`. A verified owner or member
session uses that user's ID. A session takes precedence over an accompanying
private integration bearer or public inbox bearer.

Without a verified session, only the private `INTEGRATION_TOKEN` can authorize
the request, and it maps to the configured `OWNER_USER_ID`. If its configured
value equals either nonempty `INBOX_TOKEN` or `NEXT_PUBLIC_INBOX_TOKEN`, this
route passes explicit `integrationToken: null` to the existing resolver to
disable integration bearer fallback. Verified owner/member sessions still work,
including with that colliding Authorization bearer. A distinct private token
remains supported. An unset or blank
owner fails closed for integration-only requests. There is no implicit owner
fallback. Anonymous callers, public inbox tokens alone, cron credentials alone,
and stale sessions alone receive `401 { error: "unauthorized" }` before key
validation, body parsing, or database initialization.

Session lookup failures without another valid credential are denied. The
existing resolver still permits a valid private integration credential when
session lookup is unavailable. If the resolver itself rejects, the route
returns the same fixed 401 without its native error message.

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

Failed GETs still return the local fallback. The `521fa57` failed-consolidation
fix remains: failed PUT returns the full cloud-primary union with source `local`
and leaves that invocation's raw cache and merge flag untouched, allowing a
later load to try again. A normal save still writes through to local cache even
if its PUT fails. Existing concurrency and storage-write limitations remain as
documented in [the consolidation retry note](app-state-consolidation-retry.md).

**Account-scoped legacy cache handling is unresolved and remains unsafe for
beta.** Cache keys and merge flags remain browser/origin-wide rather than
account-scoped. Unknown-owner or previous-account data can still be displayed
as fallback, and existing consolidation can submit that data under the current
session. This patch establishes only the API access boundary and browser
transport; it does not establish ownership of local or in-memory state. It adds
no implicit ownership assignment or migration of old cache data. No GUI,
database schema, or database records were modified. A verified API session does
not prove that legacy cached items belong to that account.

## Actual verification and pending work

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
  the helper suite now has 27 tests. The other route-gate cases remain unchanged.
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

### Scoped follow-up to b170224

Parent source review identified public/private token value collisions and a
top-level primitive PUT body throwing outside the database catch. This follow-up
changes only `apps/web/app/api/app-state/route.js`, its route test file, and this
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

These are local regression results, not a new independent audit PASS. Native
HTTP verification and Fable audit of this follow-up remain pending as below.

Actual local GoTrue + Next + Postgres HTTP verification is **pending**, owned by
parent osstack; it was not run or claimed here. Fable 5.1 is reported quota-blocked,
so its audit is **pending** and no Fable PASS is claimed. No deployment,
production probing, or production data access was performed.
