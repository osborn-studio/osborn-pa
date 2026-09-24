# Claude Opus 5.5 — third review

Model: `claude-opus-5-5`. Source and synthetic fixtures only.

# Review: backup/restore tools and trigger ACL migration

**Verdict**

- **ACL migration and its fixture:** no blockers. Commit them.
- **The tools:** commit them only after the three small fixes in section A.
- **Rehearsal PASS as release evidence:** do not cite it until the ACL verifier gap in section B is closed.
- **Production:** not approved. The gates are in section D.

## A. Commit blockers (small)

1. **Repo hygiene**
   - Don't commit `scripts/__pycache__/`; add it to `.gitignore`.
   - Check that nothing under `docs/deployments/` contains a copied `manifest.json` or `restore-report.json`. The manifest holds private metadata: table names, row counts, role names and the recipient.
   - Link the evidence from `docs/README.md`, as AGENTS.md requires.

2. **Runner cleanup can leave the plaintext volume mounted.**
   - In `run-pa-private-rehearsal.py`, the `finally` block chains `run()` calls that raise.
   - If `pg_ctl stop` fails, `detach` never runs. The postmaster keeps serving the decrypted mount, and the original error is masked.
   - Fix: make each cleanup step independent. Try stop, then `kill -9` the postmaster PID from `postmaster.pid`, then always `hdiutil detach -force`, then unlink.
   - Print one stable code for anything left behind.
   - A leftover image is already crypto-shredded because the key lives only in memory. A leftover *mount* is not.

3. **The runner doesn't pin its interpreter or tools.**
   - It calls `python3` from `PATH`. `hashlib.file_digest` needs Python 3.11+, and macOS `/usr/bin/python3` is 3.9. Use `sys.executable`.
   - The verifier uses `psql`, `pg_restore` and `pg_controldata` from `PATH`, not the pinned `PG`. Set `env['PATH'] = f"{PG}:{env['PATH']}"`.

## B. Fix before citing a PASS as release evidence

4. **The ACL check can false-pass.** `before_functions` hashes only `pg_get_functiondef`, and that output does not include the ACL.
   - A pending migration that runs `grant execute on function <existing definer> to anon` leaves the hash unchanged, so it is never inspected.
   - Definer functions that were already exposed at restore time are also ignored.
   - Fix: check final state, not a diff. Every `prosecdef` function (`prokind in ('f','p')`) must be non-executable by PUBLIC, anon and authenticated, unless it is on an explicit `client_callable_definers` allowlist in the plan JSON. The plan's sha256 is already recorded, so the allowlist is covered.
   - Add a synthetic negative test: a migration that re-grants EXECUTE on an existing definer function must fail.

5. **New views are unchecked.** You set default grants `on tables` to anon and authenticated, and those also cover views.
   - A new view without `security_invoker=true` bypasses RLS on its base tables.
   - Fix: fail on any new `relkind in ('v','m')` that anon or authenticated can `SELECT` and that lacks `security_invoker`.

6. **Backup: reject the transaction pooler.**
   - If the CLI resolves to port 6543 or a transaction-mode pooler, `--snapshot` import can land on a different backend.
   - Assert direct or session mode (port 5432) in `connection()`.

## C. Advisory (non-blocking)

- **Session superuser.** Migrations run under `SET ROLE postgres`, but the session user is the local superuser. A migration containing `RESET ROLE`, `SET ROLE` or `SET SESSION AUTHORIZATION` would escalate. Grep the migrations for these and fail if found.
- **Missing role memberships.** The local `postgres` role lacks Supabase memberships such as `anon`, `authenticated` and `service_role`. This errs toward false failures, not false passes, so it is acceptable, but document it.
- **Applied-migration drift.** For migrations already applied, compare `supabase_migrations.schema_migrations.statements` to the repo file contents. That catches files edited after they were applied.
- **psql vs the CLI.** The rehearsal applies migrations via psql, and `supabase db push` has different transaction semantics. For example, `CREATE INDEX CONCURRENTLY` or explicit `begin/commit` behave differently. Note this as a limitation, or grep for `concurrently`.
- **Unauthenticated archive.** age is not sender-authenticated, and the manifest is unsigned. That is fine for local restore. If an archive is ever a candidate for restore *to production*, sign the manifest (`ssh-keygen -Y sign` or minisign).
- **`ask()` framing.** It assumes single-line results. This holds now because `json_agg(json_build_object(...))` emits no newlines, but it is fragile. A comment or a sentinel line would help.
- **Trigger migration.** A direct call to a trigger function already errors outside trigger context, so the exposure was low-impact. The revoke is still correct.
  - Match the repo's convention for explicit `begin/commit` in migration files.
  - Confirm `20260924140000` sorts after the migration that creates `pa_bridge_scope_move_guard`; `PENDING_MANIFEST_MISMATCH` will enforce plan inclusion.
- **Fixture.** It fails loudly, which is good. If service_role can't see or update the row because of RLS, or the row is missing, the re-raise surfaces it. Confirm the `test-postgres.sh` change actually invokes it in CI.

## D. Production deployment gates (separate approval)

1. Take a fresh encrypted backup, then get a runner PASS using the fixed verifier (items 2–5) against that same archive, close to deploy time.
2. Check that Storage and cluster roles are covered by Supabase PITR or daily backups. This tool excludes them.
3. Run `supabase db push --dry-run` and confirm it lists exactly the plan's migrations, in order.
4. After deploy, run the same final-state definer and view ACL query against production and record the result in `docs/deployments/`.
5. Get explicit human approval for the push. Nothing here grants it.

## Host disposition

- A1: Python caches ignored; documentation indexed; no backup manifest, data, role inventory or restore receipt tracked.
- A2: stop and detach cleanup attempts are independent; forced detach is attempted; cleanup failure blocks success. An arbitrary PID is not killed from an unvalidated PID file.
- A3: driver uses sys.executable and pins PG17 tool PATH.
- B4: function fingerprint now includes ACL and owner, including procedures, so an ACL-only change is checked. Baseline exposed definers are counted locally and production_release_approved is always false. A reviewed full final-state allowlist is still required for production; this trial is only migration-change acceptance.
- B5: new client-readable views without security_invoker are rejected.
- B6: backup rejects non-session port configurations.
- D: no production approval inferred. User already authorized publication, but technical gates must actually pass; no repeated permission request replaces verification.

These corrections follow this review and are not represented as having been approved by it.
