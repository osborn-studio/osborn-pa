# R42 causal completion v2 — implemented DB primitive; parent verification pending

The additive `20260914070000_life_completion_v2.sql` migration implements causal
completion over the existing ledger. The original `20260914060000` migration and
its rollback are unchanged. This work does not activate UI/API callers, run a
production migration, or provide browser/production acceptance evidence.

This hardening adds prerequisite rejection and a structural rollback protocol after
independent review. Regression tests were authored before implementation changes.
The implementation worktree cannot connect to PostgreSQL; the parent must verify
both the pre-fix RED failure and the final SQL behavior. Earlier stub RED evidence
does not prove these new regressions.

## Implemented RPC contract

```sql
public.life_complete_command_v2(
  p_user uuid,
  p_source text,
  p_source_id uuid,
  p_done boolean,
  p_event_uuid uuid,
  p_expected_updated_at timestamptz,
  p_predecessor_uuid uuid,
  p_apply_links boolean
) returns jsonb
```

All eight arguments are required; there are no defaults. Every new v2 command must
supply exactly one non-null precondition: the exact source timestamp or a predecessor
UUID. A command cannot name itself as predecessor. Invalid source, identity, booleans,
non-finite timestamp, both/neither preconditions, and self predecessor produce
`INVALID_COMMAND`. Keep PostgreSQL timestamp precision; do not use JavaScript Date.

After the global protocol lock described below, use v1's source authorization and
per-user advisory transaction lock
`hashtextextended('life_complete:' || p_user::text, 0)`, incident-link locking, and
ordered goal-then-event row locks. Check source ownership before consulting receipts.
The timestamp/predecessor precondition concerns the source; linked targets retain
v1's direct, one-hop, owned-row semantics, including duplicate links, disabled-link
ownership checks, and independent completion with `p_apply_links=false`.

The existing `(user_id,event_uuid)` ledger key spans both protocol versions. Preserve
v1 request JSON, epoch timestamp normalization, SHA-256 hashes, results, and replay
behavior byte-for-byte. V1 may still omit its timestamp. Reusing a UUID across v1/v2
is `IDEMPOTENCY_CONFLICT` in either direction.

The v2 fingerprint is the SHA-256 of the canonical JSONB request text (UTF-8), with
this immutable request shape:

```text
{version: 2, user, source, source_id, done, apply_links,
 expected_updated_at: <supplied timestamp as epoch, or null>,
 predecessor_uuid: <supplied UUID, or null>}
```

Never replace the supplied timestamp with a resolved timestamp in the fingerprint.
Compare both hash and request JSON. After source/historical-target ownership checks,
a matching replay returns the original stored result before checking current tokens
or resolving its predecessor. Changed payloads conflict even when the replacement
predecessor is absent or the timestamp is stale. Equivalent timestamp instants with
different offsets remain the same payload.

A new predecessor-based command must resolve a committed receipt belonging to the
same user in `life_completion_commands`. Missing and foreign receipts both return
exactly `PREDECESSOR_UNKNOWN`. An owned receipt that omits the source from its correct
`goals` or `events` array returns `PREDECESSOR_MISMATCH`; a UUID in the other array
is insufficient. Disabled or non-direct targets cannot anchor successors unless
they actually appear in that receipt. V1 receipts may anchor v2 commands.

After locking, the current source must match **both** the predecessor's frozen source
`updated_at` and `completion_event_uuid = p_predecessor_uuid`. Either mismatch returns
`VERSION_CONFLICT`. A metadata edit invalidates the predecessor even if it retains
the completion UUID. Another completion invalidates it even if `done` is unchanged.
Every rejection leaves all canonical rows, links, and receipts unchanged.

Result version 2 keeps v1's exact completion-only fields and arrays and adds
`predecessor_uuid` (nullable) and `resolved_expected_updated_at` (non-null timestamp).
The latter is the supplied timestamp or the predecessor's frozen source timestamp.
Freeze all result fields; never rebuild retries from current rows or links. Preserve
work-state recovery, scheduling/archive/notes metadata, and link flags.

Source deletion continues to cascade that source's receipts. A successor whose own
source survives and whose frozen targets exclude the deleted parent can still replay
without its predecessor. A new command using the now-deleted predecessor returns
`PREDECESSOR_UNKNOWN`. Missing replay sources remain `NOT_FOUND`; removed or reassigned
historical targets remain `LINK_OWNERSHIP_CONFLICT`. This adds no deletion tombstones.

## Core, privileges and timestamp behavior

