# OSBORN PA P0/P1 candidate audit (codex/p0-p1-completion)

**Scope:** I reviewed only the diff text you supplied. I used no tools and read no other repository files. Some code the diff depends on was not visible: `ledger.js`, `state.js`, `policy.js`, the existing Reader migrations, the body of notify `POST`, the `useCallback` deps in `TodayCommandCenter`, the rest of `DecisionCard`, and `resolve-user.js`. Findings that depend on those files are marked **verify**. The `git status` listing was truncated, so there may be `skills/life-horizon/scripts/` changes I did not see.

**Verdict:** REQUEST CHANGES. The branch has seven blockers. Four more gaps must close before any owner canary.

---

## Blockers

### B1. The notify `GET` fix silently turns on production reminder delivery
- **Where:** `apps/web/app/api/notify/route.js` (the new `export const GET = POST`) and `apps/web/vercel.json`.
- **Evidence:** Vercel cron sends `GET`. Before this change the route exported only `POST`, so Next returned 405 and the two notify crons did nothing. After deploy, morning and evening deliveries start firing.
- **Why it blocks:** `P0-P1-ROLLOUT.md` says the choice between Vercel and GCP reminders is still waiting on the user, and that the GCP reminder token is valid for the same bot. This change makes that choice implicitly and will likely send duplicate reminders.
- **Test gap:** `notify-cron.test.js` only checks the unauthenticated 401 path. It never checks that an authenticated `GET ?type=morning` reaches the correct branch. If `POST` reads `type` from the JSON body, every cron run returns 400 (**verify**).
- **Fix:** put the `GET` export behind an explicit flag, or leave it out of this branch until the scheduler decision is recorded.

### B2. W4b automatic promotion bypasses the existing activation gates
- **Where:** `supabase/migrations/20260924130000_brain_policy_learning.sql`, in the `evaluate` branch: `update brain_reading_private.policy set artifact=target,generation=generation+1`.
- **Evidence:**
  - Manual activation in `control.js` checks `REGISTRY.some(x=>x.artifact===v.target)` (`POLICY_NOT_BUNDLED`) and requires `reason:'owner_reviewed'`.
  - The SQL path hardcodes the `baseline` and `candidate` hashes and writes the artifact directly. Nothing checks those hashes against the JS `REGISTRY`, `CANDIDATE` or `BASELINE` at evaluate time.
  - If the code is rolled back to a bundle without the candidate, the cron can still promote to an artifact that is not bundled.
  - Any invariants that `brain_policy_access('activate')` enforces are skipped: write_revision, pin invalidation, audit reason (**verify** in the existing migration).
- **Audit loss:** `brain_learning_prune` deletes every `policy_operation` row with `request->>'action'='learning_evaluate'` after 30 days. That includes the only record of automatic promotions and rollbacks.
- **Fix:**
  - Have the SQL return a proposed decision. JS then verifies bundle membership and applies it through the existing activate/rollback RPC with an automation reason.
  - Or pass the allowed artifacts from JS and assert them in SQL.
  - Only prune evaluate receipts whose decision is `hold`.

### B3. W4b SQL is only proven against a hand-written stub schema
- **Where:** `apps/web/scripts/test-brain-learning-db.mjs`.
- **Evidence:**
  - The test creates its own simplified `policy`, `account`, `plan`, `event` and `policy_operation` tables and a stub `source_authorized`.
  - Against the real migrations, `test-brain-reading-db.mjs` only asserts `learning_enabled === false`.
- **Assumptions that are therefore unverified against production:**
  - The positional `insert into brain_reading_private.policy_operation values(p_actor, rg, id, p_input, receipt, now())` has no column list, so it breaks if the real column order differs.
  - `plan.served_at` and `plan.result->>'expired'`.
  - `event.input->>'plan_id'` and `event.input->>'target'`.
  - The `acct.state` target key format `["article_value","<hash>"]`, which must match exactly what `state.js` writes with no whitespace.
  - `policy.traffic_class`.
- **Other missing tests:** there is no HTTP test for `action:'exposure'` and no browser test for the `IntersectionObserver` exposure path. Execution item 8 claims "Postgres/HTTP/browser tests".
- **Unverified client field:** `BrainReadingToday` sends `plan.epoch`. If the plan response has no `epoch`, every exposure fails validation with 422, is swallowed by `.catch`, and retries forever. Learning then sees zero exposures.
- **Fix:** run the promote, rollback and exposure scenarios on the real migrated schema, and add an HTTP test and a Chromium test for exposure.

### B4. An exposure written during a Reader clear can survive the clear
- **Where:** `brain_learning_access`, which reads the account with a plain `select * into acct ... where user_id=p_actor`.
- **Evidence:** the race runs as follows:
  1. Transaction T2 (exposure) reads `acct.epoch=1`.
  2. Reader clear T1 updates `account.epoch=2`. The `purge_learning` trigger deletes exposures, and T1 commits.
  3. T2 inserts an exposure row with `epoch=1`.
