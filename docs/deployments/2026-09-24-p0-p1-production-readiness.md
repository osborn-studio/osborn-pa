# P0/P1 production readiness — 2026-09-24

Current outcome: [production release and remaining gates](2026-09-24-production-release.md). The dated inventory below is historical.

## Verified state

- PR #58 merged as `9011e8e27e811d4f69d7b33ac953f836c43e9bc1`.
- PR CI: Node 22 and 24 database/browser jobs and workspace jobs passed.
- Production Vercel remains deployment `dpl_AnrTTcNqWHPbBRkX2oBcB9uVKSs4`
  from September 23; merging did not publish this release.
- Supabase project `pmdexudremfmsanuvnze`: 20 repository migrations (including the trigger ACL repair) have no
  matching applied version. The pinned list/checksums are in the adjacent JSON.
- Read-only catalog confirms `brain_reading_private` and `pa_lh_private` absent.
- Provider backups API listed no physical backups and `pitr_enabled=false`.
  This does not rule out a separately held backup; it does not prove WAL is
  unavailable. No provider restore point is verified by that response.
- Reminder service stays on GCP for now; its Gosborn_bot credential is valid.
  `NOTIFY_CRON_ENABLED` must remain unset/off to prevent duplicate delivery.

## Rehearsal evidence

A schema-only public export was restored locally with synthetic auth.users,
local pgvector, no production data, no production ownership/ACL preservation.
The original 19 pending migrations applied in order. The exact schema digest and migration
hashes are pinned in `2026-09-24-p0-p1-pending-migrations.json`.

Reproduction (requires trusted private schema snapshot, not stored in Git):

```sh
python3 scripts/rehearse-p0-p1-upgrade.py --schema /path/to/private/schema.sql
```

This checks structural compatibility only, not old data, lock duration, native
Supabase auth or cross-host writes. The scripts are for trusted SQL, not an SQL
sandbox. The local database is disposable on 127.0.0.1:55439.

## Authorized next stage

The user explicitly authorized a local encrypted backup and isolated restoration
of existing private data. Private data must not be sent to Claude or other models.

- Encrypted backup: `scripts/backup-pa-encrypted.py`; pg_dump pipes directly to
  age, with a public recipient. The local private identity is used only for restoration.
  Public, auth, supabase_migrations and *_private schemas are included.
- Restore/upgrade entrypoint: `scripts/run-pa-private-rehearsal.py`; creates a
  temporary AES-256 disk image containing the entire isolated PostgreSQL cluster,
  its WAL, logs and error files. Its random image password exists only in memory.
  The verifier requires that encrypted mount and local server identity. The
  cluster is stopped, image detached and encrypted file removed after the trial.
- Backup exclusions: Storage metadata/object bytes, cluster role definitions and
  non-application managed schemas. Ownership and ACLs are preserved in the archive;
  the latest local rehearsal preserves ownership/ACLs and runs migrations as a
  non-superuser postgres role with the observed production role attributes.
  This is an application restore rehearsal, not a complete Supabase disaster
  recovery or independent/off-site backup. The key must remain available.
- Backup/restore receipts and error logs stay private outside the repository.
  Do not paste them into a model without checking for user data.

## Production release gates

1. Complete encrypted backup and restore/upgrade validation; retain encrypted
   backup and key separately. Account for the explicit backup exclusions.
2. Check migration owner/ACL requirements and production-safe lock limits. The
   empty-schema rehearsal is not approval for a blind db push --include-all.
3. Migrate approved SQL in pinned order; capture actual migration ledger results.
4. Deploy with LH, policy learning and Vercel reminders OFF. Check auth, capture,
   health and default-off endpoints without sending Telegram messages.
5. Independent LH/Reader deletion ledgers, global erasure/backup reconciliation,
   writer stop/revoke/drain/exclusive-directory and real-material acceptance
   remain separate activation gates.

