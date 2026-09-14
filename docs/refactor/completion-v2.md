# R42 causal completion v2 — implemented DB primitive; parent verification pending

The additive `20260914070000_life_completion_v2.sql` migration implements causal
completion over the existing ledger. The original `20260914060000` migration and
its rollback are unchanged. This work does not activate UI/API callers, run a
production migration, or provide browser/production acceptance evidence.

The separate TEST-FIRST prerequisite was verified by reading the parent's
`research/refactor-execution-2026-09-13/evidence/R42-completion-v2-real-red.json`
and adjacent `.log`: actual disposable PostgreSQL passed scaffold, preexisting-v1
parity, v1-only rollback and wrapper ACL checks, then the first valid v2 root failed
with `R42_V2_NOT_IMPLEMENTED` on Node 22.22.1. That is evidence for the former stub,
not a passing result for this implementation.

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

Use v1's source authorization, per-user advisory transaction lock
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

The additive v2 rollback never invokes the destructive v1 rollback. It takes ACCESS
EXCLUSIVE locks on goals, calendar_events, goal_event_links and the existing ledger,
then refuses if **either** request or result has version 2 in any retained receipt.
It also refuses if any surviving goal/event has a non-null completion UUID without
a ledger entry for that same user and UUID. This conservative provenance rule can
refuse even v1-only writes after their receipt's source was deleted.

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

The parent must run these three independent suites against its disposable
PostgreSQL 17 service, **once under Node 22 and once under Node 24**, retaining each
full log and exit status. Select the local administrator via `PGUSER` if needed;
otherwise the harness uses the OS username. Do not supply application credentials.

```sh
node --version
PGHOST=127.0.0.1 PGPORT=55439 PA_TEST_COMPLETION_V2= node apps/web/scripts/test-life-completion-db.mjs
PGHOST=127.0.0.1 PGPORT=55439 PA_TEST_COMPLETION_V2=1 node apps/web/scripts/test-life-completion-db.mjs
PGHOST=127.0.0.1 PGPORT=55439 node apps/web/scripts/test-life-completion-v2-db.mjs
```

The existing `knowledge-reader.yml` Node 22/24 matrix now runs all three suites with
two additive steps after the old default-v1 step. All old stages, service settings
and guards remain. `scripts/verify-knowledge-foundation.mjs` likewise adds upgraded-v1
and v2 stages; only each v1 stage's test-mode variable is pinned so an inherited
opt-in cannot silently replace default-v1 coverage. Its existing runtime guard,
child interpreter pinning, environment, logs and failure handling remain.

Before merge, the parent must also inspect the seven-path scope and untouched
original v1 SQL, run its Fable source audit, and execute the existing full foundation
gate under Node 22/24 (`node scripts/verify-knowledge-foundation.mjs`). The foundation
gate includes unrelated existing browser/build stages; this DB change supplies no
new browser or production proof. No successful parent implementation run or Fable
verdict has yet been recorded here.

Both harnesses use only `127.0.0.1:55439`, reject alternate host/port and command-line
arguments, follow `PGUSER` or OS-username administrator selection, strip inherited
PG and application database variables, disable password files and `.psqlrc`, and read
no dotenv/service files. The new harness creates a random UTF-8 template0 database,
bootstraps only synthetic auth roles/users and the unrelated `saved_urls` prerequisite,
and executes the real 0009/0011/0025/v1 SQL. 0011 uses its native psql `owner_id`
variable; no SQL or existing test source is rewritten in memory. All file paths
resolve from `import.meta.url`. Finally it drops only its own created random DB.

The old harness's sole opt-in is `PA_TEST_COMPLETION_V2=1`, which appends v2 after v1
migration and prepends v2 before the empty structural v1 rollback. Unset/empty keeps the original behavior;
other nonempty values fail before DB access. All original assertions and guards are
preserved. This option is test-only; production code does not consume it. A pass of
the upgraded old suite establishes v1 compatibility only, not v2 behavior.

