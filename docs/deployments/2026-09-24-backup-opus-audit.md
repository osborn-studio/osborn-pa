# Review: encrypted backup and upgrade rehearsal tools

## Blockers

**1. `--no-privileges` and `--no-owner` at dump time make the backup unsafe to restore.**
- If you drop GRANT/REVOKE at dump time, you can't get them back. On restore, functions get the default `EXECUTE` to `PUBLIC`.
- Any RPC you locked down with `revoke execute ... from public, anon` becomes callable by anon/authenticated. That includes SECURITY DEFINER functions, where the new owner also changes the privilege context.
- For a disaster-recovery backup, that is a silent security regression.
- **Fix:** dump with ownership and ACLs. Choose `--no-owner`/`--no-privileges` at `pg_restore` time, only for the isolated vanilla-Postgres rehearsal.

**2. The rehearsal evidence is weaker than "19 migrations applied successfully" suggests.** Three concrete gaps:
- **No transaction per file.** psql runs each file in autocommit, but `supabase db push` runs each file in a transaction. Anything that is illegal inside a transaction passes locally and fails in production. Examples: `CREATE INDEX CONCURRENTLY`, or `ALTER TYPE ... ADD VALUE` followed by use of the new value. **Fix:** pass `-1` to psql.
- **The snapshot is public-only.** The backup inventory shows production already has `*_private` schemas, and the local clone doesn't. So `create schema x_private` without `if not exists`, or a reference to an existing private object, behaves differently in production.
- **No completeness check.** The manifest list isn't compared against the files in `supabase/migrations/` or against production `supabase_migrations.schema_migrations`. `db push` applies whatever is actually pending, not what the manifest says.
- **Fix:** assert that manifest list == remote-pending set, in sorted order, before any production run.

**3. "New features stay off" may be false at the DDL level.**
- `app_state_write_fence` and `knowledge_legacy_write_fence` install triggers. The earlier design used `ENABLE ALWAYS` on `saved_urls`.
- Triggers take effect when the migration commits, not when a feature flag flips. Existing clients' writes may be blocked or altered immediately.
- **Fix:** before production, classify each of the 19 as either purely additive or changing live write/read paths. For the second group, confirm what happens to current clients.

## High-priority fixes

### Backup script

- **Private key sits next to the backup.** Deriving the recipient from `--identity` means the private key is on the same machine at backup time, so encryption only protects against someone copying the destination alone.
  - Take `--recipient` (public key) for backup.
  - Keep the identity offline or passphrase/plugin-protected, and use it only for restore.
  - Record the recipient in the manifest.
- **No archive check after writing.** Stream `age -d | pg_restore --list >/dev/null` to catch truncated or corrupt archives cheaply. This writes no plaintext file.
- **The manifest can't tell you what the backup is.** Add:
  - pg_dump version and server version (pg_dump must be ≥ server)
  - production migration head from `supabase_migrations.schema_migrations`
  - git commit
  - per-table row counts from the same snapshot (`pg_export_snapshot` + `--snapshot`) for restore comparison
- **Schema coverage gaps.**
  - Missing schemas: `supabase_migrations` (history), `storage` metadata (if used), `cron`.
  - Extensions aren't emitted with `--schema`. Document that restore must pre-create `vector`, `pgcrypto` and `uuid-ossp` in the same schemas and versions as production.
  - Dumping the `auth` DDL clashes with a fresh Supabase project; plan on data-only restore for `auth`.
- **Reduce blast radius.** Use `--exclude-table-data` for `auth.sessions`, `auth.refresh_tokens` and `auth.mfa_*` challenge tables. These are ephemeral and are live credentials.
- **Failures are completely silent.** The generic handler even swallows your own codes (`PROJECT_MISMATCH`, `SCHEMA_INVENTORY_FAILED`). Print `RuntimeError` codes, and optionally keep pg_dump stderr as a 0600 file in the private destination.
- **Smaller fixes:**
  - `supabase db dump --linked` depends on the working directory; pass `cwd=ROOT`.
  - `PGSSLMODE=require` does not verify the server. Prefer `verify-full` with the Supabase CA.
  - The 600 s timeout should be a parameter.
  - `file_digest(output.open('rb'))` leaks a file handle.
  - Reject destinations under iCloud or Dropbox sync paths.

### Rehearsal script

- **The local-only check can be defeated by a tunnel.** An SSH tunnel on 127.0.0.1:55439 would pass it. Add a sentinel, for example a required marker database or a known `system_identifier`.
- **Cleanup can mask the real failure.** Use `drop database ... with (force)`. A failing drop in `finally` currently replaces the SystemExit with a traceback.
- **Print the SQLSTATE on failure.** It is safe to show and much more useful than a bare stage name.
- **Match production.** Local extension schemas and PG major version should match production.
- **Commit the manifest.** `docs/deployments/` is still untracked, so the pinned hashes aren't reviewable.

## Challenging the "hold migrations until restore is verified" decision

**Holding is right, but the gate is aimed at the wrong thing and is too loose.**

**Why hold:**
- With no physical backups and PITR off, this logical dump is the only recovery path.
- Features are off, so waiting costs little.

**What to change:**
1. **Take the backup now, independent of migrations.** Production is unprotected today whether or not you migrate.
2. **Make restore verification also the real rehearsal.**
   - Restore into an isolated local PG with the same major version and extensions, then run the 19 migrations with `-1` against it.
   - This closes the data-dependent gaps an empty schema can't reveal: NOT NULL, UNIQUE and CHECK validation against existing rows, backfills, fence triggers on real data, and lock and duration behaviour.
   - You run this yourself; only pass/fail codes and SQLSTATEs come back to me.
3. **Define "verified" precisely:**
   - `pg_restore` exits 0 with zero errors
   - per-table row counts match the manifest
   - ACL spot-check: anon cannot execute the private RPCs
   - migration head matches
4. **Account for recovery point.** A dump taken hours before migration loses every write in between if you ever restore. Take a fresh backup immediately before migrating, with writes paused or with an accepted recovery-point window.
5. **Consider enabling PITR or a paid daily-backup tier for the migration window.** That is likely cheaper than relying solely on a self-managed logical dump.