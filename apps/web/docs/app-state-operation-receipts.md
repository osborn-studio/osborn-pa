# App-state stable operation receipts (`cas-v2`)

Server-only, additive protocol for `milestones` and `project-priority-v2`.
Both `APP_STATE_CAS_PROTOCOL=on` and `APP_STATE_OPERATION_RECEIPTS=on` are
required, exactly and case-sensitively. Both default OFF. This slice adds no GUI,
client scheduler/outbox, cache adoption, or deployment. The mission already
authorizes eventual deployment once factual rollout gates pass; it does not
require another user approval. The parent owns independent Kimi K3 review and
merge. Prior cas-v1 review does not cover this change.

## Admission and identity

The existing real auth resolver remains session-first, with private integration
bearer fallback to the configured owner. Public inbox/browser capture tokens and
cron credentials do not authenticate. The expected principal is a consistency
condition, never a credential. Verified auth supplies the RPC's `p_user_id`.
Body fields cannot supply user, key, operation identity, revision, row ID, version
or timestamps; only the body's own `value` property is used.

Admission order for GET and PUT:

1. Authenticate; reject unresolved caller with 401.
2. Validate any supplied expected principal and compare it with verified auth.
3. Reject unknown/blank/combined protocol values with 400 `invalid_protocol`.
   An operation header with no protocol or with cas-v1 is 400
   `operation_protocol_required`, including a blank operation header.
   Condition headers without any protocol retain 400 `protocol_required`.
4. For cas-v2, require both exact `on` flags, otherwise 503
   `protocol_unavailable`; then require `X-PA-Expected-Principal` (400
   `principal_required`). Never silently downgrade to an unconditional write.
5. Validate the allowlisted key. For cas-v2 PUT require one canonical lowercase
   UUID in `X-PA-Operation-ID`; absence is 400 `operation_id_required`, invalid,
   blank, uppercase, whitespace or duplicate-combined values are 400
   `invalid_operation_id`. Then validate the cas-v1 write condition and body.
6. Only then access app-state storage.

PUT accepts exactly one quoted canonical lowercase UUID `If-Match`, or exactly
`If-None-Match: *`. Neither is 428 `precondition_required`; mixed, weak, list,
unquoted or otherwise malformed conditions are 400 `invalid_precondition`.
A non-array JSON object with its own `value` is required; parsing errors are
400 `invalid_json`; invalid bodies are exactly
`{"error":"validation_error","message":"value is required"}`.
Numbers, strings, booleans, objects and arrays retain cas-v1 validation.
A null value reaches SQL but fails safely with fixed 500: neither SQL NULL nor
JSON null can mean deletion or absence in the write RPC.

Legacy and cas-v1 requests without the operation header retain their contracts.
The existing cas-v1 unknown-protocol example now uses `cas-v999` and still
requires 400; all other old assertions are unchanged. The receipt suite explicitly
requires 503 for recognized cas-v2 when either required flag is disabled.

## Wire examples and exact responses

GET reads **current state**, without needing an operation ID. It does not look up
a receipt, even if an operation header is present. Reissuing the same PUT is the
reconciliation operation; there is no receipt lookup endpoint.

```http
GET /api/app-state?key=milestones HTTP/1.1
Authorization: Bearer <private-integration-token>
X-PA-Expected-Principal: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
X-PA-State-Protocol: cas-v2
```

```http
HTTP/1.1 200 OK
Cache-Control: no-store
X-PA-Principal: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
X-PA-State-Protocol: cas-v2
ETag: "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

{"key":"milestones","value":[],"updated_at":"2026-09-17T00:00:00Z","state_revision":"cccccccc-cccc-4ccc-8ccc-cccccccccccc"}
```

An absent row returns 200 with no ETag and this body:
`{"key":"milestones","value":null,"updated_at":null,"state_revision":null}`.
GET has no operation ID/replayed response fields or operation response header.

```http
PUT /api/app-state?key=milestones HTTP/1.1
Authorization: Bearer <private-integration-token>
Content-Type: application/json
X-PA-Expected-Principal: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
X-PA-State-Protocol: cas-v2
X-PA-Operation-ID: eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee
If-Match: "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

{"value":[{"id":"example","done":true}]}
```

```http
HTTP/1.1 200 OK
Cache-Control: no-store
X-PA-Principal: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa
X-PA-State-Protocol: cas-v2
X-PA-Operation-ID: eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee
ETag: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"

{"key":"milestones","value":[{"id":"example","done":true}],"updated_at":"2026-09-17T00:01:00Z","state_revision":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","operation_id":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","replayed":false}
```