Execution order retains scaffold, preexisting v1 receipt/hash parity across
upgrade/replay/reapply, v1-only rollback with receipts, and signature/ACL checks
before the first v2 completion. Added rollback checks independently exercise a v2
request marker and result marker, and orphaned/mismatched-user provenance with zero
retained v2 receipts. Core checks now require protocol-first SECURITY INVOKER,
empty search path/UTC, and validation even on trusted direct calls. All behavioral
TEST-FIRST assertions remain; no harness assertions were relaxed or fixtures
rewritten to hide a SQL failure. The parent-deletion fixture already uses
`links:false` for the successor, so its own frozen receipt excludes the deleted row.
Historical target deletion/transfer must still reject replay.

Verifier attempt 1 exposed a harness error in the upgraded old suite's final
rollback check: it expected the v1 `nonempty` error from concatenated v2/v1
rollbacks. Its earlier historical-target test transfers an event to another user
and deletes the source goal, leaving the event's completion UUID without same-user
ledger provenance. The v2 guard therefore correctly refuses first with
`refusing v2 rollback: unresolved completion provenance`. The corrected harness
still executes the original v1 rollback and asserts `nonempty` in both modes.
In upgraded mode it additionally proves the orphan exists, invokes the v2 rollback
separately, asserts the exact provenance refusal, and verifies no rows or receipts
changed after either rejection. No fixture is erased and no SQL guard is weakened.

The remaining executable cases cover:

- Cross-version UUID conflicts in both directions; v1 receipt anchoring.
- Complete/reopen/complete chains; both cross-source directions; one-hop, disabled,
  duplicate and independent links; untouched field values.
- Out-of-order retry after parent commit; missing/foreign parity; wrong-array,
  disabled/non-direct membership; invalid/self/both/neither preconditions.
- Frozen immutable retries after later reopen, epoch fingerprint checks, changed
  payload conflicts, and predecessor deletion with a surviving successor.
- Separate timestamp and completion-UUID freshness failures; original source and
  historical-target authorization; transactionally injected corrupt links.
- Two metadata writes in one transaction and an older-started metadata transaction.
- An uncommitted parent with a successor observed waiting on the advisory lock;
  two users sharing UUIDs across concurrent adjoining chains; ten duplicate calls;
  ten same-source or adjoining-source successors with one winner and nine conflicts.
- Source, target and ledger fault atomicity, explicit transaction rollback/retry,
  final core denial/ledger RLS, reapply parity, and refusal of used-v2 rollback.

Concurrency uses explicit psql session barriers and PostgreSQL lock observation.
There are no sleeps or elapsed-duration assertions. Timeout deadlines only bound
failed barriers. Tests compare timestamps inside PostgreSQL at full precision.

Implementation-worktree checks: Node syntax checks for both DB harnesses and the
foundation runner, source comparison of the restored v1 body/trigger and unchanged
v1 request/hash/result constructions, and `git diff --check` passed. All three DB
suites were actually invoked, including under local Node 22.22.1. Each exited nonzero
at the initial connection to `127.0.0.1:55439` with `Operation not permitted`, before
creating a database or executing any DB assertion. This is an infrastructure block,
**not a SQL pass or behavioral red result**. Node 24 runtime verification and the
actual SQL/concurrency/rollback results remain for the parent and CI. No workaround
changed connection guards or read credentials.

After that verifier correction, the three DB suites were invoked again in this
worktree; local TCP access was still denied before any assertions. The parent must
rerun the full verifier command below with its actual local PostgreSQL access
(under each supported Node runtime), then complete the foundation gate and Fable
audit above. A successful syntax check is not SQL execution evidence.

```sh
node apps/web/scripts/test-life-completion-db.mjs &&
PA_TEST_COMPLETION_V2=1 node apps/web/scripts/test-life-completion-db.mjs &&
node apps/web/scripts/test-life-completion-v2-db.mjs &&
node --check scripts/verify-knowledge-foundation.mjs &&
git diff --check
```
