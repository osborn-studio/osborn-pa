# R42 app-state legacy writer fence

Implemented against `8a225f04840ee8bf3f677e048957c5171ec2a4fc`, limited to
DATABASE + SERVER ROUTE + TESTS + RUNBOOK. No GUI changes, production access,
activation, deployment, flag changes or commits were performed by the builder.
Independent old/new Next HTTP verification and Kimi audit belong to the root
verifier and are **pending**. Owner/device acceptance is also pending.

## Database design

Apply `20260919010000_app_state_write_fence.sql` after the revision and operation
receipt migrations, using the existing operation RPC's migration owner. The
migration refuses a different owner rather than silently installing an RPC that
cannot access its context. No policy rows are inserted by the migration.

`public.app_state_write_policies` records `(user_id, key)`, `minimum_protocol`
(exactly `cas-v2`), `policy_version` (exactly 1) and `activated_at`. Only
`milestones` and `project-priority-v2` are accepted. Successful absence of a
policy means compatibility mode. Policy storage failure is an error, never an
implicit absence. Existing app_state ownership, grants, RLS and policies remain
unchanged. Neither route flags nor request headers can activate the fence.

The row BEFORE trigger enforces policy on actual INSERT, UPDATE, UPSERT and
DELETE, including existing service_role direct upserts and other SECURITY
DEFINER RPCs. UPDATE checks both OLD and NEW identities: neither moving a row
out of a protected key/account nor moving another row into one bypasses policy.
DELETE has no v2 authorization and is rejected for protected rows. Other keys
and accounts retain their ordinary row-write behavior. Whole-table TRUNCATE
cannot implement per-row protection, so an additional statement trigger rejects
it unconditionally, including in default-off mode; normal route writes never
use it. Policy TRUNCATE is also rejected.

Writers take **shared transaction advisory locks** for each involved supported
account/key. Policy INSERT takes the **exclusive** lock on the same hash of
`jsonb_build_array('app-state-write-fence', user_id, key)::text`, seed 0. Exact
account/key lookup controls authorization; a hash collision can only add
contention. Activation never locks app_state rows. In particular, an UPSERT's
BEFORE INSERT can take its key lock before waiting for a row, whereas an UPDATE
may already hold a row lock when its trigger runs. Writers must not replace
these shared locks with exclusive locks: that creates an inverted row/key lock
order between ordinary writers. A committed writer that acquired the shared
lock first precedes activation; a writer waiting behind committed activation
must observe the policy and fail.

