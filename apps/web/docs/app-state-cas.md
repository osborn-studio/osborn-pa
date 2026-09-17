# App-state conditional writes (`cas-v1`)

This is a bounded server foundation for conditional app-state writes. It does
not implement durable offline completion, client integration, deployment, or
legacy cache import. Only `project-priority-v2` and `milestones` are allowed keys.

## Admission and compatibility

`GET /api/app-state?key=<key>` and `PUT /api/app-state?key=<key>` retain their
existing authentication, DTOs, value validation, principal binding and private
diagnostics when `X-PA-State-Protocol` and condition headers are absent. The
legacy branch selects only `key, value, updated_at`; it works against the old
schema with the application flag off. Legacy success still includes
`X-PA-Principal` and does not include a revision, ETag or protocol response header.

CAS requires the exact header `X-PA-State-Protocol: cas-v1` and the server flag
`APP_STATE_CAS_PROTOCOL=on` (case sensitive; no other flag value enables it).
An explicit blank, unknown or duplicate-combined protocol is rejected, never
silently treated as legacy. Sending either condition header without a protocol
is rejected for both GET and PUT, including empty/invalid condition headers.

Admission order is:

1. Authenticate through the existing session-first resolver or private integration
   bearer. Public capture tokens and cron credentials do not authenticate.
2. Validate any supplied `X-PA-Expected-Principal` using the existing canonical
   lowercase UUID check, then compare it to the authenticated user.
3. Validate the protocol; for `cas-v1`, check the exact flag and then require
   `X-PA-Expected-Principal`. A disabled flag returns 503 even if this header is
   absent. A supplied malformed/mismatched principal still fails at step 2.
4. Validate the key, then CAS PUT conditions, then parse and validate the body.
5. Perform the scoped database operation.

The expected principal is a precondition, never a credential. Requests rejected
at steps 1–4 do not access app-state storage. Flag rejection does not read the
body. Authentication itself still uses the existing session resolver.

## Requests and responses

The examples use synthetic UUIDs. `Authorization: Bearer <private-integration-token>`
stands for the existing private integration credential; same-origin browser
sessions retain their existing authentication. No new credential is introduced.

Read an existing row:

```http
GET /api/app-state?key=milestones HTTP/1.1
Authorization: Bearer <private-integration-token>
X-PA-State-Protocol: cas-v1
X-PA-Expected-Principal: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
```

```http
HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store
X-Content-Type-Options: nosniff
X-PA-Principal: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
X-PA-State-Protocol: cas-v1
ETag: "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, PUT, OPTIONS
Access-Control-Allow-Headers: Content-Type, Authorization, X-PA-Expected-Principal, X-PA-State-Protocol, If-Match, If-None-Match
Access-Control-Expose-Headers: X-PA-Principal, ETag, X-PA-State-Protocol
Access-Control-Max-Age: 86400

{"key":"milestones","value":[],"updated_at":"2026-09-17T00:00:00Z","state_revision":"cccccccc-cccc-4ccc-8ccc-cccccccccccc"}
```

For absence, the same successful headers apply except there is **no ETag**:

```json
{"key":"milestones","value":null,"updated_at":null,"state_revision":null}
```

Only an absent row produces an absent revision. An existing row must have a valid
canonical lowercase UUID revision or the server returns 500. An existing row
whose JSON value is null still has a revision and ETag.

Update only the version just read:

```http
PUT /api/app-state?key=milestones HTTP/1.1
Authorization: Bearer <private-integration-token>
Content-Type: application/json
X-PA-State-Protocol: cas-v1
X-PA-Expected-Principal: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
If-Match: "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

{"value":[{"id":"example","done":true}]}
```

Success is 200 with the same success headers, a freshly generated revision and
matching strong ETag, for example:

```http
ETag: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
```

