# Opus 5.5 release review — round 3

Source-only, no private data supplied.

# Release runner security review: REQUEST_CHANGES

I found no P0s. Three P1s remain, all within the four focus areas. Everything else is P2 or residual. This review covers only the source shown; `render_bundle` and `backup-pa-encrypted.connection()` were not shown, so two findings are conditional on them.

---

## P1-1: The PID marker is emitted outside the migration transaction, and the probe cannot detect transaction pooling

**Where:** `release-pa-pinned-upgrade.py`, `instrumented = "set application_name=…;select 'PA_RELEASE_PID:'||pg_backend_pid();\n" + bundle`

**Problem:** The PID is read in an autocommit statement before the bundle's `BEGIN`. Settlement is correct only if every later statement runs on that same backend, which only session-mode pooling guarantees.

The probe is meant to prove session affinity, but it can pass under transaction pooling:
- On a lightly loaded pooler, the `SET`, the PID select and the `pg_sleep` may all happen to land on the same server connection.
- A pass therefore doesn't prove the connection is pinned.
- In the real run, the bundle transaction could then land on a different backend. `backend_settled(pid)` would poll an idle, unrelated backend, report `settled`, and classify `not_applied` while the real transaction is still able to commit. That is the exact false negative this runner exists to prevent.

**Fix:** Emit the marker as the first statement inside the bundle's transaction, then keep the probe as defense in depth.
- Do it inside `render_bundle` so that `bundle_sha256` and the rehearsal still cover it. Prepending it at execute time would diverge from the rehearsed bundle.
- Once the PID comes from inside the transaction, pooler mode no longer matters for settlement.
- Optionally, also assert in `connection()` that the target is the session-mode port or the direct host.

## P1-2: The role check verifies `current_user` after forcing it, so it is partly tautological and does not bind the principal that runs the DDL

**Where:** `query()` read-only path (`set local role postgres`), the `role` check, and the mutating path (no `set role`)

**Problem:**
- Every read-only `query()` runs `set local role postgres` first. As a result:
  - `attributes['role'] != 'postgres'` can never fire.
  - `rolsuper`, `rolbypassrls` and the other attributes compared against `migration_role_attributes` describe `postgres`, not the connecting login.
- The only check on the actual login is `session_superuser`.
- A non-superuser login that is a member of `postgres` passes every check.
- The mutating path sends the bundle without `set role`. Unless `render_bundle(migration_role='postgres')` emits `set local role postgres` itself, DDL runs as `session_user`. New objects, including `SECURITY DEFINER` functions, would then be owned by a principal that was never rehearsed.

**Fix:**
- Add `session_user` to the attribute JSON and require `session_user = 'postgres'`, or record the exact login role in the rehearsal and compare against it.
- Inside the mutating transaction, after the marker, add a guard in `render_bundle`:

  ```sql
  do $$ begin
    if current_user <> 'postgres' or session_user <> <expected> then
      raise exception using errcode = 'PA000';
    end if;
  end $$;
  ```

  This binds the role inside the transaction that actually commits, not in a separate session.

## P1-3: A timeout with no server-side bound leaves settlement unreachable and locks held (conditional on `render_bundle`)

**Where:** `except subprocess.TimeoutExpired`, followed by `backend_settled(pid)` with a 30 s window

**Problem:**
- After the client timeout (180 s), `psql` is SIGKILLed but the backend keeps running. It only notices the dead client when it next reads or writes.
- The most likely cause of a production timeout is a lock wait on `ALTER`/`CREATE POLICY`. A backend queued for `AccessExclusiveLock` blocks every later reader of that table until the wait ends.
- The runner only watches for 30 s, then records `unknown_requires_reconciliation` and exits. The blocked backend stays in place, so production stays degraded until someone intervenes by hand.
- This fails closed on correctness, but the settlement path does not actually settle.

**Fix (either one closes it; both is better):**
1. Have the bundle start with `set local lock_timeout = '…'` and `set local statement_timeout = '…'`, with the total bounded well below the 180 s client timeout. The backend then aborts itself before the transport gives up. Verify this in the rehearsed bundle hash.
2. On timeout, run `pg_cancel_backend(pid)`, escalating to `pg_terminate_backend(pid)`, guarded by `pid = X and application_name = run_name`. Then run the existing settle loop. Termination before `COMMIT` rolls back; termination during `COMMIT` resolves one way or the other, and `classify_history` observes which.