For create-only, replace If-Match with `If-None-Match: *`, use a fresh operation
ID and the desired value. Success is also 200. The API calls exactly one
service-role RPC `public.app_state_apply_operation` with these named arguments:

```json
{"p_user_id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","p_key":"milestones","p_operation_id":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","p_expected_revision":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","p_create_only":false,"p_value":[{"id":"example","done":true}]}
```

For create-only, `p_expected_revision` is SQL NULL and `p_create_only` is true.
The server never generates a revision; the existing trigger rotates it.

The RPC returns a JSON object with `outcome`, boolean `replayed`, and `state`.
An applied `state` is the stored full row; the route projects only key, value,
updated_at and state_revision. Conflict state is null. Applied results require a
matching key, a non-null value property, valid timestamp and a canonical UUID revision
that differs from the operation's expected revision. Invalid shapes/outcomes,
missing results, DB errors and rejected RPC promises return fixed 500
`{"error":"internal_error"}`. Diagnostics contain only the fixed stage/code,
never database messages, request content, user IDs or tokens. **A 500 after commit
means unknown result, not rollback.** Retry the same operation to reconcile it.

| Outcome | HTTP | Exact body |
| --- | --- | --- |
| Applied/replayed | 200 | State DTO above plus `operation_id` and boolean `replayed` |
| State conflict | 412 | `{"error":"state_conflict","operation_id":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","replayed":false}` (true on replay) |
| Same ID, changed request | 409 | `{"error":"operation_changed"}` |
| Internal failure | 500 | `{"error":"internal_error"}` |

Other admission errors use `{"error":"<code>"}`; auth/principal errors retain
401 `unauthorized`, 400 `invalid_principal`, 409 `principal_changed` and invalid
keys retain 400 `invalid_key`. Errors expose no principal, revision, state,
ETag, protocol header or operation header. Only the 412 body echoes the validated
operation ID and replay flag. All responses, including OPTIONS and errors,
carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

## Historical replay and permanent conflicts

A stable operation identity is scoped by `(user_id, key, operation_id)`.
Its immutable request stores exactly `create_only`, `expected_revision`, and
`value`. PostgreSQL JSONB equality handles object key order; array order and
value differences remain significant. No caller hash or timestamp is trusted.
Changing the condition or value while reusing an ID returns 409 and writes
nothing, even if that ID originally recorded a conflict.

If A applies, B subsequently applies, then A is retried, the response is A's
original value/timestamp/revision with `replayed:true`. Current database state
remains B. **A receipt is a historical operation result, not a current-state
snapshot.** Clients must make a fresh GET and a new conditional operation for the
next edit. The replay ETag belongs to A's historical result; it grants no
unconditional overwrite permission. Using it against B returns a state conflict.
An operation should remain unchanged while its result is unknown.

State conflicts are recorded too. A create conflict stays a conflict after the
row is deleted; an update conflict stays a conflict if the row is later created
or changed. Retrying that ID can never become a write. After reconciling a
conflict, a fresh read and explicit new operation ID are needed for another edit.

## Database transaction and privileges

The revision migration must precede
`20260917050000_app_state_operation_receipts.sql`. The new migration retains
existing app_state ownership, policies, RLS and grants. It enables RLS with no
user policies on the new receipt table, revokes table access from PUBLIC,
anon, authenticated and service_role, and grants only service_role execute on
the RPC. The RPC is SECURITY DEFINER with `search_path=pg_catalog`, qualified
objects and SQL argument/null/key/condition validation. Verified HTTP auth is
the user authority; possession of service-role credentials is a privileged trust
boundary, not an end-user credential.

A transaction advisory lock serializes the same operation before receipt lookup.
Its hash only determines locking, never identity; collisions serialize unrelated
operations harmlessly. At the normal READ COMMITTED isolation level a waiter
sees the committed receipt. More restrictive isolation can raise a serialization
error; it must be retried with the same ID, never treated as a successful write.
Different operations compete through the state UPDATE revision predicate or
INSERT `ON CONFLICT (user_id,key) DO NOTHING`. Only that targeted unique collision
or zero updated rows produces a recorded state conflict. Other failures abort.
Applied state and receipt insertion share one transaction, including trigger
revision rotation. Receipt insertion failure rolls back both. No catch-all
exception handler converts failures to conflict.