- **Result:** personal data remains after a clear. It is only removed by the next learning call for that user or by the 30-day prune.
- **Also verify:** `purge_learning` is `AFTER UPDATE` only. If Reader restore reconciliation deletes and reinserts account rows, exposures are never purged.
- **Fix:** read the account with `for share`, or take Reader's per-user lock. Also make the insert conditional: `insert ... select ... where exists(select 1 from account where user_id=... and epoch=...)`.

### B5. A failed LH clear can wedge the account permanently
- **Where:** `apps/web/app/api/lib/life-horizon-v2/service.js` (clear branch) and the `clear_begin` branch in `pa_lh_access`.
- **Evidence:**
  - `clear_begin` commits `clearing=eventId` before `ledger.advance`.
  - If `advance` fails, a retry only succeeds with the same `eventId`. The feedback client has no `clear()` method and does not persist that ID.
  - Any other `eventId` returns `event_conflict`. `feedback` and `read` return `epoch_stale`, and `state` returns `available:false` forever.
  - The unit test "clear does not complete when independent ledger advance fails" asserts this stuck state but never tests recovery.
- **Privacy:** rows are not deleted by `clear_begin`. Deletion only happens when a later `restore(epoch+1)` runs for that same user. If the user never comes back, the data stays until the 90-day prune.
- **Ambiguous success:** if `advance` succeeds and the response is lost, the retry returns 410 `epoch_stale` for a clear that actually completed.
- **Fix:**
  - Make `clear_begin` re-entrant while `clearing` is set: accept a new ID or return the stored one.
  - Delete the feedback, generation and state rows inside `clear_begin`.
  - On retry, treat "ledger is already at epoch+1" as success.

### B6. LH and Reader ledger separation is documented but not enforced
- **Where:** `apps/web/app/api/life-horizon/v2/route.js`, the `mapped` env block.
- **Evidence:** the docs require a different namespace and index key for LH, but nothing checks it. If `LH_LEDGER_NAMESPACE` or the index key equals the Reader's, an LH clear calls `ledger.advance` on the shared namespace. The Reader's next `sync` then sees a newer epoch and wipes all Reader data, and the reverse also happens.
- **Also verify:** `deletionLedger(env)` must not fall back to `process.env.BRAIN_READING_LEDGER_*` when an `LH_LEDGER_*` key is missing. If `LH_RUNTIME_GENERATION` is unset, `mapped` gets `undefined`, and the fail-closed behaviour depends on code I cannot see.
- **Fix:** assert that the namespace and index key are non-empty and differ from the Reader's. Return 503 if they don't.

### B7. Turning LH v2 on degrades the owner's daily decision and makes the feedback data meaningless
- **Where:** `TodayCommandCenter.jsx` (`fetchDecision`) and `service.js` (generate).
- **Evidence:**
  - With v2 enabled, `setDecision(payload)` replaces the v1 decision with `buildCloudSafeDecisionV2({date, timezone, now})`. That call has no goals, health, schedule or knowledge input, so it produces fixed `daily-default/2` templates.
  - The rollout doc admits this, but an owner canary would collect feedback on generic templates. The resulting data cannot measure the real product and cannot seed W4b-style learning.
- **Default-off state also changed for everyone:**
  - Every Today load now makes an extra v2 request. For every non-owner user that request returns 503.
  - All users see "反馈存储暂不可用。" and the feedback controls are disabled.
  - The route should return `200 {available:false}` when the feature is disabled, and the client should skip v2 until `state` says it is available.
- **Fix:** do not gate the canary on this generator. Either persist the IDs for the real v1 decision, or accept that the canary only validates the transport.

---

## High

1. **Client-supplied `issuedAt` breaks when the device clock is wrong.** Files: `protocol.js` (`at > now+60000`), `pa_lh_access` (generate), `TodayCommandCenter.jsx`.
   - A client clock more than 60 s ahead fails every generate with 410. The failure is silently swallowed into the v1 fallback, so that device never gets feedback.
   - After a failure, `generationRequest.current` is not cleared, so every non-fresh retry reuses the rejected request.
   - Fix: let the server issue the timestamp, or derive expiry from the generation's `created_at`.