No production application data, schema, scheduler or deployment was changed
while collecting this inventory. The old GCP webhook Cloud Run service had its
`allUsers` invoker binding removed after its token independently returned 401.
Both its run.app and cloudfunctions.net anonymous URLs subsequently returned 403.
The valid reminder service and both reminder schedules were left unchanged.
This closes anonymous entry, not proof of zero authenticated/in-flight calls. Supabase CLI only linked the local checkout
and acquired its temporary management login role for read-only inspection.

## Verified private-data rehearsal

After authorization, an encrypted application archive was created outside Git.
A second archive retained ownership/ACLs and recorded migration history and
per-table counts from the same exported PostgreSQL snapshot. Native local
PostgreSQL major version matches production (17); the server system identifier
is checked against its readable local data directory to reject forwarded hosts.

The private restore report confirms:

- age stream authentication and pg_restore success;
- every backed-up table count matches the exported snapshot;
- migration history matches; pending versions exactly match the pinned list;
- all 20 migrations, including the ACL repair, apply to restored existing data;
- PUBLIC/anon/authenticated cannot execute any new/changed SECURITY DEFINER
  function/procedure whose definition, ACL or owner changed, with conservative
  grant-all defaults and a non-superuser migration role; existing exposed
  definers require separate review and prevent overall release approval;
- the temporary database and roles were removed.

The 20 scripts contain explicit BEGIN/COMMIT transactions. This protects
each script, but does not establish atomicity between DDL and a migration runner's
ledger insertion. Production execution remains gated on validating that runner.
The schema-only rehearsal remains explicitly weaker than the data rehearsal.

