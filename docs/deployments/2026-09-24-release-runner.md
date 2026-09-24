# PA pinned release runner — 2026-09-24

PR #59 is merged and all its CI checks passed. This follow-up prepares the
production executor for the 21-file plan, including a forward ACL/RLS-policy
repair. No production migration or deployment is claimed by this document.

## Permission review

Three authenticated-only definer functions are intentionally retained:
`my_workspace_ids`, `my_writable_workspace_ids`, and `update_own_profile`.
Their implementations are restored from the reviewed repository definitions;
identity comes from auth.uid(), never a caller-selected owner argument.
Workspace membership roles are reader/writer/admin, with ownership on workspace.
Six policies using membership helpers are restricted TO authenticated, so anon
queries cannot reach a helper whose EXECUTE was revoked. The collection-event
trigger function loses client EXECUTE; trigger dispatch remains functional.

The shared guard checks all public/*_private non-extension definers, RLS/view
function-call permissions, and new tables/views. This is application scope,
not an audit of Supabase-managed extension/auth/storage implementations.
Local synthetic tests cover cross-owner profile isolation, missing identity,
anonymous calls, ACL-only re-grants and unsafe views. Private restored-data
verification additionally runs read-only anon/authenticated table/view smokes;
no record values or private reports are provided to models.

## Execution protocol

1. Commit the candidate; take a fresh local age-encrypted snapshot with the
   reviewed backup tool. Snapshot start, not dump completion, defines freshness.
2. Restore it using the encrypted ephemeral PostgreSQL runner. The verifier runs
   the same whole-bundle SQL and full permission guard as production. Its receipt
   binds archive, manifest, plan, bundle, executor and helper hashes.
3. Commit only archive/manifest/restore-report hashes as a JSON attestation under
   docs/deployments. Keep actual private artifacts and the age identity outside Git.
4. Run release-pa-pinned-upgrade.py with --backup, --manifest, --ca and
   --attestation. This checks evidence and remote history without applying DDL.
5. After technical checks pass, the same command with --execute requires a clean
   checkout and a snapshot younger than one hour. Atomic SQL includes migration
   history; expected-history and permission guards run before COMMIT.
6. Each run uses a unique database application name. Failed/lost responses wait
   for that backend to settle before classification; uncertain state stays unknown.
   Never replay DDL on uncertainty. Already-applied reconciliation checks exact
   stored SQL/name, current permissions and writes a new private receipt.

Server statement/lock/idle/transaction timeouts bound work. The release receipt
binds the manifest and rehearsal report. This is trusted local tooling, not a
security boundary against a hostile host or someone able to rewrite Git and all
private evidence. A one-hour snapshot window is not RPO=0; unexpected post-commit
problems use forward fixes with feature flags off. Backup exclusions remain
Storage objects, role definitions and non-application managed schemas.

## Remaining activation gates

LH, Reader learning, and Vercel reminder flags remain off. The GCP reminders are
retained. Independent production deletion ledgers and global erasure/restore
reconciliation, writer OS permission isolation and exclusive-root migration,
and private-material product acceptance remain separate work. No live vault
notes are read or changed by these release tools.

## Round 2 corrections

The session-pooler visibility control now sets the application marker in SQL and proves backend PID visibility from a second connection before release. Interrupted or uncertain attempts cannot be automatically retried. Dependency guards examine callers across all schemas, including schemas excluded from the application backup. Migration-role attributes must match the isolated rehearsal. Default checks perform no application DDL or data writes, but Supabase CLI connection preparation can rotate its temporary database login.

## Final candidate verification

Third Opus review and dispositions: [review](2026-09-24-release-opus-round3.md). The transaction now emits its own PID marker; the identical SQL is exercised in rehearsal. Native PostgreSQL tests kill the client during a long statement before and after DDL, verify settlement, then prove neither DDL nor history survived. Eleven backup guards, six evidence guards, six reconciliation unit cases and native permission/atomicity tests pass. The latest encrypted private restore again passed all 21 migrations; only its hashes are committed in the attestation.