```json
{"key":"milestones","value":[{"id":"example","done":true}],"updated_at":"2026-09-17T00:01:00Z","state_revision":"dddddddd-dddd-4ddd-8ddd-dddddddddddd"}
```

Create only if the authorized user's key is absent:

```http
PUT /api/app-state?key=project-priority-v2 HTTP/1.1
Authorization: Bearer <private-integration-token>
Content-Type: application/json
X-PA-State-Protocol: cas-v1
X-PA-Expected-Principal: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
If-None-Match: *

{"value":[]}
```

This also returns **200**, with `key`, `value`, `updated_at`, a new
`state_revision` and its quoted ETag. It does not overwrite an existing row.
PUT requires exactly one condition: one quoted canonical lowercase UUID in
`If-Match`, or exactly `*` in `If-None-Match`. Weak ETags, lists, unquoted UUIDs,
uppercase UUIDs, `If-Match: *`, empty headers and mixed conditions are invalid.
GET does not perform conditional HTTP caching; use its revision for the next PUT.

The body must be a non-array JSON object with its own `value` property. Existing
value semantics remain: numbers, strings, booleans, objects and arrays pass route
validation; `{"value":null}` reaches the database's existing NOT NULL constraint
and returns a fixed 500 if rejected. It is never a delete/absence operation.
Envelope fields `user_id`, `key`, `state_revision` (and other extra fields) cannot
set identity, routing or revision. The authorized user, allowlisted query key and
database trigger control those fields.

Updates issue a single UPDATE filtered by `user_id`, `key` and `state_revision`,
then `.select(...).maybeSingle()`. Zero returned rows means conflict. Creates issue
a single INSERT; unique violation `23505` means conflict. There is no
GET-then-upsert path in CAS. Other database errors return fixed 500 responses.

## Errors and CORS

Error bodies are exactly the JSON shown below. No error includes an ETag,
`X-PA-Principal`, `X-PA-State-Protocol`, user IDs, revisions or native diagnostics.
Error responses retain existing `no-store`, `nosniff` and bearer CORS headers.

| HTTP | Exact JSON body | Trigger |
| --- | --- | --- |
| 401 | `{"error":"unauthorized"}` | Authentication failed |
| 400 | `{"error":"invalid_principal"}` | Supplied principal is malformed |
| 409 | `{"error":"principal_changed"}` | Supplied principal differs from authenticated user |
| 400 | `{"error":"invalid_protocol"}` | Blank, unknown or combined protocol |
| 400 | `{"error":"protocol_required"}` | Condition header without explicit protocol |
| 503 | `{"error":"protocol_unavailable"}` | Valid CAS protocol but flag is not exactly `on` |
| 400 | `{"error":"principal_required"}` | Enabled CAS without expected principal |
| 400 | `{"error":"invalid_key"}` | Missing or non-allowlisted query key |
| 428 | `{"error":"precondition_required"}` | CAS PUT with neither condition header |
| 400 | `{"error":"invalid_precondition"}` | Invalid or mixed CAS PUT conditions |
| 400 | `{"error":"invalid_json"}` | Body cannot be parsed |
| 400 | `{"error":"validation_error","message":"value is required"}` | Invalid body shape or missing value |
| 412 | `{"error":"state_conflict"}` | Stale/missing update target or existing create target |
| 500 | `{"error":"internal_error"}` | Database failure or invalid returned revision |

For example, retrying an UPDATE with an old revision returns:

```http
HTTP/1.1 412 Precondition Failed
Content-Type: application/json
Cache-Control: no-store
X-Content-Type-Options: nosniff
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, PUT, OPTIONS
Access-Control-Allow-Headers: Content-Type, Authorization, X-PA-Expected-Principal
Access-Control-Expose-Headers: X-PA-Principal
Access-Control-Max-Age: 86400

{"error":"state_conflict"}
```

Preflight is unauthenticated and independent of the feature flag:

