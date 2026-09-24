# Scoped transport — Opus 5.5 round 2

Actual response model: `claude-opus-5-5`; tool-less static review.

# Second static audit: scoped materialization transport (default-off)

This is a static read of the files you pasted. I executed nothing. The PostgreSQL fixture results are your report, not something I verified.

## Verdict

**Mergeable as a default-off candidate. No concrete blockers.**

Your stated fixes are present and look correct in the code. Nothing below needs to change before merge. Several items should be tracked before activation.

## Fix verification

| Prior finding | Status in code |
|---|---|
| Transport failure advanced the cursor | Fixed. Every route error outside the Python `allowed` set becomes `MATERIALIZATION_RPC_FAILED`, which is in the stop list. This covers `TRANSPORT_UNAVAILABLE`, `RESPONSE_TOO_LARGE`, `UNAUTHORIZED`, `SCOPE_MISMATCH`, `INPUT_INVALID`, 3xx (via `NoRedirect`) and timeouts. The cursor stays at `after`. `HTTPError` is caught before `URLError`, so the subclass ordering is correct. |
| Operation arrays bypassed the branches | Fixed. The `typeof body.operation!=='string'` and `Object.hasOwn(fields, …)` checks run before indexing, and `__proto__`/`constructor` cannot match. |
| Revocation was env-only | Fixed. Details under the SQL review below. |
| UUID mismatch | Fixed. The JS, Python and SQL paths all take lowercase, version-agnostic UUIDs. Postgres `::uuid` output is lowercase, so the Python `snapshot.get('user_id') == user` comparison holds. |
| Response budget | Fixed. `reply()` throws inside `try`, and the catch path emits a small 503 body. Python maps it to `RPC_FAILED`, so the client stops. |
| Timeout | Fixed. Worst case is about 5 s body read plus 8 s RPC, which is under `maxDuration=15`. The Python client's 20 s timeout is above the server's worst case. |

## SQL review (`20260924230000_materializer_device_grants.sql`)

I found no correctness bugs. Specific checks:

1. **Privileges**
   - The schema, the table, and PUBLIC, anon and authenticated access are all revoked. Service role is revoked on the schema and the table.
   - The wrapper is `SECURITY DEFINER`, owned by the migration role, which also owns the private table. RLS without policies therefore does not block it, because the owner bypasses RLS unless `FORCE` is set.
   - The explicit `revoke … from public,anon,authenticated` on the function neutralises Supabase's default function privileges in `public`.
   - A re-run of `create or replace` keeps the ACL, and the revoke/grant statements are idempotent.
2. **`search_path=''`**
   - The row type and every table and function reference are schema-qualified.
   - The builtins it uses (`clock_timestamp`, `jsonb_*`, `array_agg`) resolve through the implicit `pg_catalog`.
3. **Revocation locking**
   - An operator `UPDATE … SET revoked_at` takes `FOR NO KEY UPDATE`, which conflicts with `FOR SHARE`. Revocation therefore waits for in-flight wrapper transactions.
   - A caller blocked behind the revocation re-fetches the newest row version under READ COMMITTED (EvalPlanQual). `g` then carries the committed `revoked_at`, so the call is rejected.
   - This matches the concurrency result you reported.
4. **Key-set check**
   - `array_agg(k order by k)` is compared against the literal arrays.
   - Every key shares the `p_` prefix, so the order is the same under C collation and under ICU/glibc collations that ignore punctuation. For example, `p_device` sorts before `p_document_hash` either way.
   - A JSON `null` for `p_after` still appears in `jsonb_object_keys` and casts to a NULL uuid. That is correct.
5. **Scope re-derivation**
   - The underlying RPCs are called with `g.user_id`, `g.capture_epoch` and `g.device_id`, not with the request values.
   - The request-value comparison is only a consistency check, so the database is the authority even if the route's env is stale.
6. **`lock_timeout='2s'` as a function `SET` clause**
   - It also applies to the nested `FOR SHARE` on `knowledge_capture_account`/`content_item` and to the `FOR UPDATE` on `articles_queue`. Before this change they had no lock timeout.
   - A timeout produces 55P03, which becomes a 503 and then `RPC_FAILED`, and the client stops. This is safe and retryable.
