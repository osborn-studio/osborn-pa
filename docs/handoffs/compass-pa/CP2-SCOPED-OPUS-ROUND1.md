# Scoped transport — Opus 5.5 round 1

Tool-less static review of the initial candidate, before the device-grant wrapper.

# Review: CP2 scoped materializer transport

**Verdict: REQUEST CHANGES.** I only reasoned over the pasted source. I did not run anything. `readJSON`, the modified Python tests, the SQL RPCs, middleware and hosting config were not supplied, so any claim that depends on them is marked as unverified.

Merge blockers are B1 and B2. B4 and B5 need to be verified or fixed. B3 blocks activation but not merge.

---

## Blockers

### B1. The route turns transport and grant failures into a code the client treats as "skip this item"
- `materialization-http.js:25`: an expired or not-yet-valid grant fails as `MATERIALIZATION_UNAVAILABLE`/503.
- `materialization-http.js:52`: every DB error the route doesn't recognise, including a PostgREST 5xx or a `.abortSignal` timeout returned as `{error}`, also becomes `MATERIALIZATION_UNAVAILABLE`.
- That string is on the Python client's allowlist. It is **not** in the stop set of `run_batch` (`knowledge-materialize.py`, the `if code in ('MATERIALIZATION_EPOCH_CHANGED','MATERIALIZATION_RPC_FAILED')` branch, around line 184). The loop therefore logs an error, sets `after = item`, and moves to the next item.

Consequences:
- **Grant expiry mid-batch:** every remaining item in the current page (up to 24) is recorded as an error and the cursor moves past it. The following `list` call fails and returns `next_after` beyond those items. An operator who resumes from `next_after` skips them.
- **Uncertain ack:** the 10s abort in `route.js` does not cancel the Postgres statement. An ack that commits after the abort reaches the client as UNAVAILABLE, and the client advances. That is not the "retry with identical bytes, never skip" contract the comment promises.
- **Inconsistent outcome for the same timeout:** if supabase-js *throws* on abort instead of returning `{error}`, `:56` responds `{message:'MATERIALIZATION_INPUT_INVALID'}`/503. The client maps that to `RPC_FAILED` and stops. So one failure produces opposite client behaviour depending on library error shape.

Under the service-role transport, an unknown DB error became `RPC_FAILED` and stopped the batch. This is a regression specific to the scoped transport.

**Fix:**
- The route should never mint a DB-owned code. Add route-owned codes, for example `MATERIALIZATION_GRANT_INACTIVE` (401) for the time window and `MATERIALIZATION_TRANSIENT` (503) for everything else.
- Forward a DB code only when `error.message` came back from PostgREST and exactly matches the allowlist.
- In the client, flip the logic: define a small set of *item-scoped continue* codes and stop on everything else.

### B2. Type confusion on `operation` bypasses the ack-specific checks
- `materialization-http.js:33`: `Object.hasOwn(fields, body.operation)` converts its argument to a string, so `operation: ["ack"]` passes.
- `:34`: `fields[["ack"]]` resolves to the ack field list.
- `:36`: `body.operation==='ack'` is false, so the device-scope check is skipped.
- `:44`: the hash validation and the addition of `p_device`/`p_snapshot_token`/`p_document_hash` are skipped.
- `:51` then calls `knowledge_materialization_ack` with only `{p_user,p_epoch,p_item}`.

Because the params are rebuilt server-side, this is not an escalation *if* PostgREST rejects the incomplete signature. If the ack function declares defaults for any of those parameters, it becomes a real boundary bypass. I can't check that from here.

**Fix:** reject unless `typeof body.operation === 'string'`, before `:33`. Add a test for `["ack"]` and `["list"]`.

### B3 (activation gate). No revocation that is independent of deployment
- The grant lives entirely in environment variables. Turning it off means redeploying *and* retiring or protecting every pinned deployment URL still serving the old env. Until then the bearer stays valid for up to 24h (`:25`).
- The only instant kill switch is bumping the epoch, which the doc itself discourages.
- A 24h maximum lifetime with env-only rotation means a redeploy every day. That creates operational pressure to fall back on the service-role path.

**Required before activation:** a DB-backed grant row holding token hash, device, epoch, `not_before`, `expires_at` and `revoked_at`. Check it inside the same transaction as each RPC, so revocation takes effect on the next call regardless of which deployment serves it. The machine-grant work in #64 may provide a reusable pattern.