```http
OPTIONS /api/app-state?key=milestones HTTP/1.1
Origin: https://example.test
Access-Control-Request-Method: PUT
Access-Control-Request-Headers: content-type, authorization, x-pa-state-protocol, x-pa-expected-principal, if-match
```

```http
HTTP/1.1 204 No Content
Cache-Control: no-store
X-Content-Type-Options: nosniff
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, PUT, OPTIONS
Access-Control-Allow-Headers: Content-Type, Authorization, X-PA-Expected-Principal, X-PA-State-Protocol, If-Match, If-None-Match
Access-Control-Expose-Headers: X-PA-Principal
Access-Control-Max-Age: 86400
Vary: Access-Control-Request-Headers
```

Requesting the protocol, If-Match or If-None-Match in preflight advertises all CAS
request headers. Preflights requesting only the existing principal extension
keep their existing response, as do entirely legacy preflights. Successful CAS
responses expose ETag and protocol in addition to principal. No response enables
cookie credentials (`Access-Control-Allow-Credentials` is absent).

## Rollout and rollback

This slice authorizes code and tests only. The following ordering is for a later,
separately authorized rollout:

1. Keep `APP_STATE_CAS_PROTOCOL` absent or off while shipping application support.
   Legacy requests continue to work with the old schema.
2. Apply `20260917040000_app_state_revision.sql` transactionally before enabling
   CAS. It adds a NOT NULL UUID column with a UUID default and populates old rows
   without changing their business fields. The migration preserves existing
   revisions on replay, and changes no policies, grants, RLS settings or owners.
3. Verify the schema/trigger and tests, then set `APP_STATE_CAS_PROTOCOL=on` only
   when the server is ready. Client integration and deployment are separate work.

The BEFORE INSERT OR UPDATE trigger is SECURITY INVOKER with fixed
`search_path=pg_catalog`. It unconditionally replaces revisions, even if callers
supply a revision, write the same value, use legacy upserts, or update twice in
the same millisecond. Delete/recreate receives a fresh token, preventing an old
token from matching a new incarnation (ABA defense). UUIDs are opaque equality
tokens, not ordered counters or timestamps.

Rollback starts by turning the application flag off. **Retain the added revision
column and trigger**, including if rolling back the application code. Old writes
must keep invalidating stale tokens. There is no destructive rollback in this
slice; full removal is explicitly deferred until all version-aware clients have
retired.

## Validation and limits

Run unit tests with application/production environment variables absent:

```sh
npm test --workspace human-calendar
```

The PostgreSQL suite accepts only localhost and creates a random owned database;
fixtures and grants are confined there. It reuses an ordinary `authenticated`
role if one exists, otherwise creates and cleans up a random NOLOGIN test role.
It does not alter shared roles or global grants. Cleanup runs in `finally`.
It ignores libpq service/host-address overrides and password files. Locally:

```sh
PATH="/opt/homebrew/opt/libpq/bin:$PATH" PGHOST=127.0.0.1 PGPORT=55439 PGUSER=osborn \
  node apps/web/scripts/test-app-state-cas-db.mjs
```

CI uses PostgreSQL 17 with `PGUSER=postgres` in the existing Node 22/24 matrix,
after unit tests. Concurrent UPDATE and INSERT tests use independent connections
held at a lock barrier before release. If the sandbox denies loopback, the parent
must execute the real DB suite; a denied connection is not a passing DB test.

Legacy writers remain unconditional and can overwrite a later CAS write. Their
writes rotate revisions so subsequent stale CAS writes conflict, but bounded CAS
is **not global overwrite protection while old writers remain**. There are no
stable operation receipts or reply-loss recovery yet: after a lost response (or
a post-write validation failure), a write may have committed. Retrying its old
condition can return 412; that does not establish whether the earlier attempt
succeeded. No durable outbox, retry scheduler, reconciliation, client account
migration, durable offline completion or end-to-end offline guarantee is supplied
by this server foundation.