2. **Daily target key is not canonical.** `'daily:'||date||':'||timezone` treats `UTC`, `utc` and `Etc/UTC` as different targets. That gives several independent CAS chains and several saved choices for the same day. Canonicalize with `Intl.DateTimeFormat(...).resolvedOptions().timeZone` in `validate`.
3. **Learning status now takes a global lock on every Reader load.** `brain_learning_access` takes `pg_advisory_xact_lock(18673921,4)` and `select ... policy for update` before it branches on action. `createService.state` now calls `status` for every user, including non-operators, on every load. That serializes Reader state globally and contends with policy operations. Browser-driven `exposure` calls take the same lock. Fix: branch on `status` and `exposure` first, use `for share`, and use per-user locks.
4. **Re-exposure erases outcomes in evaluate.** The `distinct on (artifact, body_hash) ... order by observed_at desc` picks the latest exposure. If the rating was attributed to an earlier plan (`e.input->>'plan_id'`), the rating is dropped. Order by `value is null, observed_at desc` instead. Ratings given in the first second after display (`created_at < observed_at`) are also dropped.
5. **`readMetricPages` can report truncated data as complete.** In `product-metrics.js`, the last page's limit is `min(pageSize, maxRows-rows.length)`, but the early exit compares against `pageSize`. With `maxRows=1200, pageSize=500`, the third page returns 200 rows and the function reports `complete:true`. The defaults (10000/500) happen to avoid this. Compare against the actual limit.
6. **Strict energy validation may break existing callers.** In `services/energy.js`, `"5"` is now a 400. Range inputs and Telegram parsing usually produce strings. Audit every caller of `upsertEnergyEntry` before deploy (**verify**).
7. **The learning rollback SQL does not restore the baseline.** `supabase/rollbacks/20260924130000_brain_policy_learning.sql` disables learning but leaves `policy.artifact` on the candidate if automation already promoted it. The recovery runbook needs an explicit `rollback` control step.
8. **Bumping `LH_RUNTIME_GENERATION` wipes all LH feedback.** `restore` deletes everything when `rg > a.runtime_generation`. That is intended after a DB restore, but it is a hazard for any other reason to bump the value. Call it out in the runbook.
9. **Decision feedback UI is misleading.**
   - `DecisionCard` sets `disabled` but styles the buttons with `buttonStyle('ghost', busy)`, so they don't look disabled.
   - The daily and per-decision feedback share one `feedbackState`, so "已保存到账户" under the daily card can describe a decision verdict.
   - Saved decision verdicts are not read back on reload.
   - A pending retry for a different value shows "retry the same action" without saying which action is pending.
10. **Retention cron is fragile.** `pa_lh_prune` locks every account in one transaction, each with `lock_timeout 5s`. If one lock is contended, the whole prune fails, and `brain_learning_prune`, which runs after it, is skipped too. Run them independently and loop per account.

## Medium / Low
- **HMAC key reuse:** `LH_HMAC_KEY` produces both `ownerScope` and the generation digest with no domain separation. `ownerScope` is a stable pseudonym that survives clears and appears in `sessionStorage` keys.
- **Status passthrough:** the route catch returns `e.status || 503`, so an arbitrary upstream error with a `status` field (for example a ledger provider 401) leaks its HTTP status.
- **Replay can be denied:** the idempotent replay lookup in `pa_lh_access` runs after target validation, so replaying a decision older than 90 days returns `target_denied` instead of the stored receipt.
- **Race in the client:** concurrent first submits for the same target both run `read` before `pending.set`. The result is two event IDs and a 409. The UI guard uses a stale closure over `feedbackState`.
- **Metrics v2 is inert:** the route never passes `firstCaptures`, so `rate` is always `null` in production. That is honest, but should be labelled.
- **Cron limits:** there are now seven crons. Check the Vercel plan's cron limit.
- **Docs hygiene:**
  - AGENTS.md says handoffs belong in `docs/agent-handoffs/` and should be indexed from `docs/README.md`. These files are in `docs/handoffs/compass-pa/` and the index is not updated.
  - The execution doc embeds absolute home paths and a LaunchAgent label.

---

## Missing production gates (beyond those already listed in ROLLOUT.md)
- A flag or an explicit decision for notify `GET` activation (B1).
- A runtime assert that the LH and Reader ledger namespaces are separate (B6).
- Keep automation in evaluate-only mode until B2 is fixed. It should never apply a promotion through a path without the bundle check.
- Real-schema W4b DB tests, plus HTTP and browser exposure tests (B3).
- The DB and browser scripts need `127.0.0.1:55439` and `LH_BROWSER=on`. Show that they run in CI or record that they ran manually against the frozen hash.
- Keep an audit record of every automatic policy change for longer than 30 days.

## What held up
- The per-owner advisory lock gives serialized CAS. Idempotent receipts are keyed on exact request equality, and the SQL re-checks the epoch on every mutation.
- `exact()` key validation, duplicate-key-strict JSON and the stream byte limit with a timeout are in place.
- Origin and `Sec-Fetch-Site` checks, `no-store` plus `Vary: Cookie`, and sanitized error bodies are correct.
- The v1 echo feedback path is no longer used for saves.
- Energy handling now keeps a genuine zero separate from missing data.
- Metrics use null denominators.

**This review does not close the Opus 5.5 gate by itself.** It is based on a partial view of the diff, and the **verify** items need the actual files.
