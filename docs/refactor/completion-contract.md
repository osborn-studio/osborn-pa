# R42.01–R42.02 Life OS completion contract

R42.01 adds the PostgreSQL primitive, structural rollback, and disposable database
regression suite. R42.02 adds the dark-by-default `POST /api/life/completion` server
boundary described below. Existing APIs, DTO adapters, workers and UI retain their
legacy completion paths. These tickets do not complete R42 or wire new board writes.

The approved plan §2.1, §5.2 and §11 governs this contract. Source inspection included
`canonical-goals.js`, `canonical-schedule.js`, `completion-sync.js`, and migrations
0009, 0011 and 0025. Goals and calendar events keep their existing UUID identities
and separate tables. The current services write the source and then sync links in
separate requests; that existing behavior remains until a later integration ticket.

## RPC

```sql
public.life_complete_command(
  p_user uuid,
  p_source text, -- 'goal' | 'event'
  p_source_id uuid,
  p_done boolean,
  p_event_uuid uuid,
  p_expected_updated_at timestamptz default null,
  p_apply_links boolean default true
) returns jsonb
```

Only `service_role` receives EXECUTE (the trusted PostgreSQL owner retains its
administrative privileges). The function is owned by the trusted migration
administrator (`CURRENT_USER`, normally `postgres` on Supabase), SECURITY DEFINER,
with an empty search path and UTC output. Apply migrations as that administrator,
never as an API role. Server callers must derive `p_user`
from authenticated identity, never from an untrusted payload. This RPC is not a
browser authorization boundary by itself.

New callers must supply the exact source `updated_at` string returned by the server,
including its microseconds. Legacy callers may omit it during migration. Do not
round-trip the token through JavaScript `Date`, which loses PostgreSQL precision.
The precondition covers the source; enabled linked targets are intentionally updated
to the requested completion state after locking. A reopen is a new command and UUID,
not a reversal of an old receipt. A replay uses the original UUID and all original
parameters, including the original precondition.

The result is a stored completion-only snapshot:

```text
{
  version: 1, event_uuid, source, source_id, done, apply_links,
  goals: [{id, done, status, done_at, previous_work_status, reopened_from,
           updated_at, completion_event_uuid}],
  events: [{id, done, status, updated_at, completion_event_uuid}]
}
```

Arrays are deduplicated and ordered by UUID. They include the source and only the
enabled direct targets, never transitive nodes. No titles, notes, horizons, dates or
archive metadata are copied into the receipt.

| Error | SQLSTATE | HTTP mapping |
| --- | --- | --- |
| `INVALID_COMMAND` | `22023` | 400 |
| Invalid UUID/timestamp at PostgreSQL argument parsing | `22P02` / date-time input errors | 400 |
| `NOT_FOUND` (absent or not owned source) | `P0002` | 404 |
| `IDEMPOTENCY_CONFLICT` (UUID reused for different semantics) | `P0001` | 409 |
| `VERSION_CONFLICT` | `P0001` | 409 |
| `LINK_OWNERSHIP_CONFLICT` | `P0001` | 409, generic message |

R42.02 implements these mappings with sanitized messages. Unexpected database faults
abort the statement/transaction; no receipt or partial completion is committed.

## Completion and linking

| Goal state before command | Complete | Reopen |
| --- | --- | --- |
| Any non-`done` status, including `blocked` with `done=true` | Preserve exact status in `previous_work_status`, emit compatibility `status=done` | Retain available status and save it as previous work state |
| `status=done` with known previous state | Retain previous state on repeated completion | Restore previous state |
| `status=done` with no known previous state | Keep previous state unknown | Set `todo`, record `reopened_from=legacy_done_unknown` |

Completion uses `done=true` and sets `done_at` if needed; repeated completion preserves
an available completion timestamp. Reopen clears `done_at`. Legacy-origin evidence
is retained through later commands. Existing status values are not globally rewritten
or restricted to a new five-value CHECK. Event compatibility remains `done` on complete
and `scheduled` on reopen. Event dates and goal horizon/archive fields are unchanged.

`p_apply_links=true` retains the old one-hop behavior: goal → its enabled events, or
event → its enabled goals. Multiple link types to the same target update it once;
a false link is not traversed, even though another true link to that same target can
enable the update. Targets' other links are not traversed. No existing link flag is
reset. `p_apply_links=false` touches only the source and does not inspect links; a
replay still verifies ownership of the originally affected rows.

