# Claude CLI Opus 5.5 — closure review

# Closure review: personal article notes

**Verdict: no unresolved code blockers.** B1, B2 and B3 are closed in the code. There is one test-evidence gap for B2, below.

## Code: closed

- **B1 (invalid Unicode):** `validText` uses the `u` flag, so valid surrogate pairs such as emoji pass and lone surrogates and `\u0000` are rejected before the RPC.
  - JS length and trim checks are stricter than PG's `char_length` and `btrim`, so anything JS accepts, PG also accepts. No 400 or 503 split remains.
  - The client runs the same check before creating `pending`.
- **B2 (GET row locks):** GET reads from one snapshot with no row lock. A concurrent owner change can only return the note to the owner as of that snapshot.
- **B3 (conditional ownership/archive):**
  - PUT takes `FOR NO KEY UPDATE`, which serializes it against concurrent PUTs, owner changes and deletes.
  - Under READ COMMITTED, the recheck on the reassigned row drops it, so the caller gets `NOT_FOUND`.
  - The trigger's delete runs inside the reassigning transaction, so it rolls back with it.
  - `KEY SHARE` or `SHARE` would not have been safe: the first misses owner changes, the second lets two PUTs race into the upsert. The chosen lock mode is correct.
- **Uncertain save / reload:**
  - The fieldset is locked while a save is uncertain, so the replayed payload always matches the draft.
  - `load(true)` keeps the draft. A late commit of the abandoned request is caught by CAS, so the worst case is a duplicate identical write.
- **Handler:** the error mapping, session-only auth, origin check and response headers are all consistent with the RPC.

## Closure evidence: one gap

**The B2 regression test cannot fail on the regression it is meant to catch.**
- The probe inserts into `dependent`. That foreign-key check takes `FOR KEY SHARE`, which only conflicts with `FOR UPDATE`.
- If GET went back to `FOR SHARE` or `FOR NO KEY UPDATE`, the test would still pass.
- **Fix:** make the probe conflict with every row-lock mode, for example:

  ```sql
  set lock_timeout='200ms'; select 1 from saved_urls where id='{saved}' for update nowait;
  ```

  Keep the existing FK insert if you want that behaviour documented too.

## Optional, not blocking

The concurrent-CAS test can pass without truly overlapping, because run one after the other it produces the same one-success, one-conflict result. To make it deterministic:
1. Open a holder transaction that runs a PUT and stays open.
2. Assert that a second PUT with `lock_timeout='200ms'` fails with `lock_not_available`.
3. Commit the holder and assert that the second PUT now gets `VERSION_CONFLICT`.

Host disposition: added the suggested FOR UPDATE NOWAIT probe while the GET transaction remains open. Native PostgreSQL regression passed. The optional fully deterministic waiter test is not claimed; existing concurrent invocations verify one success and one conflict.