If `render_bundle` already sets both timeouts below 180 s, downgrade this to P2 and keep fix 2 as hardening.

---

## Verified as correct (no change needed)

- **Settlement predicate (`backend_xid`/`backend_xmin`):**
  - `psql` sends one statement at a time, so a killed client cannot cause further statements, including `COMMIT`, to run.
  - Any in-flight `COMMIT` has an xid, so it reports as unsettled.
  - A backend that is idle in transaction with no xid, or blocked in a no-snapshot `LOCK`, can never reach `COMMIT`.
  - Given P1-1 is fixed, the predicate is sound. Checking `xact_start is null` would be equivalent and simpler, but that is optional.
- **PID reuse:** If the PID is reused by another active backend, settlement fails closed (`unknown`).
- **Timeout output:** `backend_pid` handles bytes, which is what `TimeoutExpired.stdout` carries on POSIX. If `psql` buffers stdout to the pipe, the probe's `select()` fails closed first, so a passing probe also shows the marker is flushed.
- **SIGTERM/SIGINT during execute:** `run()` kills the child, `finally` records `unknown`, and the original exit re-raises.
- **Cross-schema dependency guards:**
  - PA004 (policy→function via `pg_depend`, `polroles` including PUBLIC=0) and PA005 (view→function) now join the table or view from any schema.
  - The new `external_fixture` tests exercise both.
  - Invoker-side `EXECUTE` semantics for plain views are correct.
- **PA003** catches PUBLIC grants via `aclexplode`/`acldefault`, including on approved OIDs, and correctly excludes extension-owned functions.
- **Receipts:**
  - Written with `O_EXCL` and 0600, then replaced atomically.
  - An unreadable or `started` prior receipt blocks re-execution.
  - `classify_history` never maps an unsettled backend to `not_applied`.

## P2 / residual (not blocking)

- **Schema allowlist:** PA003/PA006 cover only `public` and `*_private`. A definer function in a newly created schema escapes the guards. It isn't reachable by `anon`/`authenticated` without an explicit `GRANT USAGE`, hence P2. A deny-list of managed schemas would be more robust than a name convention.
- **Existing objects:** PA006 checks only new relations. `ALTER TABLE … DISABLE ROW LEVEL SECURITY` on an existing table, or dropping `security_invoker` from an existing view, passes. Snapshotting `relrowsecurity`/`reloptions` in `pa_release_prior_objects` would close this.
- **Transitive dependencies:** PA004/PA005 see only direct `pg_depend` edges. Invoker functions called inside a referenced function are not traversed.
- **Materialized views:** PA005 includes `relkind 'm'`, whose functions run at refresh time, not on SELECT. This is a false positive that fails closed.
- **Concurrent runners:** Two runners can both pass the prior-receipt scan before either writes. This is safe only if the bundle re-checks history under a lock inside the transaction; a `pg_advisory_xact_lock` in the bundle would make that explicit.
- **Tests:** `test-pa-release-reconcile.py` covers only the pure functions. Before merge, add a native-local test in the `test-pa-release-policy.py` style. It should kill `psql` mid-transaction, both before and during a long statement, and assert that the settle-then-classify sequence yields `not_applied` or `committed` and never a false `not_applied`. It should also cover the P1-2 in-transaction role guard.

## Disposition

P1-1: moved the deterministic PID marker inside the shared rendered transaction, included in its hash and private rehearsal. Connection also pins session port 5432; the probe establishes visibility, not pooling mode.

P1-2: conditional finding already addressed: render_bundle emits SET LOCAL ROLE postgres immediately after BEGIN. Added an explicit in-transaction current_user guard. The temporary managed login intentionally differs from postgres; requiring session_user=postgres would reject the supported connection without improving the effective DDL role binding.

P1-3: conditional finding already addressed: shared renderer sets lock_timeout=5s, statement_timeout=60s, idle_in_transaction_session_timeout=10s and PG17 transaction_timeout=150s, below the 180s client bound. No broad backend termination added.

New native-local interruption tests and a fresh hash-bound private rehearsal are required before execution.