All incident links are checked when links are applied, including disabled links.
A mismatched link owner or endpoint owner rejects the whole command with a generic
error; no foreign row contents or identifiers are returned. New composite foreign
keys `(user_id, goal_id)` and `(user_id, event_id)` prevent new corrupt links. They
are initially NOT VALID so pre-existing corruption does not force data repair in
this additive migration. It remains visible to a separate authorized audit. This
uses PostgreSQL's documented [NOT VALID constraint semantics](https://www.postgresql.org/docs/17/sql-altertable.html).

## Transactions, replay and ownership

1. Validate typed inputs and acquire a transaction-scoped advisory lock for the user
   (`hashtextextended('life_complete:' || user_uuid, 0)`).
2. Check source ownership before consulting receipts. Idempotency is keyed by
   `(user_id, event_uuid)`, across both source kinds and all source IDs. SHA-256 of a
   versioned canonical JSON request includes source, ID, done, link mode and expected
   timestamp (normalized to epoch); exact JSON equality is also checked.
3. For a new command, lock incident links by UUID and collect only direct enabled
   targets. Lock all affected goals by UUID, then all affected events by UUID, with
   owner predicates. Recheck source and target ownership after locking.
4. On replay, lock and check the original target IDs instead of rediscovering links.
   Return the original result before checking its now-old precondition. There are
   no UPDATEs, timestamp changes or ledger writes on replay, even after a later
   reopen. Removed/reassigned historical targets produce a generic ownership
   conflict instead of exposing a saved target snapshot; a missing source is 404.
5. For a new command, check the optional source precondition, update all targets,
   and insert the receipt in the same transaction.

The RPC assumes normal READ COMMITTED service calls. A higher-isolation transaction
may raise PostgreSQL serialization errors; retry the whole transaction with the same
UUID and payload. Locks persist until the enclosing transaction ends. Commands for
the same user serialize even when they start from opposite ends of a link.

