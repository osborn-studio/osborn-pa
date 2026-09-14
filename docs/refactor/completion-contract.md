# R42.01 Life OS completion database contract

Implementation scope: an additive PostgreSQL primitive, its structural rollback,
and a disposable PostgreSQL regression suite. Existing application APIs, services,
DTO adapters, workers and UI do not call this RPC yet. This ticket does not complete
R42 or authorize new board state writes.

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
never as an API role. Future server callers must derive `p_user`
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

| Error | SQLSTATE | Future HTTP mapping |
| --- | --- | --- |
| `INVALID_COMMAND` | `22023` | 400 |
| Invalid UUID/timestamp at PostgreSQL argument parsing | `22P02` / date-time input errors | 400 |
| `NOT_FOUND` (absent or not owned source) | `P0002` | 404 |
| `IDEMPOTENCY_CONFLICT` (UUID reused for different semantics) | `P0001` | 409 |
| `VERSION_CONFLICT` | `P0001` | 409 |
| `LINK_OWNERSHIP_CONFLICT` | `P0001` | 409, generic message |

These are proposed API mappings, not implemented routes. Unexpected database faults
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