The migration uses the single existing ledger with `request.version` 1 or 2; it
adds no columns, ledger, or predecessor foreign key. The v1 wrapper retains its
original seven arguments and the two defaults (`NULL` timestamp, `true` links).
Both wrappers invoke this exact internal signature with nine explicit arguments:

```sql
public.life_complete_command_core(
  integer, uuid, text, uuid, boolean, uuid, timestamptz, uuid, boolean
) returns jsonb
-- protocol integer first, then the eight v2 arguments; no defaults
```

The core is `SECURITY INVOKER`, with empty search path and UTC, and validates the
protocol and all inputs itself. EXECUTE is revoked from PUBLIC, anon, authenticated
and service_role. Both public wrappers are `SECURITY DEFINER` with empty search path
and UTC; only service_role has an application EXECUTE grant. All three functions
are explicitly owned by the trusted migration administrator (`CURRENT_USER` when
installing), never an API role. The privileged wrappers supply protocol 1 or 2.
There are no alternate overloads. Reapply changes functions/ACLs, never records.

Before replacing functions, a transaction-atomic `DO` guard requires the four
v1 tables (`goals`, `calendar_events`, `goal_event_links`, `life_completion_commands`),
the exact v1 RPC signature returning JSONB, and both timestamp functions returning
`trigger`. It checks goal provenance text/UUID columns, event completion UUID,
both `updated_at` types, the ledger's user/event UUIDs and request/hash/result types,
and its nondeferrable composite primary key in `(user_id,event_uuid)` order.
Both `zz_life_completion_updated_at` triggers must be enabled for origin or always
(`O`/`A`), noninternal, bound to `life_completion_updated_at()`, and exactly
BEFORE UPDATE ROW (`tgtype=19`), without arguments, UPDATE OF restrictions or WHEN
conditions. Missing or incompatible prerequisites raise `R42_V2_PREREQUISITE`;
the transaction restores all pre-attempt functions and data. Missing infrastructure
is never recreated. Table locks stabilize checked table/trigger definitions through
commit. This is a scoped prerequisite check, not an exhaustive schema compatibility
audit: it does not certify every column, constraint, policy, function body or
historical row, or cover administrators concurrently changing function definitions.

Source fact: [`0009-local-first-canonical.sql:160–172`](../../apps/web/scripts/migrations/0009-local-first-canonical.sql)
defines `set_updated_at_now()` with unconditional `NEW.updated_at := now()` and
installs it on goals and calendar events. UPDATE timestamps were already server-owned
in v1: supplied past **and future** timestamps were ignored. V2 retains that rule;
it does not preserve arbitrary client future timestamps. The monotonic floor below
uses **OLD**, never the client-supplied NEW value. It does not rewrite existing rows.

The existing shared `life_completion_updated_at()` trigger function now assigns
`greatest(clock_timestamp(), OLD.updated_at + interval '1 microsecond')` on **every**
UPDATE. Its existing `zz_life_completion_updated_at` triggers retain their names
and identities on both tables. They still run after the original `set_updated_at`
BEFORE UPDATE triggers. Thus legacy metadata writers, two writes in one transaction,
and a transaction started before an intervening completion all advance the token.
The trigger changes only `NEW.updated_at`; metadata writers preserve completion
UUIDs and every field they did not update. Completion-specific behavior is retained.

