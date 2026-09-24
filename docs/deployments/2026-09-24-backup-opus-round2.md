# Claude Opus 5.5 — second review

Code/operational plan only; no private backup data supplied.

# Second review: encrypted backup, restore rehearsal, and migration prep

**Verdict:** The tools are now good enough to produce local rehearsal evidence. They are **not yet sufficient to authorize production migration.** One tool issue can produce a false pass on security (item A1). The rest are evidence-quality fixes or real production gates.

## A. Tool fixes (before cutting the release archive)

**A1. The ACL check can pass locally and fail in production. This is a blocker.**
- Locally, migrations run as the local superuser.
- In Supabase, `postgres` has default privileges (`ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS/TABLES TO anon, authenticated, service_role`). Those only fire when `postgres` creates the object, so they never fire in the rehearsal.
- Result: a migration that only does `revoke ... from public` passes locally. In production, `anon` and `authenticated` would still get EXECUTE.
- Only 3 signatures are checked.
- Fix:
  - Enumerate every function and table created by the 19 migrations.
  - Assert no EXECUTE for PUBLIC/`anon`/`authenticated` on private or `SECURITY DEFINER` functions, and RLS enabled on new exposed tables.
  - Compute the expected grants from the restored `pg_default_acl` for the `postgres` creator, or run migrations under `SET ROLE postgres` with ownership retained.
- The same check must also run read-only against production after migration (see C5).

**A2. Provenance does not identify the tool that produced the evidence.**
- All four scripts are untracked (`??`), so `git_commit` in the manifest does not pin the backup or verify code.
- Fix:
  - Commit the scripts before the release run. Alternatively, record the SHA-256 of each script and refuse to run with a dirty tree.
  - Record `sslmode`, the CA hash, the migration-plan hash and the verifier hash in the manifest and report.
- Otherwise "the release archive used verify-full" cannot be proven from its own manifest.

**A3. Some report fields claim more than the tool can know.**
- `production_modified: False` and `data_exported_to_models: False` are hard-coded constants, not observations.
- `temporary_database_removed` sounds like data was purged. It only means the database was dropped.
- Fix: rename or remove these fields, for example `verifier_emits_no_row_values` and `temporary_database_dropped`.

**A4. Cleanup does not remove private data from the host.**
- After `DROP DATABASE`, restored rows can still exist in:
  - `pg_wal` (and archived WAL, if `archive_mode` is on);
  - server logs, because COPY errors log `CONTEXT: COPY t, line N: <row>` and constraint errors log `DETAIL` key values;
  - freed SSD blocks.
- Fix, as a preflight:
  - Assert `archive_mode=off` and a known log destination.
  - Assert the data directory is on an encrypted volume.
  - Sweep for leftover `pa_private_restore_*` databases and roles from earlier runs; `SIGKILL` or power loss skips `finally`.
  - Run `CHECKPOINT` afterwards.

**A5. The verifier lacks the backup script's path checks.**
- It writes `restore-error.private.log` and `restore-report.json` into `backup.parent` without checking that directory is private and outside the repo and sync roots.
- It does not check the identity file's mode (`0600`) or location.
- Neither script denies `~/Desktop` or `~/Documents`, which iCloud "Desktop & Documents" syncs without resolving to `Mobile Documents`.

**A6. Integrity checks can be stronger (recommended, not blocking).**
- Add a per-table content digest computed inside the snapshot, ordered with `COLLATE "C"`, and compare it after restore. Counts alone do not detect wrong values.
- Compare sequence `last_value`.
- Check local extension version and schema against the manifest, since `vector` version drift is possible.
- Record the snapshot transaction's `now()` rather than wall-clock time after the dump. The RPO calculation needs the snapshot time.

**A7. Minor fixes.**
- `ask()` reads one line per query. It works only because `json_agg` over `json` elements emits no newline; composite or array elements would break it. Use `jsonb_agg` or framed output.
- Record elapsed time per migration; C4 needs it.
- Have the rehearsal write `schema_migrations` rows so the post-migration ledger state is also tested.
- In `rehearse-p0-p1-upgrade.py`, the `finally` drop lacks `WITH (FORCE)` and can mask the original error.
- `manifest.json` is plaintext and contains table names, row counts (including `auth.users`) and role names. Treat it as private or encrypt it too.

## B. Privacy boundary (a decision, not a bug)

- The identity is readable by the user account. Any process running as that user can therefore decrypt the archive, including agent shells.
- Any such process can also connect to `127.0.0.1:55439` during a rehearsal if `pg_hba` allows trust or peer auth.
- "Not sent to models" is therefore a procedural control, not a technical one.
- Recommendations:
  - Use a passphrase-protected identity or `age-plugin-se` (Secure Enclave with Touch ID), so decryption requires user presence.
  - Run backup and verify without an agent attached.
- Confirm whether `AIMATE_WORK` is encrypted. If the archive and the identity sit on the same unencrypted volume, encryption does not protect against losing the disk.

## C. Production activation gates (not tool fixes)

1. **Fresh verified archive plus a write freeze.**
   - PITR is off and no provider backups are listed, so this archive is the only rollback.
   - Take it with the committed tools immediately before migrating.
   - Quiesce writers, or explicitly accept the loss window between the snapshot and the migration.
2. **Rollback procedure.** The rehearsal proves restore into vanilla PG17, not into Supabase:
   - `auth` objects are owned by `supabase_auth_admin`;
   - `storage`, `cron`, `vault` and `realtime` are excluded.

   Decide between forward-fix and restore into a new project. Use the manifest's extension list to confirm that pg_cron and Vault hold no application state.
3. **Privileges.** The local superuser hides permission failures. Production runs as non-superuser `postgres`. Review every migration that touches `auth.*` or objects owned by `supabase_*` roles (this is existing gate 2).
4. **Execution mechanism.**
   - Prepend `lock_timeout` and `statement_timeout` to each file.
   - Use the measured timings to find table rewrites. The 0917 revision default rewrites the table under ACCESS EXCLUSIVE if the default is volatile.
   - Decide the executor. Either use psql with the ledger insert inside the same transaction, or verify empirically how `supabase db push` handles files with their own BEGIN/COMMIT. Do not assume the ledger write stays atomic with the DDL.
5. **Post-migration read-only checks.**
   - The ledger equals exactly the 19 pinned versions.
   - The expanded A1 ACL check passes against production.
   - Triggers are present and flags are off.
   - Confirm no job or script uses `TRUNCATE` on tables now fenced by 0921.
6. **Unchanged gates.** Existing gates 4–5 (deploy with features off, then the separate activation gates) stand as written.

**Summary:** Fix A1–A5, then produce the release archive. C1–C5 remain real gates even after a clean rehearsal. The current doc correctly avoids claiming disaster-recovery coverage. It should add that the local ACL check does not model Supabase default privileges.

## Disposition

Non-superuser/default-grant checks and encrypted ephemeral restore cluster were added.
The stricter check found a trigger EXECUTE grant; forward repair and regression added.
Tool/plan hashes and timestamps are now recorded; old receipts are not upgraded retroactively.
Production migration ledger atomicity, rollback/recovery target, freshness and activation gates
remain open. These changes require a subsequent review, not approval inferred from this round.
