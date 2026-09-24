# OSBORN PA P0/P1: second independent audit (`codex/p0-p1-completion`)

**Scope.** I read only the sources you pasted. I used no tools and ran no tests. Where I say "passed," I am repeating your report.

These files were not in the paste, so the claims that depend on them are marked **unverified**:
- `/api/life-horizon/daily-decision`
- `life-horizon-v2-adapter.js`
- `DecisionCard.jsx`
- `product-metrics.js`
- `services/energy.js`
- the learning rollback SQL
- the runbooks
- the Reader v1 `reading_access_v1` body

**Verdict on the candidate: approve for a default-off merge.** No candidate-level correctness blocker remains. One claim conflicts with the code (C1) and needs a decision before any `learning_evaluate` call. One claim is not supported by the evidence given (C2). Production rollout stays blocked on the gates you listed and on items G1–G4 below.

---

## Status of the prior blockers

| # | Status | Basis |
|---|---|---|
| B1 notify auto-enable | **Resolved** | `GET` checks `cronAuth`, then returns `200 {status:'disabled'}` unless `NOTIFY_CRON_ENABLED==='on'`. `POST` reads `type` from the query string, so `GET → POST` routes correctly. `POST` is not flag-gated, which is unchanged behaviour. The GCP-vs-Vercel choice remains a production gate. |
| B2 bundle gates | **Resolved for bundling. Partly regressed for audit (C1).** | SQL requires runtime `bundled_artifacts` ⊇ {baseline, candidate} and checks `generation` and `manifest_hash`. JS passes `REGISTRY` after `...v`, so the client cannot override it, and it runs `preflight`. Prune now deletes only `hold` receipts and strips `stats` from the rest. The Reader-clear trigger, however, deletes promote/rollback receipts outright. |
| B3 stub-only SQL | **Resolved, with caveats (T1)** | Real migrations, real reducer events, 60 authorized sources, dedupe, promote, rollback, bundle rejection and clear erasure. The browser test proves `plan.epoch` exposure reaches SQL. |
| B4 exposure/clear race | **Resolved by construction** | `brain_learning_access` mutations take `pg_advisory_xact_lock(18673921,4)`, the same lock `brain_reading_access` takes for every Reader action including clear and restore, plus `account FOR UPDATE`. An exposure cannot interleave with a clear. No concurrency test exists; the argument is structural. |
| B5 stuck LH clear | **Resolved** | `clear_begin` is re-entrant (`coalesce(clearing, …)`) and erases rows immediately. Every request reconciles `state.clearing` by advancing the ledger with the stored ID. `clear_receipt` covers a lost response. See L3 for one residual edge. |
| B6 ledger namespace | **Resolved** | The route rejects a missing LH namespace or key and rejects equality with the Reader's. `deletionLedger` rejects the reverse. `mapped` only exposes renamed `LH_*` keys, so there is no fallback to `process.env.BRAIN_READING_*`. |
| B7 generic generation | **Accepted as transport-only, but the stated basis is incomplete (C2)** | See C2. |

**Prior High items**

- **H1 client clock:** resolved. `issuedAt` now comes from `serverNow` and is checked against DB `now()`.
- **H2 timezone:** resolved for case (`utc`→`UTC`). Whether aliases are resolved depends on the JavaScript engine (C3).
- **H3 status lock:** resolved. Status no longer takes a lock, and exposure uses the same lock class Reader already uses.
- **H4 re-exposure:** resolved. Ordering is now `(value is null), observed_at desc` and the window starts at `served_at`.
- **H9 feedback UI:** partial. Per-decision readback was added. The daily card still shares `feedbackState`, and `retry_pending_action_first` still renders as a generic error.
- **H10 retention:** resolved. Each account is tried per-account, lock-busy accounts are skipped and reported, and the two prune jobs run independently.
- **H5 metrics, H6 energy, H7 rollback SQL, H8 LH_RUNTIME_GENERATION runbook:** unverified. I did not see those sources.

**Prior Medium items**

- HMAC domain separation: resolved (`lh-owner/2` and `lh-generation/2`).
- Client first-submit race: resolved (`inFlight` coalescing).
- "Replay denied after 90 days": I withdraw this finding. The generation and event rows are pruned at the same 90-day boundary, so no stored receipt exists to replay.
- Status passthrough: mostly resolved, because the ledger now wraps its failures as 503.

---

## Claimed facts that conflict with the code

### C1. "Pruning retains minimal non-statistical promotion metadata" is true for prune, false for clear
`purge_learning` runs:

```sql
delete from brain_reading_private.policy_operation
 where actor=new.user_id and receipt->>'criteria_version'='explicit-outcomes/1';
```

This removes every promote and rollback receipt. `verify-brain-learning-real.mjs` asserts that the count is `0` after clear.

`policy.artifact` is not reverted by clear. After an automatic promotion followed by a Reader clear:
- the policy stays on the candidate;
- learning is silently disabled;
- no record remains explaining why.

That contradicts the prior gate "keep an audit record of every automatic policy change for longer than 30 days."

**Decision needed before any `learning_evaluate`.** My recommendation: on clear, run `update … set receipt = receipt - 'stats'` instead of deleting. The remaining request and receipt hold only the request ID, generation, runtime generation, manifest, bundled artifacts, decision, active artifact and criteria version, and none of that is personal.

If you instead decide that erasure takes precedence, write that into the spec. Also make clear revert `policy.artifact` to `last_good`, so the policy does not keep an unexplained state.