PostgreSQL identifies functions by input argument types; replacement retains owner
and ACL unless explicitly changed. Defaults affect call resolution, so v2/core have
none and the original v1 defaults remain. The implementation explicitly restores
ownership and revokes default PUBLIC execution before granting wrapper access.
See [PostgreSQL 17 CREATE FUNCTION](https://www.postgresql.org/docs/17/sql-createfunction.html).
Same-kind triggers fire in name order, which grounds the retained `set_updated_at`
then `zz_life_completion_updated_at` sequence.
See [PostgreSQL 17 trigger behavior](https://www.postgresql.org/docs/17/trigger-definition.html).

## Scoped rollback

The reserved global advisory protocol key is the **two-int** pair
`(1380012594, 2)`. PostgreSQL's two-int namespace is disjoint from the existing
bigint per-user key. At its very first executable statement, the shared core takes
`pg_advisory_xact_lock_shared(1380012594,2)` for both protocols. Migration and rollback
take `pg_advisory_xact_lock(1380012594,2)` exclusively before DDL or table locks.
The order is global protocol, per-user, incident links, goals, then calendar events;
row ordering and all v1 ownership rules remain unchanged. Locks last until the
calling transaction ends, including after the RPC returns.

The additive v2 rollback never invokes the destructive v1 rollback. After draining
active core transactions through the exclusive global lock, it takes ACCESS
EXCLUSIVE locks on goals, calendar_events, goal_event_links and the ledger. It
refuses if **either** request or result has version 2 in any retained receipt.
It also refuses if a surviving goal/event has a non-null completion UUID without
a receipt for that same user and UUID. This conservative provenance rule can
refuse even v1-only writes after their receipt's source was deleted.

An already compiled v2 call may be waiting for the shared lock while rollback
succeeds. Shared locking alone does not stop that cached invocation from resuming.
Immediately after taking the shared lock, protocol 2 queries `pg_catalog.pg_proc`
using a newly resolved `to_regprocedure` identity for the v2 entrypoint. If rollback
removed it, the call raises `TEMPORARILY_UNAVAILABLE` / SQLSTATE `55000` before
per-user locks, canonical row access or receipt writes. A call parsed only after
DROP can instead fail normal PostgreSQL function resolution; the 55000 guarantee
concerns the compiled, queued call. This uses no activity-query-text heuristic,
sleep synchronization, extra ledger columns or durable record of all historical use.

When those guards pass, rollback restores the **verbatim original v1 function
body, signature/defaults, trusted ownership and service_role-only grants**, and the
original completion-only timestamp trigger function. It drops the v2 wrapper and
core. Existing v1 hashes/results, ledger, provenance columns and triggers survive.
No receipt or canonical row is deleted or rewritten. The v1-only regression checks
exact original function definitions/ACLs/owners and unchanged records, then replay.

This is a retained-receipt/unresolved-provenance guard, **not** detection of all-ever-v2
usage after user deletion. If deletion removes both receipts and provenance, that
history cannot be inferred. After new writes, application rollback normally retains
the schema and disables callers; do not use destructive v1 rollback as an escape.

The existing HTTP API remains v1; it accepts no predecessor and validates version-1
receipts. API integration/version negotiation is subsequent work, not activated here.

## Executable regressions and evidence

Only these four files change in this hardening: the v2 migration, its rollback,
`apps/web/scripts/test-life-completion-v2-db.mjs`, and this document. Original v1 SQL,
the old v1 harness, CI, foundation runner, application code and production remain
outside this change. All existing 28 v2 harness groups and their assertions remain;
the historical-target ownership title now correctly says the calls exercise v2's
inherited v1 rules (`run()` already defaults to version 2).

New regressions execute each prerequisite corruption separately inside a transaction
before the first v2 upgrade, starting with a **missing goal completion trigger**.
They assert `R42_V2_PREREQUISITE`, restoration of function definitions/ACLs/owners,
columns/constraints/triggers, unchanged rows and receipts, and no v2 installation.
The internal-trigger fixture changes only its synthetic database's catalog flag and
must roll back too. O and A enabled modes receive positive upgrade coverage.
Explicit old-v1 and upgraded-v2 UPDATE tests supply past/future timestamps on both
goals and events; v1 equals server `now()`, while v2 also advances strictly across
two writes within the same transaction. Existing metadata/intervening-completion
regressions remain intact.

Two new session tests exercise structural rollback:

- A holder acquires the exclusive protocol lock; a v2 call on each source type
  starts and is observed in `pg_locks` waiting for that exact shared key. The holder
  executes the actual v1-only rollback, including DROP FUNCTION, then commits.
  The queued call must fail with 55000, leave the entire canonical/receipt snapshot
  unchanged, and allow the same UUID to succeed through restored v1. Reinstall v2
  afterward. No retained-v2 fixture is erased to make rollback pass.
- A v2 RPC returns inside an uncommitted transaction. Its shared lock is observed;
  rollback must wait for the exclusive key before requesting table locks. Once the
  active transaction commits, rollback must refuse its retained v2 receipt. Both
  linked source/target provenance and exact receipt/replay remain intact.

These tests use the existing psql sessions helper, backend PIDs and exact
`pg_locks` namespace/mode/granted fields. They do not inspect activity query text or
use sleeps. Barrier polling has an 8-second deadline, SQL statement/lock timeouts
are 15/10 seconds, and session markers have a 20-second deadline. Error handlers
attach immediately; finally blocks release/close sessions and the suite kills
remaining clients before dropping its own random database. If this PostgreSQL
version's function-drop locking prevents the queued-call choreography, the test
must report that observed failure; no passing race result is claimed without it.
The session tests currently use PostgreSQL's default READ COMMITTED isolation;
they do not establish an exhaustive isolation-level or concurrent-administrator
DDL compatibility matrix.

The parent must run these three independent real SQL suites against its disposable
PostgreSQL service (supported Node 22/24 runtimes), retaining logs and exit status:

```sh
PA_TEST_COMPLETION_V2= node apps/web/scripts/test-life-completion-db.mjs
PA_TEST_COMPLETION_V2=1 node apps/web/scripts/test-life-completion-db.mjs
node apps/web/scripts/test-life-completion-v2-db.mjs
```

For RED, run the **new test file with the pre-fix v2 migration**, preserving the
original v1 migration and all assertions. The first missing-trigger rejection must
fail because that migration accepts the broken prerequisite. Then restore the fixed
migration and run default v1, upgraded v1 and v2 suites. Earlier stub RED and static
checks do not substitute for this evidence.

Both harnesses use only `127.0.0.1:55439`, reject alternate host/port and arguments,
use `PGUSER` or the OS username, strip inherited PG/application connection variables,
and disable password files and `.psqlrc`. They read no dotenv/service files.
The v2 harness creates only a random UTF-8 template0 database, synthetic auth
roles/users and the unrelated `saved_urls` prerequisite, then executes real
0009/0011/0025/v1 SQL. It drops only that random database on exit.

Child verification on Node 26.5.0: Node syntax and source-invariant checks plus
`git diff --check` passed. Source checks confirm verbatim original v1 rollback bodies,
unchanged v1 request/hash/result construction, all 28 existing groups, and exactly
the four allowed changed paths. The existing `life-completion-command.test.js` unit
suite passed all 91 tests; it does not execute these SQL functions. The v2 harness
was invoked before implementation, and all three DB suites were invoked after it.
Every DB invocation failed at the initial local TCP connection with `Operation not
permitted`, before creating a database or executing an assertion. The child cannot
supply a PostgreSQL pass, real RED, or successful function-drop concurrency result.
Parent execution on supported runtimes is required; no connection guards or
assertions were weakened to bypass that boundary.


## Transaction isolation of migration and rollback

Both scripts explicitly SET TRANSACTION ISOLATION LEVEL READ COMMITTED immediately after BEGIN, before any query or protocol-lock wait. This ensures retained-receipt guards see a v2 commit that completes while rollback is waiting, regardless of the operator's default isolation. Execute each script as its own transaction. If embedded in an already-used REPEATABLE READ/SERIALIZABLE transaction, PostgreSQL rejects the SET before any migration mutation; an already-used READ COMMITTED harness transaction remains supported.

Fable's stale rollback snapshot hypothesis was reproduced on actual PostgreSQL17.10 before this fix. Its separate predicted core catalog bypass was not reproduced: a queued REPEATABLE READ caller that had already read pg_proc still rejected with 55000 after rollback. That choreography is now retained in the event-source regression; the core was not expanded based on an unconfirmed hypothesis. Tests cover top-level scripts with all three operator defaults, nested higher-isolation refusal, and an active v2 writer against an RR-default rollback connection. Parent final tests and review evidence remain required.


## Parent execution evidence — 2026-09-14

Runtime/migration source `0ced0a28627a81047b82cfc6b61768c4b79f1f52` passed actual parent osstack Node22 and actual Node24.21.0 PostgreSQL gates: original v1 18 groups, upgraded v1 18 groups, v2 94 groups. Missing-trigger and isolation corrections each have meaningful real database RED evidence. The restored local public schema now contains synthetic v2 receipts: apply/reapply preserve all record hashes and old v1 receipts, and structural rollback correctly refuses without changing data. No production SQL was applied.

Fable5.1 completed the preceding code audits and identified the nondefault-isolation defect. The final five-line transaction-isolation correction has been independently tested by the parent, but its requested Fable closure returned a session-limit error (reported reset11am America/Los_Angeles). **Final Fable closure is unavailable, not PASS.** The separate pg_proc-cache bypass prediction was not reproduced; the exact RR catalog-read scenario is retained in the passing test suite. See [sanitized evidence](evidence/completion-v2-db.json). This evidence does not complete UI/API/legacy writer cutover or authorize enabling production writers.


## Fable source audit closure — 2026-09-15 UTC

Actual `claude-fable-5-1` returned **PASS** for runtime `0ced0a28627a81047b82cfc6b61768c4b79f1f52` within the bounded scope. Earlier pending/conditional notes above are historical and superseded for this source audit only. See [full review and host closure](evidence/completion-v2-fable-review.json).

Fresh final-source restored-local-schema apply / correctly refused used-v2 rollback / reapply and native Chromium + GoTrue + Next + PostgreSQL 11 groups / 20 HTTP command requests passed. Local synthetic data only. This closes the previous stale-prompt integration condition, not production migration or UI activation gates.