7. **Aborted fetch**
   - `AbortSignal.timeout(8000)` does not cancel the database transaction, so an ACK can commit after the client has seen a 503.
   - The retry is idempotent: the queue insert uses `on conflict do nothing` plus an equality check, and the receipt is an upsert. The client re-sends identical bytes because the cursor did not advance.
8. **Unreachable fall-through**
   - The second `CASE` has no `ELSE` and no trailing `RETURN`. Both are unreachable because `p_operation` is already validated.

## Non-blocking issues to track before activation

1. **The Python default transport changed to `scoped`.**
   - Any existing operator job that relied on the implicit service-role path will now fail closed with `MATERIALIZER_TOKEN_REQUIRED` or `SUPABASE_URL_INVALID`. No data is at risk.
   - An existing bound vault also fails `VAULT_BINDING_CONFLICT`, because the binding stores the origin.
   - Confirm no scheduled job depends on the old default, or record the change in release notes.
2. **Migrations may auto-apply on merge.**
   - If CI or the Supabase integration applies migrations on merge to `main`, this one lands on merge, not at the "reviewed backup/migration process" the handoff describes.
   - It is inert without grant rows, but the handoff wording should match reality.
3. **Head-of-line block from the response budget.**
   - JSON escaping can inflate a 2 MiB body well past 4 MiB. Control characters become `\u00XX`, which is 6×.
   - Such an item stops every run at the same cursor indefinitely. This is safe but not live.
   - The handoff says it "needs operator handling", but there is no documented procedure yet.
4. **Revocation and expiry look like transient failures.**
   - `MATERIALIZATION_GRANT_INACTIVE` is not allowlisted, so the client sees `TRANSPORT_UNAVAILABLE` and then `RPC_FAILED`.
   - A revoked device will look like a flaky network and retry forever.
   - Consider allowlisting it later, still as a stop code, for operator clarity.
5. **Revocation is not monotonic.**
   - Nothing stops `revoked_at` from being set back to NULL, and nothing enforces a single active grant per `(user_id, device_id)`.
   - Only database operators can write the table, so this is policy rather than an exploit.
   - A trigger rejecting `revoked_at` from non-null to null would make the documented rule enforceable.
6. **Service role can still call the underlying RPCs directly.**
   - `knowledge_materialization_{list,snapshot,ack}` are still granted to `service_role`, so the device grant is not a boundary for anything else holding that key. The handoff already acknowledges this.
   - Retire the grant when the service-role transport is retired.
7. **Pre-existing, not introduced here:**
   - `SNAPSHOT_CHANGED` on ACK advances the cursor after a file was written.
   - The next run of that item then ends in a permanent `LOCAL_CONTENT_CONFLICT`.
   - Worth a follow-up ticket; not part of this diff.
8. **Documentation drift in `CP2-SCOPED-TRANSPORT.md`:**
   - The Acceptance section says "Database response is synthetic; existing CI RPC tests cover SQL". The final section claims real PostgreSQL tests of this migration. Reconcile the two.
   - "The route's fixed RPC/owner/device/epoch checks enforce scope" predates the database grant. The database now also enforces scope and is the authority.
   - The full web suite count (5,185) was recorded before the response-budget change, and only the focused suite (38) ran after it. Rerun the full suite before recording it as merge evidence.
9. **Test gaps.**
   - No route test covers an unallowlisted database error such as `GRANT_INACTIVE` or a 55P03 lock timeout. Mapping both to 503 is currently implicit.
   - I did not see the Python stop-without-advance tests for `TRANSPORT_UNAVAILABLE` and `RESPONSE_TOO_LARGE` in the pasted code, so I cannot confirm they exist.
10. **Middleware and deployment.**
    - I cannot see any `middleware.js` or `/api` auth wrappers. The local `POST=503` check suggests nothing intercepts the route, but confirm this on the deployed build before activation.

## Still gated, as you stated

Application activation, OS identity isolation, restore-time grant revocation, legacy writer and credential retirement, and exclusive-root approval all remain gated. Nothing in this diff changes those gates. With the env unset, the route returns 503 before reading auth or the body.
