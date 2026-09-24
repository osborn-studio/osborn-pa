# Claude Opus 5.5 — atomic migration and cleanup review

Model: `claude-opus-5-5`; source and synthetic tests only.

# Review: migration bundle and rehearsal cleanup follow-ups

**Verdict:** I found no hard blockers to committing this as a local rehearsal improvement. Two issues are worth fixing before commit because they affect the properties this change claims (F1, F2). **This is not production approval.** I did not run any tools; these findings come from reading the source only.

## Should-fix before commit

**F1. Cleanup state is recorded only after a command succeeds, so a timeout can orphan the cluster or mount without warning** (`run-pa-private-rehearsal.py`)
- `pg_ctl -w start` can time out or return non-zero while the postmaster keeps starting. `started` stays False, so no stop is attempted. The later `hdiutil detach` fails, then `-force` succeeds. The script sets `stopped = True` because nothing was started, so `ENCRYPTED_REHEARSAL_CLEANUP_INCOMPLETE` is never printed and a postmaster is left running.
- The same problem applies to `hdiutil attach`. If `subprocess` hits its 120s timeout (`TimeoutExpired`) after the volume actually mounted, `attached` stays False. Detach is skipped and `mount.rmdir()` fails. The run exits 1 without the INCOMPLETE message.
- Fix: decide what to clean up from observed state, not from flags:
  - attempt the stop if `(mount / 'pgdata' / 'postmaster.pid').exists()`;
  - attempt the detach if `os.path.ismount(mount)`.

**F2. The transaction-escape denylist misses common COMMIT variants** (`pa_migration_bundle.py`)
- The shape check only counts a bare `commit;` line.
- These pass straight through into the body and would silently commit partway through the bundle: `commit work;`, `commit transaction;`, `commit and chain;`, `end transaction;`, `end work;`, `abort;`, `prepare transaction`.
- Fix: add them to the escape regex:
  ```
  commit\b | abort\b | end\s+(?:work|transaction)\b | prepare\s+transaction | savepoint | release\b
  ```
  - `rollback` already matches `rollback to savepoint`.
  - Bare `end;` can't be banned because PL/pgSQL uses it to close blocks. Document that limit.
- Also consider adding `reset\s+all` and `select set_config('role'…`. The trust boundary is still the SHA pin, but the error name `MIGRATION_ROLE_OR_TRANSACTION_ESCAPE` implies broader coverage than the check provides.

## Test gaps (non-blocking, cheap to add)

**T1. The failure cases don't check which error occurred.** `success=False` passes on any error.
- Assert that stderr contains `injected_failure` for the ledger case and `MIGRATION_HISTORY_CHANGED` for the stale case. Neither needs private data.
- The later success of the identical bundle only indirectly proves the first failure came from the constraint.

**T2. "Stale history blocks before DDL" isn't proven by the test.** A guard that fires first and a rollback after DDL both leave `second_probe` absent.
- To distinguish them, put `select nextval('synthetic_seq')` in the body. Sequence increments survive rollback, so an unchanged value proves the body never ran.

**T3. No test covers a multi-file bundle where file 2 fails.** That case is the core "one transaction across files" claim: file 1's DDL must roll back.

**T4. The Python-only rejection paths are untested:** name invalid, shape unsupported (zero or two begins, trailing text), role/transaction escape, and each new F2 pattern.

**T5. Hygiene (minor):**
- Set `PGPASSFILE=/dev/null` so `~/.pgpass` is never consulted, which matches the "never reads cloud credentials" docstring.
- An exception raised by the `finally` drop masks the original assertion.

## Fidelity differences from the Supabase CLI

Document these rather than block on them.

- **`SET LOCAL` leaks between files.** A migration's `set local search_path/check_function_bodies/...` now persists into later files. Under per-file transactions it was scoped to its own file.
- **Enum values can't be used across files.** If one file runs `alter type … add value` and a later file uses the new value, the bundle fails with "unsafe use of new value", although it works under the CLI.
- **Transaction-end behaviour is batched.** Deferred constraints and triggers fire once at the end rather than per file, and locks accumulate across all files.
- **The `statements` column differs.** It stores the whole file as one element; the CLI stores split statements. Confirm that the verifier never compares this column against CLI-written rows.
- **Ordering isn't checked.** Versions within the list aren't asserted to be strictly increasing, or greater than the last `expected_versions` entry. The CLI rejects out-of-order migrations without `--include-all`, so this is a small divergence that fails open.

## Minor, rehearsal runner

- SIGHUP isn't handled. A second SIGTERM or SIGINT during `finally` can interrupt cleanup; ignore both once cleanup begins.
- `PA_RESTORE_DB_PASSWORD` in the child's environment is visible to same-user `ps eww`. That's acceptable for an ephemeral cluster, but worth a one-line note.
- If only the folder cleanup fails, the run exits 1 with no message.

## Confirmed sound

- **Guard design:**
  - exclusive lock taken before the guard;
  - exact array equality, including the empty case;
  - the guard is ordered before any body;
  - the dollar tag is a SHA of the content, with a conflict check;
  - literals are built only from regex-restricted values;
  - the shape check fails closed on single-line or variant `BEGIN`.
- **Without `ON_ERROR_STOP`:** psql keeps going after an error, but the aborted transaction turns the final `commit;` into a rollback, so the outcome is still safe.
- **Rehearsal runner:**
  - stop and detach attempts are independent;
  - a forced detach is tried as a fallback;
  - keys go only through stdin or an in-volume file;
  - the child verifier is killed when an exception propagates through `subprocess.run`.

## Disposition

- F1: cleanup is armed before attach/start, and observes mount/PID-file state; failures cannot silently skip stop/detach. Signals are ignored while cleanup runs; cleanup failures emit stable codes.
- F2: reject common transaction terminator/role-reset variants in the trusted bundle body, with negative tests. This remains a hash-pinned trusted SQL transformer, not a general SQL security parser.
- T1/T2/T3: assert expected failure messages, use a non-transactional sequence to prove stale-history rejection precedes body execution, and prove a second-file failure rolls back first-file DDL/history.
- T4: boundary tests cover invalid transaction shape, role escape, terminator variants and ordering.
- T5: synthetic test sets PGPASSFILE=/dev/null. Cleanup failures still fail the run rather than claiming successful cleanup.
- Fidelity: transaction-local settings, enum visibility, deferred checks and locks now span the bundle. All 20 pinned files are rehearsed together against the restored snapshot; future plans need a new rehearsal. Whole SQL files are stored as history array elements; only version history is compared, not CLI statement splitting.
- Ordering: files must be sorted and unique. Some pending versions intentionally precede already-applied versions (the reviewed --include-all situation); no false requirement that every pending version exceeds the remote maximum.
- The temporary local DB password is visible to same-user process inspection; this is not a hostile-host isolation mechanism. No production runner or deployment approval is inferred.