The provider CA URL is derived from the official Studio configuration:
[Supabase Studio SSL certificate URL](https://github.com/supabase/supabase/blob/8ab2197eb832b40c7ba76d4a597e324e7f3b2586/apps/studio/hooks/custom-content/custom-content.json).
Backup connections use verify-full with that CA, following
[Supabase SSL guidance](https://supabase.com/docs/guides/platform/ssl-enforcement).
The initial archives used encrypted TLS without this additional certificate
verification; a release archive must use the corrected tool.

### Live-path classification

| Migrations | Live effect and rollout condition |
|---|---|
| 0914 completion v1/v2 | New completion commands plus timestamp triggers on goals/calendar; retain legacy updates, test canonical completion before release. |
| 0917 app-state revision/receipts | Adds revision default to existing rows and rotates on old writes. Old clients may ignore it; confirm old clients do not overwrite schema assumptions. |
| 0919 app-state fence | Installs live guards; no activation rows. Compatible old writes remain allowed until per-account/key activation. |
| 0920 legacy capture + 0921 materialization | New RPCs/receipts; no writer activation. |
| 0921 knowledge fence | Live triggers enforce READ COMMITTED and reject TRUNCATE even while account fence is inactive. Ordinary legacy writes remain compatible until explicit activation. Never confuse this with stopping filesystem writers. |
| 0921 translation/status/digest/goal | Adds immutable artifacts/receipts and canonical APIs; goal command defaults off. |
| 0922–0923 PA bridge | Backfills unambiguous identity links, adds change-tracking triggers; bridge activation is separately gated. |
| 0924 reading/control/LH/learning | New private tables/RPCs; reading/control/learning disabled, LH owner feature disabled. |

Fresh backup and exact remote-pending comparison are required immediately before
execution. Features staying off does not imply that the DDL has no live effect.
Backup is local and the identity is on this Mac in a separate private directory;
this does not protect against full-host compromise or loss of the machine.

## ACL repair and privacy qualifications

The stricter rehearsal found `pa_bridge_scope_move_guard()` inherited client
EXECUTE under Supabase-style defaults. It returns TRIGGER, so this is not evidence
of an exploitable direct RPC. A forward migration revokes PUBLIC, anon and
authenticated access; original six-station migration files stay unchanged.
A synthetic PostgreSQL regression verifies both revoked privileges and that a
caller without function EXECUTE still receives the scope-move policy rejection.

Earlier trials dropped temporary databases on the existing native local cluster.
FileVault was off; logical deletion does not establish erasure of old WAL or freed
SSD blocks. The latest successful trial instead uses the ephemeral encrypted
cluster. It does not retroactively erase earlier residuals. Do not delete the
existing cluster or its WAL: it may support other work.

Latest successful encrypted rehearsal: application snapshot restored, same-snapshot
counts and migration history matched, exact 20-file plan applied, definer ACL and
new-table RLS checks passed, temporary DB/roles and encrypted cluster removed.
Archive contents, counts, schema exports, role metadata and restore receipts stay
in private local directories outside Git and are never supplied to Claude.
Earlier release archives predate the backup tool provenance fields. The new
`2026-09-24-pre-p0-p1-audited` archive records the committed backup tool hash,
source commit and CA hash. Verifier/helper hashes must match the final checked-in
code; rerun the local verifier after code changes instead of reusing stale receipts.

## Migration runner investigation

Installed Supabase CLI is 2.78.1. Its [ExecBatch implementation](https://github.com/supabase/cli/blob/v2.78.1/pkg/migration/file.go)
queues migration statements before the migration-history INSERT and relies on
the batch's implicit transaction. Our SQL contains explicit COMMIT statements,
so the source alone does not establish DDL/history atomicity for this plan.
Do not treat successful local per-file DDL as a tested production runner.
A fault-injected local execution of the exact release runner is still required.

Bridge regression: the SQL ACL test and original standalone source-pack/rollback
suite pass. The source-pack verifier's mocked readiness fixture was updated for
the existing canonical_reader contract; it is not a production readiness probe.

Third Opus audit: [raw review and dispositions](2026-09-24-backup-opus-round3.md).
The operational tool PASS describes restoration and the pending changes only;
it is not a full audit of previously installed client-callable definer functions.
The receipt records that limitation and explicitly refuses production approval.
S1 and S3 synthetic PostgreSQL/pack/rollback suites passed; the source-pack
readiness mock fix is separate from actual canonical-reader integration tests.

A synthetic native-local CLI 2.78.1 fault injection confirmed the problem:
after explicit COMMIT, rejecting the history INSERT leaves the created table
present and no applied-version row. An earlier probe used an identifier containing
`atomic`, which confused that CLI's parser; renaming the synthetic fixture exposed
the actual transaction behavior. Both disposable databases were dropped.

The local verifier now uses `pa_migration_bundle.py` to render only the pinned,
reviewed outer-BEGIN/COMMIT files into one transaction including history writes,
with bounded lock/statement timeouts and an expected-history guard. Synthetic
PostgreSQL tests verify history failure rolls back DDL, success commits both,
and stale history fails before DDL. This is not yet a production execution CLI.

Backup scope remains application-only: Storage objects, cluster roles and managed
non-application schemas are excluded. This is neither provider PITR nor an
off-machine disaster-recovery copy. Production data has not been migrated.

Validation commands (synthetic fixtures unless explicitly running an authorized
private restore):

```sh
python3 scripts/test-pa-backup-tools.py
python3 scripts/test-pa-migration-bundle.py  # native local PostgreSQL :55439
npm run test:bridge:postgres --workspace apps/web
PA_TEST_S3=1 npm run test:bridge:postgres --workspace apps/web
```

Eleven offline guard tests and the atomic-bundle SQL fault tests pass. The native
local identity guard intentionally rejects a port forwarded to a remote/container
cluster; the bundle test is not silently redirected to production credentials.

Fourth Opus review: [atomic bundle/cleanup review and dispositions](2026-09-24-backup-opus-round4.md).
No hard blocker to the local rehearsal improvement was found; suggested cleanup,
transaction-escape and fault-test improvements were implemented afterward.

Initial PR #59 CI failed at the newly added legacy bridge harness because it
inherited PGUSER=postgres while its disposable native cluster belonged to the
runner OS user. The workflow now clears inherited PG connection variables for
that independently bootstrapped harness. This is not a production DB failure.