### B4 (verify or fix). Mismatched UUID validators can stall the batch permanently
- The route's validator (`materialization-http.js:4`) requires version `[1-8]` and an RFC variant nibble.
- The Python client (`knowledge-materialize.py:23`) and Postgres accept any hex UUID.
- If any `item_id` breaks the route's rule (for example `md5(...)::uuid` or legacy-import-derived IDs):
  - `list` still returns it.
  - `snapshot` returns 400.
  - The client maps that to `RPC_FAILED`, stops, and reports the same `next_after`.
  - Every later run stops at the same item, so the batch is livelocked.
- The same applies to `p_after`.

**Fix:** either use the permissive lowercase 8-4-4-4-12 pattern (the DB is the authority), or prove that every materializable ID is RFC v1–8 via a DB constraint.

### B5 (verify or fix, if hosted on Vercel). Response size limit and timeout budget
- **Size:** the Python client allows markdown up to 3 MiB (`MAX_DOCUMENT`). Serialised as JSON, text heavy in newlines or quotes roughly doubles, and control characters grow sixfold. That can exceed the serverless 4.5 MB response cap.
  - The platform error is not JSON on the allowlist, so it becomes `RPC_FAILED`. The client stops on that item forever, the same livelock as B4.
  - The direct PostgREST transport did not have this limit.
  - **Fix:** enforce the serialised snapshot size on the server, below the platform cap, and return a distinct item-scoped code.
- **Time:** `maxDuration=15` equals the 5s body deadline plus the 10s DB deadline exactly, leaving no headroom. The DB timeout should be around 8s.

---

## Non-blocking issues

| Where | Issue |
|---|---|
| `materialization-http.js:25` vs `:26–28` | The grant window is checked before auth, so an unauthenticated caller can tell enabled/disabled and the window from 503 vs 401. Keep only the `ENABLED` flag check before auth and move the window checks after the token check. |
| `:56` | If `readJSON` throws with `publicMessage` but no numeric `status`, `Response.json(...,{status:undefined})` responds **200**. The client then fails closed at `LIST_INVALID`/`SNAPSHOT_INVALID`, but the route still reports success. Guard with `Number.isInteger(error.status)`. This depends on `readJSON`, which I haven't seen. |
| `:56` | The fallback message `MATERIALIZATION_INPUT_INVALID` on a 503 is misleading. |
| `route.js` | Aborting the fetch does not stop the Postgres query. The RPCs need a `statement_timeout`, and ack must be idempotent (the SQL is not shown). |
| `knowledge-materialize.py` `rpc_client` | `RPC_RESPONSE_TOO_LARGE` is raised inside `try` but escapes the `except` tuple. It is treated as a per-item error and the cursor advances. |
| `main()` binding | `project=url.rstrip('/')` is not normalised. Differences in case or an explicit `:443` produce a spurious `VAULT_BINDING_CONFLICT`, and a custom-domain migration orphans the root. |
| `main()` default | Flipping the default transport to `scoped` breaks existing service-role installs. They fail with `SUPABASE_URL_INVALID`, a misleading code on the scoped path. |
| Unverified | Whether Next middleware or Deployment Protection intercepts `/api/knowledge-materialization`, or lets another credential through. |

## Test gaps

- **Duplicate-key test proves nothing** (`knowledge-materialization-http.test.js`). `{"version":1,"version":1}` fails `exact()` on key count whatever the parser does. Use a full valid envelope with a duplicated `operation` or `p_device` instead.
- No test for an array or non-string `operation` (B2).
- No end-to-end `run_batch` test over the scoped transport in which the grant expires between items. It should assert that the batch stops with the cursor not advanced (B1).
- The HTTPS test stubs `rpc` and skips `route.js`. The real supabase-js abort error shape, returned vs thrown, is exactly where B1 diverges and it is untested.
- The Python tests weren't included, so I couldn't check the "no apikey header" or "redirect rejection" claims.

## Doc corrections (`CP2-SCOPED-TRANSPORT.md`)

- Expiry before the body is read returns **503 UNAVAILABLE**, not 401. Document that, or fix it together with B1.
- Remove "duplicate JSON keys" from the acceptance evidence until the test actually exercises it.
- State the UUID-shape and response-size assumptions (B4, B5), and list B3 explicitly as an activation precondition.