Receipt UPDATEs are rejected by an immutable guard. Direct DELETE/TRUNCATE is
blocked by table privileges for application roles. There is deliberately no
DELETE trigger so `auth.users` deletion can cascade receipt removal; existing
app_state FK requirements still apply to account deletion. Database owners are
trusted administrators. No cleanup or TTL is introduced. Migration replay
preserves all rows, receipts, revisions and intended receipt grants; it does not
alter global roles or existing app_state security.

## CORS

Preflight remains unauthenticated and flag-independent. If requested headers
include `X-PA-Operation-ID`, allow headers are:

```text
Content-Type, Authorization, X-PA-Expected-Principal, X-PA-State-Protocol, If-Match, If-None-Match, X-PA-Operation-ID
```

Otherwise existing legacy/cas-v1 preflight headers stay unchanged. OPTIONS varies
on `Access-Control-Request-Headers`. Successful cas-v2 PUT exposes
`X-PA-Principal, ETag, X-PA-State-Protocol, X-PA-Operation-ID`; GET exposes the
first three. Origin remains `*`; no response enables credentials.

## Readiness, rollout and retained-schema rollback

Before enabling cas-v2:

1. Complete independent review of this change and actual Node 22/24 CI checks,
   including the real PostgreSQL 17 suite. Prior cas-v1 review does not cover
   this implementation.
2. Establish receipt storage budgets, expected operations/day, payload/result
   sizes, index/WAL/backup growth, quotas, monitoring and capacity headroom.
   This correctness slice retains full request and full result, indefinitely.
   There is no TTL: deleting receipts destroys stable retry history and can
   change an earlier operation's meaning. Any future retention/compaction needs
   a separately specified protocol that preserves reconciliation guarantees.
3. Inventory and control legacy writers before claiming general overwrite
   protection. Legacy writes remain unconditional but rotate revisions. Receipts
   do not stop them from overwriting state. Gate client adoption on durable
   per-principal outbox design, stable operation IDs, persistence before send,
   unchanged retry payload/condition, account isolation, historical-result
   handling and fresh-read/CAS behavior. No cache import or offline completion
   guarantee is delivered by this server change.
4. Ship application support with receipts OFF. Apply revision migration first,
   then receipt migration transactionally. Verify RPC ownership, fixed search
   path, RLS/ACLs, exact database concurrency/rollback behavior and storage budget.
5. Enable the CAS flag only when its gates pass, then enable receipts when its
   additional gates pass. Both must be on for cas-v2. No deployment occurs in
   this task; the parent owns rollout after the authorized factual gates.

Rollback turns `APP_STATE_OPERATION_RECEIPTS` off first; turn CAS off too if
needed. **Retain receipt rows/table/RPC and the revision column/trigger.** Never
use rollback cleanup, TTL, or receipt deletion. Disabling the API pauses receipt
reconciliation; reenabling it restores the original history. Older application
binaries may not enforce operation-header rejection, so traffic that uses cas-v2
must be stopped/routed to compatible servers before any such binary rollback.

## Verification

```sh
npm test --workspace human-calendar -- __tests__/app-state-operation-receipts.test.js
npm test --workspace human-calendar
PATH="/opt/homebrew/opt/libpq/bin:$PATH" PGHOST=127.0.0.1 PGPORT=55439 PGUSER=osborn \
  node apps/web/scripts/test-app-state-operation-receipts-db.mjs
git diff --check
```

The DB suite uses a random owned local database, explicit safe libpq environment
(no service/host-address override, inherited options or password file), synthetic
auth fixtures, and the real base/revision/receipt migrations. Existing ordinary
roles are reused without alteration. Missing/unsafe shared roles are mapped to
random owned NOLOGIN fixture roles by substituting only role identifiers in the
receipt migration, and removed in finally after dropping the owned database.
There is no remote fallback. CI uses postgres on PostgreSQL 17 in the existing
Node 22/24 matrix. A loopback denial is a blocked DB test, never a pass.

Concurrency tests hold an exclusive app_state table lock and observe every
independent writer waiting on a database lock before release, including the
same-operation advisory-lock waiter. Assertions cover single-revision replay,
changed request rejection, competing updates/creates, permanent conflicts,
historical replay after later writes, two users/both keys, unauthorized roles,
SQL validation, injected receipt-failure rollback, migration replay and unchanged
app_state security. Account deletion behavior is exercised on owned fixtures.
