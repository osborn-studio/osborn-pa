# Opus 5.5 release review — round 2

Source-only audit; no private data supplied.

# Second review: B1–B5 follow-up

I reviewed only the pasted source. I did not use any tools or run anything.

**Verdict:** B2, B3 and B5 are closed. B1 and B4 each still have one concrete hole. Both can cause a wrong or incomplete safety conclusion in production. Fix those two before `--execute`. Everything else is P1/P2.

---

## P0: blockers for `--execute`

### P0-1 (B1): `backend_settled()` can pass without checking anything when the connection goes through the pooler

**Where:** `release-pa-pinned-upgrade.py`, `backend_settled()`.

- The run is identified only by `PGAPPNAME`. `connection()` accepts any host on port 5432, which includes the Supavisor session-mode pooler.
- Nothing proves that the client's startup `application_name` reaches the backend's `pg_stat_activity`. PgBouncer-style poolers commonly don't forward it.
- If it doesn't reach the backend, `not exists(... application_name=run_name ...)` is true immediately.
- The timeout path then reads `history()` and may record `not_applied` while the orphaned backend is still running. That is exactly the case B1 was meant to prevent.

The reverse failure also exists. If the name does propagate and the pooler keeps the backend alive after the client dies, the backend never "disappears." Every ordinary failure, such as `lock_timeout`, then ends as `unknown_requires_reconciliation`. That is safe, but it makes the tool hard to use.

**Fix (outside the hashed bundle, recorded in the receipt):**

1. Prefix the mutating input with:
   ```
   set application_name = <run_name>;
   select pg_backend_pid();
   ```
2. On timeout, read the pid from `TimeoutExpired.stdout`, which may be bytes.
3. Settle on that pid. The condition should be: the pid is gone, or both `backend_xid` and `backend_xmin` are null.
   - Don't use `state`, `xact_start` or `query`. They are hidden for sessions owned by other roles. The read wrapper runs as `postgres` while `st_userid` is the session login role, so those columns would come back null and the check would pass without testing anything.
   - `backend_xid` and `backend_xmin` are visible to all callers.
4. Add a positive control in check mode. From a second connection, confirm you can see your own marker session by pid with a non-null `application_name`. Fail closed if you can't.

### P0-2 (B4): the caller-dependency guards skip policies on `storage` and `realtime` tables

**Where:** `pa_release_policy.py`, the `RLS_FUNCTION_CALLER_DENIED` and `VIEW_FUNCTION_CALLER_DENIED` blocks.

- Both blocks filter by the namespace of the **table or view** (`public` or `*_private`).
- A policy on `storage.objects` or `realtime.messages` that is `TO public/anon` and calls `public.my_workspace_ids()` is not examined.
- After this migration, anonymous storage or Realtime requests hitting such a policy would fail with `permission denied`.
- The backup excludes Storage, so the restore rehearsal and the anon smoke test structurally cannot catch this.

**Fix:** filter on the **referenced function's** namespace instead of the table's. Join `pg_proc` on `dep.refobjid` and require `nspname='public' or right(nspname,8)='_private'`. Scan policies and rewrite rules in all schemas. The guard already runs inside the production transaction, so widening it makes production itself the check. A read-only check-mode query for policies referencing the three OIDs with anon/PUBLIC roles would also surface this early.

---

## P1: fix before or alongside the release

1. **Rehearsed role attributes aren't bound to the evidence.**
   - `--postgres-role` JSON (createrole, createdb, bypassrls) shapes the rehearsal but isn't hashed into `restore-report.json`.
   - The executor's role query checks only `not rolsuper`.
   - Record the attributes in the report. Have the executor compare them with production `pg_roles` for `postgres`.

2. **SIGTERM leaves a live `psql` and a receipt stuck at `started`.**
   - Unlike the backup and verify scripts, the executor installs no handler.
   - `subprocess.run`'s child survives SIGTERM to the parent. No `finally` runs, and the orphan can still reach COMMIT.
   - Add the same `terminate` handler.
   - Make `--execute` refuse to start when any entry in `prior_receipts` has outcome `started` or `unknown_*`, unless history already equals `target` (the reconciliation path).
   - The EXCLUSIVE lock plus the in-transaction history guard prevent a double apply, but the operator record would be wrong.

3. **The receipt rewrite isn't atomic.** The final `receipt_path.open('w')` truncates and then writes. A crash at that point destroys the `started` record. Write to a temporary file, fsync, then `os.replace`.

4. **Every guard failure collapses to SQLSTATE `P0001`.** `VERBOSITY=sqlstate` keeps only the code, so the receipt can't say which guard tripped (history, definer exposure, RLS caller, view caller, new relation). Give each guard a distinct custom `errcode` (for example `PA001` through `PA006`) in `permission_guards` and `render_bundle`. This adds diagnosis without leaking data.

