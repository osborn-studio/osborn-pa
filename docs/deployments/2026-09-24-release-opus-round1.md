# Opus 5.5 release review — round 1

Source-only audit; no private data supplied.

# Production migration candidate review: `release-pa-pinned-upgrade.py` + bundle/policy + ACL migration

**Verdict: not ready to execute as written.** The atomic core is sound. Four issues need fixing first: the lost-response handling, the freshness and evidence binding, the check for callers of revoked functions, and the already-applied reconciliation. A fifth depends on code I can't see.

**Scope:** I reviewed only the four files shown. I did not see the 21 other migrations, the rehearsal runner, the verifier, or `backup-pa-encrypted.py:connection()`. Nothing here implies production approval.

## What holds up

- **No double apply.** The bundle takes an exclusive lock on `schema_migrations` and compares the exact version array inside the transaction. Two concurrent runs, or a rerun after a lost response, cannot apply twice.
- **Atomic rollback.** With `ON_ERROR_STOP`, a failure anywhere (DDL, history insert, `after_sql` exposure guard, or the COMMIT itself) rolls back everything. That includes data drift after the backup that breaks a new constraint.
- **Escaped commits would fail the rehearsal.** The `ON COMMIT DROP` temp table acts as an accidental sentinel. A stray top-level `END;` in a migration would drop it, and `after_sql` would then fail. Because the rehearsal runs the same bundle, it would catch this.
- **Trigger comment is correct.** Postgres checks EXECUTE on a trigger function when the trigger is created, not when it fires.
- **Receipt creation is sound.** It uses `O_EXCL` with mode `0600`, and the in-transaction history guard backs up the pre-flight history check.

## Blockers

**B1. After a lost response, the receipt can wrongly say `not_applied`.**
- On a timeout or interrupt, `subprocess.run` kills psql. The `finally` block then reads history immediately.
- The old backend may still be running, or committing if COMMIT was already sent. A plain SELECT is not blocked by an EXCLUSIVE lock, so it sees the pre-commit state.
- The receipt then records `not_applied` even though the migrations may commit moments later.

Fix:
- Add `set local idle_in_transaction_session_timeout='10s'` to the bundle. Also add `transaction_timeout` if the server is on PG17.
- Use a unique `PGAPPNAME` per run, such as `pa-release-<receipt-ts>`.
- On a nonzero exit or a timeout, poll `pg_stat_activity` (bounded) until no other backend with that name remains.
- Only then classify the outcome. If the backend can't be confirmed gone, record `unknown_requires_reconciliation`, never `not_applied`.

**B2. `ALREADY_APPLIED` matches on version numbers only, exits 0, and writes no receipt.**
- A non-atomic `supabase db push` of different file contents with the same versions would be accepted as this release.

Fix:
- For each new version, check that `name` matches and that `statements` has exactly one element whose sha256 equals the pinned file text.
- Write a reconciliation receipt that references the `started` receipt.
- Rerun the definer and ACL exposure checks read-only. The new-relation check can't be replayed without the pre-transaction snapshot.

**B3. The freshness control and the evidence chain can be forged by editing files.**
- `created_at` and `migration_versions` come from `manifest.json`, which nothing hashes. Editing `created_at` makes an old backup pass the 1h check.
- `restore-report.json` never records the rendered bundle hash, so "the same bundle ran in rehearsal" is inferred, not proven.
- The release receipt doesn't bind the manifest or rehearsal report it relied on.

Fix:
- The rehearsal writes `manifest_sha256`, `bundle_sha256`, the backup `created_at`, and `rehearsal_completed_at` into the restore report.
- The release script compares all four and records `restore_report_sha256` and `manifest_sha256` in its own receipt.
- For tamper evidence, commit the receipt hashes only (no private data) under `docs/deployments/`.

**B4. Revoking EXECUTE can break callers at runtime, and the catalog guard doesn't test behavior.**
- After this, every SECURITY DEFINER function in `public`/`*_private` outside the three approved ones is not executable by `authenticated`.
- Any RLS policy, view, or invoker function reached by `anon` or `authenticated` that calls such a function will now fail with 42501 instead of filtering rows.
- One likely case: a policy written `TO public` that uses `my_workspace_ids()` now errors for `anon` instead of returning no rows.

Fix:
- In `after_sql`, raise if any `pg_policy` applying to `public`, `anon`, or `authenticated` has a `pg_depend` edge to a `pg_proc` that those roles can't execute. Do the same for views via `pg_rewrite`.
- In the rehearsal, add smoke queries that run `set local role anon` and `set local role authenticated` (the latter with `request.jwt.claims`) against every exposed table and the three RPCs.
- If the rehearsal already does this, B4 drops to "confirm".

**B5 (conditional). `set role postgres;` runs as a separate statement before `begin`.**
- The role check, the history reads, and the bundle all assume a session-mode connection.
- If `connection()` doesn't enforce session mode (host and port 5432, not 6543), a transaction-mode pooler can run the role change and the transaction on different backends.

Fix: emit `set local role postgres` right after `begin`, and assert the pooler mode in code. The role check should also test `session_user`, not only `current_user` after `SET ROLE`.

## Optional improvements

**Robustness**
- Treat any psql WARNING as a failure in both rehearsal and release, for example "there is no transaction in progress".
- Add a check after each migration that the transaction ID is unchanged, so an escaped commit is detected where it happens.
- Reject backslash lines in migration bodies. Better, send the bundle through a driver's simple-query protocol, which avoids psql meta-commands and `:var` interpolation entirely.
- Rewrite the final receipt atomically (temp file, `fsync`, rename, `fsync` the directory). Also record the psql exit code, the stderr sha256 (not its contents), the observed history, and the server version.
- Derive the 180s subprocess timeout from the rehearsal's measured duration. With a 60s per-statement timeout and 21 migrations, the current cap can fire mid-transaction, which leads straight into B1. Also check how long hot tables stay under ACCESS EXCLUSIVE locks.
- Build the `psql` environment from an allow-list: drop `PGOPTIONS`, `PGSERVICE*`, and `PGSSL*` overrides.
- Check the backup directory's owner UID, and the modes of the manifest and report files.

**Policy coverage**
- Existing relations are not rechecked. Catch RLS being disabled on them and new `anon`/`authenticated` grants by diffing `relacl` and `relrowsecurity`.
- Sequences, foreign tables, and other PostgREST-exposed schemas are not covered.
- Require `search_path=""` in `proconfig` for every app definer function.
- Revoke the default privileges that grant EXECUTE on future functions.

**Content (verify)**
- `my_writable_workspace_ids` accepts only `('writer','admin')`. Confirm the full set of `workspace_member.role` values; an `owner` role would lose write access.
- `pg_timezone_names` is scanned on every `update_own_profile` call. This is a minor performance cost.

**Provenance**
- `hashlib.file_digest` needs Python 3.11 or later. On older Python it fails closed, but with an unclear error.
- History rows store the whole file as a single statement, where the Supabase CLI stores split statements. Tools that only read versions are unaffected; document the difference.
- Record whether HEAD is reachable from `origin/main` as evidence only, not as a new gate.

## Disposition

B1-B5 corrections are implemented in the candidate and submitted for a second review.
They are not retroactively approved by this report. See the release-runner document.