The existing `set_updated_at` trigger uses transaction-start `now()`. The additive
`zz_life_completion_updated_at` trigger follows it and advances the timestamp to at
least the old timestamp plus one microsecond for a changed completion UUID. This
also handles multiple commands inside one transaction. PostgreSQL specifies
[alphabetical ordering for triggers of the same kind](https://www.postgresql.org/docs/17/trigger-definition.html).
It does not change the timestamp behavior of existing non-command writes.

The ledger's generated source-specific foreign keys enforce source ownership, its
user references `auth.users`, and RLS selects by `user_id=auth.uid()`. Direct ledger
access is revoked from PUBLIC, anon, authenticated and service_role; only the
SECURITY DEFINER function writes/reads it in normal use. The RLS test temporarily
grants SELECT inside a rolled-back test transaction to prove the owner predicate.
There is no public receipt-reading API. Source deletion cascades its receipts;
replay after deletion returns NOT_FOUND. This is not a deletion tombstone protocol.

Per-user serialization protects calls to this RPC. Existing APIs and workers still
write directly and do not take its advisory lock. Row/FK locks protect affected
rows, but this ticket does not claim that all old application workflows have atomic
completion. Concurrent link additions after discovery belong to a later command;
link rows already discovered are locked against changes for this command.

## Migration, rollback and remaining rollout

Apply after the actual 0009 UUID schema, 0011 goal/event ownership and 0025 link
ownership (Supabase migration `20260802100000_life_os_ownership.sql`). The test loads
these scripts directly; only synthetic `auth.users`, `auth.uid()` and the unrelated
`saved_urls` prerequisite are bootstrapped. No application environment is loaded.

The migration adds provenance columns, unique owner/ID indexes, link ownership
constraints, the ledger, RPC and timestamp trigger. It performs no data backfill.
Index/constraint DDL requires staging lock-duration assessment before production.
Repeated migration application preserves rows, receipt hashes and link flags.

The rollback lives at `supabase/rollbacks/20260914060000_life_completion_commands.sql`.
It locks the affected tables and refuses structural rollback if any receipts or
provenance exist. Empty-use rollback drops only this migration's objects. After
use, disable future callers and retain the schema and receipts; do not erase recovery
state to achieve an application rollback.

Remaining work requires separate tickets: audit/repair historical corrupt links and
validate the new FKs; wire every completion entrypoint (canonical APIs, legacy shims,
commands and workers); preserve UUIDs through retries/lost responses; carry precise
preconditions; map compatibility DTOs and errors; expose linked-target previews and
independent completion; test authenticated APIs, real browsers and workers together;
add this suite to CI; rehearse staging migration/restore/version rollback; then perform
a controlled rollout. None of these are implemented or validated by R42.01.

## Tests and actual evidence

Run against the shared disposable PostgreSQL 17 service:

```sh
node apps/web/scripts/test-life-completion-db.mjs
```

The script hard-codes that address, rejects alternative host/port or arguments,
and follows the shared harness role convention: use `PGUSER` when set, otherwise
libpq's OS username default. For the CI service, set `PGUSER=postgres`; a local
initdb service can instead use its existing bootstrap role. There is no requirement
to create an extra role named `postgres`. Migration ownership and regression
assertions use the connected migration administrator too.
The script removes libpq/application connection variables from subprocesses, disables
password-file use and `.psqlrc`, creates a random template0 UTF-8 database and drops
only that database in `finally`. It needs a local test superuser for role/auth fixture
setup. It never reads `.env` or uses application DATABASE_URL or production secrets.

The suite asserts goal/event true and false links, one-to-many and duplicate links,
one-hop boundaries, independent completion, two users and pre-existing corrupt links,
new ownership FKs, double complete/reopen of blocked, available legacy work-state
recovery, unknown legacy done origin, untouched non-completion fields and link flags,
lost-response replay after reopen, semantic UUID mismatch, source/target ownership on
replay, equivalent timestamp zones, optional/stale preconditions, monotonic timestamps,
privileges and RLS, synthetic target/ledger faults, explicit transaction rollback,
migration replay, empty/nonempty rollback, and five 10-way concurrency scenarios.

Actual execution in this isolated coding worktree (2026-09-13):

- `node --check apps/web/scripts/test-life-completion-db.mjs`: passed (available Node
  was v26.5.0; the project/CI baseline remains Node 22).
- Connection-guard checks for alternate PGHOST, PGPORT and unexpected
  arguments: passed before any connection attempt. Whitespace checks on all four
  new files: passed.
- Connection-argument regression probes for unset PGUSER, `postgres`, and a
  synthetic alternative local administrator: passed. These intercept the first
  child-process call and verify host/port, role selection, random database naming
  and removal of application DATABASE_URL. They do not execute SQL and are not
  counted as DB test evidence.
- The database suite was invoked, but PostgreSQL connection setup failed with
  `Operation not permitted` for `127.0.0.1:55439` under the managed sandbox. No database
  fixture or RPC assertion ran, and no concurrency/transaction/RLS result is claimed.
- The previous verifier failed while connecting with a hard-coded `-U postgres`.
  This revision follows the shared test-role convention and removes the migration's
  hard-coded `postgres` ownership dependency. The verifier's role failure cannot be
  confirmed resolved here because the sandbox denies the TCP connection first.
- SQL runtime validity and the full PostgreSQL suite remain unverified. The runner
  must execute the command above with permitted access to the disposable service
  before accepting this candidate. No API, browser, staging or rollout test ran.

## Independent Fable audit resolution
The conditional P1 NULL-link concern is unreachable under actual 0009 DDL:
`sync_completion boolean not null default true`, and goal/event status is also
NOT NULL. The RPC nevertheless uses COALESCE to preserve permissive legacy adapter
semantics on historical nullable schemas; the DB suite now exercises both directions
with a NULL+false duplicate pair under a temporarily relaxed test-only constraint.
No production constraint is relaxed. Ownership transfer is deliberately unsupported
while composite ownership links or completion receipts reference the entity. Normal
service calls use READ COMMITTED. Under higher isolation, retry the entire transaction
with the same UUID on serialization failure or a unique violation specifically on
life_completion_commands(user_id,event_uuid); do not treat arbitrary23505 as retryable.
Migration administrator must own canonical tables or be trusted BYPASSRLS/superuser;
local staging applies as postgres. Existing repository migration transaction convention
is retained; deployment must reconcile schema ledger before retrying a partially
recorded migration, never treat a successful SQL file alone as a release.

## R42.02 server boundary

`POST /api/life/completion` is additive and independent of `LOCAL_FIRST_CANONICAL`.
Every response carries `Cache-Control: no-store`. Identity comes exclusively from
`resolveAuthorizedUser(request)`: verified Supabase session, or the existing private
`INTEGRATION_TOKEN` mapping to `OWNER_USER_ID`. There is no owner fallback. Public
`INBOX_TOKEN` and cron credentials cannot authorize this route. Cookie sessions are
resolved through the existing server auth flow; this route does not introduce a
new bearer-JWT authentication path.

Server environment rollout (no `NEXT_PUBLIC_` switch):

| `LIFE_COMPLETION_COMMANDS` | Activation |
| --- | --- |
| Unset, empty, `off`, or unknown | Disabled |
| `owner` | Authenticated UUID equals valid `OWNER_USER_ID` |
| `allowlist` | Authenticated UUID appears in comma-separated `LIFE_COMPLETION_COMMANDS_ALLOWLIST` |
| `on` | Valid authenticated UUID, only with `NODE_ENV=development` or `test` |

`on` is rejected in production and unknown environments, including for the owner.
Owner/allowlist modes are permitted in production. Missing or invalid identities
never enable any mode; malformed allowlist entries do not grant access. Authentication
runs first: unauthenticated requests receive 401, authenticated disabled/excluded
callers receive generic 404. The latter has the same error body as an absent or
unowned source; no rollout configuration or foreign row identifiers are returned.

The body must be an `application/json` object with exactly these allowed keys:

- `source`: `goal` or `event`.
- `sourceId`: UUID of the canonical source.
- `done`: boolean.
- `eventUuid`: required client-generated UUID, persisted for retries.
- `expectedUpdatedAt`: optional/null, or a valid ISO timestamp with explicit `Z` or
  `±HH:MM` offset and at most six fractional digits. Calendar dates must be valid;
  infinity, timezone-free values and excess precision are rejected. The original
  string is passed to PostgreSQL unchanged, never reserialized through `Date`.
- `applyLinks`: optional boolean, default `true`.

Unknown fields, including `userId`, are rejected. The shared `readBoundedJson`
helper counts actual stream bytes and cancels above 16 KiB before JSON parsing;
content-length cannot bypass the limit. Invalid JSON/schema returns 400 and an
oversized body returns 413.

For an isolated development server configured with `LIFE_COMPLETION_COMMANDS=owner`,
`OWNER_USER_ID` matching its synthetic integration owner, and its existing service-role
configuration, a request has this form (all UUIDs below are synthetic; source fixtures
must exist in the isolated database):

```sh
curl -i http://localhost:3000/api/life/completion \
  -H "Authorization: Bearer ${INTEGRATION_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data '{"source":"goal","sourceId":"33333333-3333-4333-8333-333333333333","done":true,"eventUuid":"44444444-4444-4444-8444-444444444444","expectedUpdatedAt":null,"applyLinks":true}'
```

Use the exact source `updated_at` string for a guarded command. On a lost response,
resubmit the original UUID **and all original parameters**. Do not generate a fresh
UUID or replace the old precondition for a retry. A new semantic command needs a new
UUID. The service makes one `life_complete_command` call through the existing
`getServiceSupabase` singleton (locally named `getSupabaseClient`); it has no direct
table writes, legacy completion calls, state rereads or automatic retry loop.

A 200 body is the RPC receipt itself, with the completion-only shape documented
above. The service validates its envelope, command identifiers, completion fields,
timestamp strings and JSON serializability and rejects unexpected fields. It returns
the original snapshot without adding replay metadata or refreshing current state.
Linked-target ownership, including historical targets on replay, is enforced by the
reviewed RPC, not inferred from the receipt (which intentionally has no `user_id`).

Errors use `{ "error": { "code": "...", "message": "..." } }`. The five named RPC
errors map to 400/404/409 as above. Known availability faults (including connection,
serialization/deadlock, timeout, and missing RPC schema-cache errors) and unavailable
service configuration map to 503 `TEMPORARILY_UNAVAILABLE`; unknown failures and
invalid receipts map to 500 `INTERNAL_ERROR`. SQL details, hints, configuration values
and raw exception messages are never returned. No error triggers a second write.

R42.02 runtime verification:

```sh
npm test --workspace apps/web -- --run __tests__/life-completion.test.js
```

These tests invoke the actual route and service using Web `Request`/`Response` and
injected auth/RPC mocks. Auth-specific cases also execute the existing resolver with
an injected session provider. They cover identity and rollout, exact RPC arguments,
stream limits, malformed commands, receipt validation, unchanged microseconds,
stable retry UUIDs, original-snapshot forwarding, and sanitized failures. Mock receipt
replay is evidence of boundary forwarding only, not database idempotency or transaction
proof. Real HTTP against isolated Supabase and the actual reviewed RPC is a separate
parent osstack verification and was not run for R42.02 in this worktree.

Executed in this worktree: the completion suite plus existing multi-tenant auth,
integration auth, service-client and completion-sync suites passed (125 tests across
five suites). `node --check` passed for all four new JavaScript files. No full Next
build or real HTTP/PostgreSQL verification is claimed by these checks.

Client outbox/persistent retry identity, legacy API/UI/worker wiring, DTO integration,
and coordinated rollout remain pending. This route alone does not make existing
completion entrypoints atomic.