### C2. The B7 correction confuses request payload with response content
It is true that the v1 request body is only `{date, timezone, now}`; `TodayCommandCenter.jsx` shows this. That does not show the v1 response was generic. The route resolves the session user and, according to the component header, runs `buildDailyDecision + toCloudSummary`. It may load goals, schedule or health data on the server.

The v1 UI also renders `topFocus`, `scheduleSummary`, `knowledgeBrief` and `knowledgeCandidates`. I cannot see whether `buildCloudSafeDecisionV2` produces any of those.

The correction holds only if `/api/life-horizon/daily-decision` does not read per-user data on the server, which is **unverified**.

This is not a candidate blocker, because the canary is explicitly transport-only and the `template_id='daily-default/2'` label marks the data. It does block any statement that enabling v2 leaves the owner's Today content unchanged.

### C3. "Timezone aliases canonicalize" depends on the engine
`resolvedOptions().timeZone` always normalises case. Under the ECMA-402 time-zone canonicalization change, however, engines that implement it return the case-normalised *input* identifier. For example, `Asia/Calcutta` may stay `Asia/Calcutta` instead of becoming `Asia/Kolkata`, and `Etc/UTC` may not become `UTC`.

Add a unit test for `UTC`/`utc`/`Etc/UTC` and `Asia/Calcutta`/`Asia/Kolkata` on the deployed Node version. Alternatively, weaken the claim to "case-normalised."

The practical impact is low, because one device reports a stable `getTZ()`.

---

## Remaining concrete items

### Must decide or fix before learning evaluate runs (not a candidate-merge blocker)
- **C1**, above.
- **G-H7.** Confirm that the learning rollback SQL or runbook includes an explicit `rollback` control step. That source was not supplied, and C1 makes the step more important.

### Medium
- **M1. Partial v2 success falls through to v1.**
  - **Where:** `TodayCommandCenter.jsx` `fetchDecision`.
  - **What happens:** if `generate` succeeds but either `read` then fails (a transient 503, for example), the single `catch` runs. It disables feedback and replaces the persisted v2 decision with a v1 one. The generation is left orphaned and the page flickers.
  - **Fix:** wrap the readback in its own try. On failure, keep the v2 payload with feedback enabled and show the prior value as unknown.
- **M2. `purge_learning` has global side effects.** Any user's account epoch or runtime change sets `learning_config.enabled=false` globally. The change is not recorded in `policy_operation` and does not bump `policy.generation`. This is harmless while Reader is owner-only, but record it in the receipt or audit so an operator can see why learning turned off.
- **M3. The daily and decision cards share one feedback status line.** A decision verdict still shows as "saved" under the daily card, and a pending retry of a different value renders as a generic error.

### Low
- **L1. Evaluate skips a hard-coded manifest check.** Every other `evaluate` writer also checks `pol.manifest_hash` against the `6036…` constant. The JS `MANIFEST_HASH` equality gives an equivalent guarantee, so this is only for consistency.
- **L2. `brain_learning_prune` rewrites old receipts daily.** It updates every old non-hold receipt on every run. Add `and receipt ? 'stats'`.
- **L3. A concurrent clear can report failure for a clear that completed.** If two tabs clear with different event IDs, the loser gets `410 epoch_stale` although the clear happened. The client could call `state()` on a 410 from clear and treat an advanced epoch as success.
- **L4. Every LH request is expensive.** Each one runs `ledger.latest`, `restore`, `prune` and `state` before the action, which is three RPCs plus one external call per Today load. This is acceptable for an owner canary; note it before any wider rollout.
- **L5. The disabled GET response looks like success.** When the flag is off, `GET /api/notify` returns `{ok:true}` with 200. That is fine, but monitoring cannot tell it apart from a delivery. The `status:'disabled'` field is the only signal.

### Test-evidence caveats (T1): state these precisely in the evidence record
- `insert into auth.users values(uuid)` implies a single-column stub `auth` schema. The app migrations are real; the Supabase `auth.users` table is not.
- The learning test inserts plans directly instead of through `service.plan` commit. The browser test covers the real commit-to-exposure path, so the combination is sufficient.
- The test calls the RPC directly with `bundled_artifacts` it supplies itself. It does not exercise `createPolicyControl` (the spread order, `preflight` or `RUNTIME_STALE`). Confirm a unit test covers that JS layer.
- No concurrency test exists for B4; the argument rests on the shared lock.
- The `finally` block restores the policy but leaves the synthetic owner's rows in place. That is fine for a disposable DB and must not run against a shared one.

---

## Production gates
These are yours, which I agree with, plus four from this review:

- Writer host and permissions, and the exclusive directory switch.
- The GCP vs Vercel reminder choice. Keep `NOTIFY_CRON_ENABLED` unset until it is decided.
- An independently verified production ledger and account-erasure restore process.
- Real-material and multi-day acceptance.
- **G1:** C1 resolved and the learning rollback runbook verified before any `learning_evaluate`.
- **G2:** C2 verified before any statement that enabling v2 does not degrade the owner's Today content.
- **G3:** a cron count and plan-limit check including `life-horizon/retention`.
- **G4:** the prior unverified items (H5 metrics fix, H6 external energy callers such as bots outside `apps/web`, H8 runbook warning) checked against the actual files.

This review does not replace running the DB and browser suites against the frozen hash. The "passed" results above are as you reported them.