The trigger is explicitly VOLATILE, and policy lookup is a separate SQL command
**after** lock acquisition. PostgreSQL supplies fresh READ COMMITTED snapshots
for queries in volatile functions; this is necessary when activation commits
during the wait. See PostgreSQL's [snapshot visibility documentation](https://www.postgresql.org/docs/18/spi-visibility.html)
and [advisory locking documentation](https://www.postgresql.org/docs/17/explicit-locking.html).
Only READ COMMITTED is supported: scoped row writes, policy mutation/activation
and the v2 RPC reject other isolation levels with SQLSTATE `0A000`, including
REPEATABLE READ and SERIALIZABLE. This restriction applies to supported-key
writes even without an active policy; unrelated-key row writes are unaffected.
A stale UPDATE matching no rows executes no row trigger and does not mutate.

Activation is an admin-only SECURITY INVOKER function:
`public.activate_app_state_write_fence(uuid,text)`. PUBLIC, anon, authenticated
and service_role have neither EXECUTE permission on it nor table privileges on
policies. Direct admin INSERT uses the same locking trigger. Repeated activation
is a no-op and retains original metadata. Policy UPDATE (including moves,
downgrades and timestamp rewrites) and direct DELETE are rejected with `PAF02`.
Use a short, dedicated transaction for one account/key activation, with no
app_state writes or pre-acquired app_state row locks in that transaction.
Trusted database owners can bypass triggers with DDL; that is outside this
threat model. There is no application-accessible deactivation function.

## V2 authorization and receipt preservation

`app_state_fence_private.write_context` is owned by the migration administrator.
Its schema and table have no grants for PUBLIC, anon, authenticated or
service_role. RLS is enabled with no policies. No context-setting RPC exists.
The existing SECURITY DEFINER `app_state_apply_operation` alone inserts a
context immediately around state DML, after validating arguments, serializing
operation identity, checking the immutable receipt and comparing the **full**
request. The context is scoped by `pg_current_xact_id()`, user and key, with
operation ID and the full JSONB request (`create_only`, `expected_revision`,
`value`). The trigger consumes the context only for an exact create or matching
same-identity update, including expected revision, value and RPC timestamp.
The revision trigger still supplies the new revision.

Consuming the context before later row triggers prevents reuse during nested
writes. The RPC also deletes any unconsumed context after a no-match UPDATE or
`ON CONFLICT DO NOTHING`. It captures the state DML result before cleanup can
change PL/pgSQL FOUND. Context is absent before receipt insertion and RPC
return. Uncaught errors roll back context and state together; callers catching
errors at savepoints cannot retain context inserted within the failed call.
No GUC, JWT claim, protocol string or `current_user = postgres` authorizes a
write. A different owner-executed definer cannot impersonate v2.

No receipt schema, equality rule or immutability guard changes. Same operation
and full request replay the saved result; a changed request with the same ID
returns operation conflict. A historical receipt remains replayable after a
newer peer write and does not overwrite current state. Applied writes and their
receipts remain atomic; state-conflict receipts stay permanent. The v2 RPC is
still the only function with EXECUTE granted to service_role in this addition.

## Account deletion

Canonical `apps/web/scripts/migrations/0012-app-state.sql` declares an app_state
foreign key to auth.users **without ON DELETE CASCADE** (`confdeltype = 'a'`,
NO ACTION). The new migration does not rewrite it. Deleting an auth user that
still has app_state rows continues to fail with `23503`; even the administrator
cannot first delete protected state through ordinary DML (`PAF01`). Account
removal with protected state therefore needs a separate, reviewed owner-level
procedure; this ticket does not invent one or claim that it already works.

Receipts and policies have their own explicit ON DELETE CASCADE. For an account
with no app_state rows, deletion can still cascade both. Policy DELETE permits
that only when the actual parent auth.users row is absent. There is no broad
`pg_trigger_depth()` bypass and no special owner exemption in the state trigger.
The fixtures use canonical 0012 and prove both the blocked-state-account case
and the policy/receipt-only cascade case.

## HTTP contract

Only the PUT database-error handler changes. Exact SQLSTATE `PAF01` maps to:

```http
HTTP/1.1 409 Conflict
Content-Type: application/json
Cache-Control: no-store
X-Content-Type-Options: nosniff

{"error":"upgrade_required","required_protocol":"cas-v2"}
```

It applies to legacy, cas-v1 and cas-v2 database errors. All existing bearer CORS
headers remain; the error supplies no principal, ETag, operation ID, protocol
response header, request value or native diagnostics. The expected rejection
is not logged. Generic errors (including permission, isolation and policy
infrastructure failures) remain fixed 500 `internal_error`, with the original
static diagnostic only. GET does not use this new mapping. Authentication,
session precedence over private bearer, expected-principal checks, key and
protocol validation, flags, OPTIONS and receipt DTOs remain unchanged.

There is no extra policy preflight query. In particular, a **stale no-match
cas-v1 UPDATE can return 412 `state_conflict` even for an activated key** because
the row trigger never executes. That result is non-mutating; it is not proof
that all old requests necessarily return upgrade_required. An unchanged old
Next server does not recognize PAF01 and returns its original generic save
failure, while the database blocks the mutation. Real old/new HTTP acceptance
has not been performed by this builder.

Old saveSyncedList writes local cache first, and old initialization merges may
exist only in memory. This server fence neither recovers those candidates nor
adds upgrade UI. There is no claim that refresh restores unsynced input or that
unknown old caches may be assigned to the current cookie account.

## Default-off rollout and rollback runbook

This is an operator procedure for a later approved environment, not evidence
of actions taken. Leave all production flags and activation unchanged now.

1. Run unit and real disposable PostgreSQL suites, independent old/new HTTP
   verification and Kimi review. Resolve findings before rollout. Finish owner
   and target-device acceptance, including old pending data provenance.
2. Apply prerequisite migrations and then the fence as the RPC owner. Keep all
   account/key policies absent during default-off validation. Deploy a server
   that retains cas-v2 and receipt reconciliation support. Do not infer readiness
   from a GUI build flag.
3. Review the read-only checks below. Later enable only a specifically verified
   account/key; first rehearse with synthetic accounts. Run activation in its
   own READ COMMITTED transaction. Do not activate all accounts in bulk.

```sql
-- Example only: replace this synthetic UUID with the approved account.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT public.activate_app_state_write_fence(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, 'milestones');
COMMIT;
```

Read-only checks as the migration administrator (policy/context data are
intentionally invisible to application roles):

```sql
SELECT user_id, key, minimum_protocol, policy_version, activated_at
FROM public.app_state_write_policies ORDER BY user_id, key;
SELECT count(*) AS context_rows_at_rest FROM app_state_fence_private.write_context;
-- Expect 0 at rest. A different session cannot see uncommitted contexts.
SELECT t.tgname, t.tgenabled, p.provolatile, p.prosecdef, p.proconfig,
       pg_get_triggerdef(t.oid)
FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
WHERE t.tgrelid IN ('public.app_state'::regclass,
                   'public.app_state_write_policies'::regclass)
  AND NOT t.tgisinternal ORDER BY t.tgname;
SELECT has_function_privilege('service_role',
  'public.activate_app_state_write_fence(uuid,text)', 'EXECUTE') AS service_can_activate,
  has_schema_privilege('service_role','app_state_fence_private','USAGE') AS service_can_use_context,
  has_table_privilege('service_role','public.app_state_write_policies','INSERT') AS service_can_insert_policy;
-- All three must be false.
SELECT conname, confdeltype, pg_get_constraintdef(oid)
FROM pg_constraint WHERE conrelid = 'public.app_state'::regclass AND contype = 'f';
SELECT relname, relowner::regrole, relacl, relrowsecurity, relforcerowsecurity
FROM pg_class WHERE oid IN ('public.app_state'::regclass,
  'public.app_state_write_policies'::regclass,
  'app_state_fence_private.write_context'::regclass);
SELECT * FROM pg_policies WHERE schemaname = 'app_state_fence_private'
  OR (schemaname = 'public' AND tablename = 'app_state_write_policies');
-- No policies for these two new protected tables.
```

Stop rollout if checks disagree, contexts persist after RPC completion, or any
mutation/permission test fails. Migration reapplication must preserve state,
revisions, receipts, activation metadata and existing app_state security.

Rollback first pauses new edits and activations, then uses a compatible read-only
surface if needed. **Retain the fence, v2 RPC, revision trigger and all receipts**
and keep receipt reconciliation available for outstanding operations. Turning
off a GUI flag must not remove database protection. Do not reapply the old
receipt migration alone: it replaces the current v2 function. Do not downgrade
or delete policy rows, drop fence objects, truncate state, or erase receipts as
an application rollback. Removing protection is a separate data-consistency
and owner-level decision, not part of this runbook.

## Test evidence and remaining gates

Builder environment: Node 22 from `/opt/homebrew/opt/node@22/bin`; dependencies
installed with `npm ci --ignore-scripts` (no tracked dependency changes).

- RED: the new route suite, against the unchanged route, had **11 failures and
  43 passes**, with the intended 500-versus-409 mismatch.
- GREEN: fence, existing route, cas-v1 and receipt suites: **444 passed**.
- Full web unit suite: **179 files, 3974 tests passed**, no skipped tests.
- Both database scripts pass Node 22 syntax checks; `git diff --check` passes.
- The new PostgreSQL script contains a pre-migration synthetic-policy RED
  reproduction and the identical post-migration protected-upsert assertion.
  It covers real overlapping activation-first/writer-first INSERT, UPDATE and
  UPSERT with observed lock waits, a three-way UPDATE/UPSERT/queued-activation
  race, direct admin policy mutation, default-off
  and scope isolation, GUC forgery, private permissions, context cleanup across
  same-session transactions/savepoints, receipts and historical replay, canonical
  deletion behavior, reapplication, and unchanged grants/RLS/shared roles.
- CI adds both the new fence suite and the unchanged receipt regression with
  `PA_TEST_APP_STATE_WRITE_FENCE=1`, applying the new migration before the old
  assertions. Existing receipt assertions are not weakened or skipped.

Real PostgreSQL execution is **blocked in the builder sandbox**, not passed:
`psql: error: connection to server at "127.0.0.1", port 55439 failed: Operation not permitted`.
Root must run the real suites outside this nested sandbox; no remote or
production fallback is permitted. The concurrency assertions and migration SQL
remain unverified on a live database until that run succeeds.

```sh
PATH="/opt/homebrew/opt/node@22/bin:/opt/homebrew/opt/libpq/bin:$PATH" \
  node apps/web/scripts/test-app-state-write-fence-db.mjs
PATH="/opt/homebrew/opt/node@22/bin:/opt/homebrew/opt/libpq/bin:$PATH" \
  PA_TEST_APP_STATE_WRITE_FENCE=1 \
  node apps/web/scripts/test-app-state-operation-receipts-db.mjs
```

Both scripts default to localhost:55439 and the OS user, allocate a random owned
throwaway database and clean up their own fixture roles/processes. They never
alter shared roles, read application environment files or access production.
Outstanding: root real PostgreSQL results, independent unchanged-old/new Next
HTTP results, Kimi audit, CI/merge verification and owner/device acceptance.