5. **The claims in B1 and B4 are not covered by tests.**
   - `test-pa-release-policy.py`:
     - The synthetic policies use `using(true)` and RLS isn't enabled, so `RLS_FUNCTION_CALLER_DENIED` and `VIEW_FUNCTION_CALLER_DENIED` are never exercised.
     - Add negative cases:
       - an RLS-enabled table with a `to public using (id in (select public.my_workspace_ids()))` policy;
       - a view granted to anon that calls `my_workspace_ids()`;
       - a policy on a non-`public` schema, once P0-2 is fixed.
   - `test-pa-release-evidence.py`:
     - Nothing covers attestation, the clean-checkout check, `REHEARSED_BUNDLE_CHANGED`, `PENDING_MANIFEST_MISMATCH`, `BACKUP_MANIFEST_CHANGED`, or the timeout, settle and outcome classification in `main()`.
     - Extract classification into a function and test it with a fake `query`. Cover four cases: timeout with backend alive, timeout with backend gone, nonzero exit, and history diverged.

---

## P2: hardening, fails closed today

- **Inconsistent file decoding.** The executor reads migrations with `read_text()`, which translates newlines and uses the locale encoding. The verifier uses `read_bytes().decode()`. CRLF or a non-UTF-8 locale gives a spurious `REHEARSED_BUNDLE_CHANGED`. Use `read_bytes().decode('utf-8')` everywhere, including the evidence test.
- **psql meta-commands aren't rejected.** `render_bundle` doesn't reject lines matching `^\s*\\`, so `\connect`, `\set ON_ERROR_STOP` or `\i` could leave the transaction. The input is hash-pinned, but this is a one-line fail-closed check.
- **Fragile guard truncation.** `existing_only` cuts the guard SQL at an exact indentation string. Build the guard from named fragments instead.
- **Overly strict `security_invoker` check.** It only matches `=true`. A view created with `=on` or `=1` is rejected. This is safe but may surprise you.
- **Weaker path check in the executor.** Its private-path check omits the cloud-sync roots that the verifier checks.
- **"Read-only" check mode may have a side effect.** Depending on the CLI version, `supabase db dump --linked --dry-run` can create or rotate a temporary login role. The read-only guarantee covers database DDL and data, not control-plane credentials.

---

## Confirmed closed

- **B2:** reconciliation is exact. It matches version, name and the single full statement element, re-runs the read-only definer and caller guard, and writes a receipt with `reconciliation: true`.
- **B3:** the evidence chain holds:
  - backup, manifest and restore report hashes are bound to a committed attestation;
  - the report binds the bundle, plan, executor and helper hashes;
  - timestamp ordering is checked, and the 1 h freshness bound applies on `--execute`;
  - a clean checkout is required.
- **B5:**
  - `set local role postgres` is the first statement inside `begin`.
  - The session and current roles are checked as non-superuser.
  - The connection is port 5432 with `verify-full` and a pinned CA hash.
  - Inherited `PG*` variables are stripped, and psql runs with `-X`.
- **B1 server side:**
  - Timeouts: `transaction_timeout` 150 s (production is PG17, enforced by the major-version match), `idle_in_transaction_session_timeout` 10 s, `lock_timeout` 5 s, and client timeout 180 s.
  - A 180 s client timeout against 150 s on the server gives the correct ordering.
  - Unknown outcomes stay `unknown_requires_reconciliation`.
- **Migration SQL:** revoke-then-grant, `search_path=''`, the null-identity check in `update_own_profile`, and the owner-isolation synthetic test are correct.

---

## Readiness

**Production execution (this runner, schema only):**
- Not ready until P0-1 and P0-2 are fixed.
- After that, and a fresh backup → verify → attest → execute cycle within 1 h, it is ready.
- Expect a short AccessExclusive lock on `workspace`, `workspace_member`, `content_item` and `grain` from the time `ALTER POLICY` runs until commit. It is bounded by `lock_timeout` and the transaction timeout.

**Wider feature activation is a separate gate.** This runner leaves flags and deployment unchanged. Before activating features you still need:
- client-level verification through PostgREST and Supabase JS that authenticated users can call the three RPCs, and that anonymous and public paths (share pages, storage buckets, Realtime channels) behave as intended;
- acceptance that rollback is forward-fix only: the backup excludes Storage, and restoring it discards writes made after the snapshot;
- sign-off on the RPO gap, which is the snapshot age (up to 1 h) plus the execution window.

## Disposition

The two P0 findings are addressed by an explicit SQL application marker, backend PID visibility probe and settlement gate, and by checking callers in all schemas that reference application functions. Added cross-schema negative tests. Role attributes are bound to the rehearsal; interrupted attempts block retry; receipts use atomic replacement; SQLSTATE codes distinguish failed guards. A third focused review is pending. No production approval is implied.
