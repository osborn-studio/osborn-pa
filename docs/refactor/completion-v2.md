# R42 causal completion v2 — TEST-FIRST / STUB / NOT-READY

This change defines executable PostgreSQL regressions and an intentionally failing
RPC stub. It does **not** implement causal completion, a shared core, a timestamp
trigger change, an API change, or a production rollout. Do not deploy this migration
as a working protocol. The original v1 migration is unchanged.

Per the parent osstack handoff, the actual v1 baseline and native proofs already
passed. The older sandbox/verification statements in `completion-contract.md` are
stale for that parent evidence. No v2 runtime assertion has passed in this coding
worktree. The parent verifier will record actual PostgreSQL red evidence; a sandbox
connection denial is infrastructure failure, never a behavioral red test.

## Desired RPC contract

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

## Implementation boundaries for the next stage

Use the single existing ledger, without redundant columns or another ledger. The
implementation may refactor v1 through a shared internal core, while retaining v1's
external signature/defaults, request bytes, hashes, and receipts. The selected core
signature is:

```sql
public.life_complete_command_core(
  integer, uuid, text, uuid, boolean, uuid, timestamptz, uuid, boolean
) returns jsonb
-- protocol integer first, then the eight v2 arguments
```

The regression also accepts the equivalent nine-argument signature with the protocol
integer last. It discovers the exact `life_complete_command_core` entry in `pg_proc`,
checks argument types, trusted ownership and absence of defaults, and prints the
selected signature. PUBLIC, anon, authenticated, and service_role must not execute
that core directly. The test does not grant core privileges or accept another
arbitrary function name. Public wrappers remain service-role-only SECURITY DEFINER,
owned by the trusted migration administrator, with empty search path and UTC.

The implementation stage must update shared timestamp handling so every goal/event
metadata write advances `updated_at` monotonically, including two writes within one
transaction and a transaction that started before an intervening completion. The
original `now()` trigger must not roll tokens backward or reuse them. No such trigger
change is made in this stage. Preserve all non-updated field values, including the
existing completion UUID for metadata-only writes.

`supabase/migrations/20260914070000_life_completion_v2.sql` currently creates only
the eight-argument stub and its ownership/ACL configuration. Its body always raises
`R42_V2_NOT_IMPLEMENTED`. Its same-name rollback currently drops only that function.
This is safe for the stub, which cannot create a v2 receipt. In the implementation
stage the rollback must lock against in-flight use, refuse after any v2 use without
deleting receipts, and on empty-v2-use restore original v1 functions/timestamp
behavior while preserving existing v1 receipts. The suite already tests these future
requirements. Migration reapplication must never mutate rows or receipts.

The existing HTTP API remains v1; it accepts no predecessor and validates version-1
receipts. API integration/version negotiation is subsequent work, not activated here.

## Executable regressions and evidence

Run only in the parent environment with the disposable PostgreSQL service:

```sh
node apps/web/scripts/test-life-completion-v2-db.mjs
PA_TEST_COMPLETION_V2=1 node apps/web/scripts/test-life-completion-db.mjs
```

Both harnesses use only `127.0.0.1:55439`, reject alternate host/port and command-line
arguments, follow `PGUSER` or OS-username administrator selection, strip inherited
PG and application database variables, disable password files and `.psqlrc`, and read
no dotenv/service files. The new harness creates a random UTF-8 template0 database,
bootstraps only synthetic auth roles/users and the unrelated `saved_urls` prerequisite,
and executes the real 0009/0011/0025/v1 SQL. 0011 uses its native psql `owner_id`
variable; no SQL or existing test source is rewritten in memory. All file paths
resolve from `import.meta.url`. Finally it drops only its own created random DB.

The old harness's sole opt-in is `PA_TEST_COMPLETION_V2=1`, which appends v2 after v1
migration and prepends v2 before v1 rollback. Unset/empty keeps the original behavior;
other nonempty values fail before DB access. All original assertions and guards are
preserved. This option is test-only; production code does not consume it. A pass of
the old suite with the stub would establish v1 compatibility only, not v2 behavior.

Execution order is deliberate: local scaffold, preexisting v1 receipt/hash parity
across upgrade/replay/reapply, empty-v2 rollback with v1 receipts, and signature/ACL
checks run first. The first v2 invocation is a valid timestamp-root completion and
must fail with the literal `R42_V2_NOT_IMPLEMENTED`. The exception is not caught as an
expected success; execution exits nonzero and cleanup runs. Subsequent cases have no
skip flags and become reachable when the real implementation arrives.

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

Local checks for this stage are Node syntax checks and `git diff --check` only.
No database suite, network call, production migration, or deployment is run in this
sandbox. Parent-run results and the real stub red evidence must be recorded separately.
