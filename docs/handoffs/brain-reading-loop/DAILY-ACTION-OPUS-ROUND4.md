# Claude Opus 5.5 — closure conditions

Code-only review. The two final conditions below are verified by the host native
browser/PostgreSQL run recorded in DAILY-ACTION-VERIFICATION.md.

## Verdict: CHANGES REQUESTED (condition 1 only). Conditions 2 and 3 are closed.

### (1) Passive stale-plan/list handling: **not closed**

**Blocker A: the browser test still can't tell whether the new code works.**
The late plan is held, then the second tab clears through the UI. That clear posts `brain-personal-clear`, so the first tab's `invalidate()` bumps `actionFence`. When `releasePlan()` fires, `loadPlan` returns at the first `fence!==actionFence.current` check. It never reaches the new post-plan `state` reconciliation.

So the test still exercises only the BroadcastChannel path you already had. If you deleted the new reconciliation in `loadPlan` and `loadActions`, it would still pass. The case the reconciliation exists for is a clear or runtime bump with no broadcast: another device, a server-side restore, or a closed channel. That case is still untested.

Fix: keep the existing broadcast case, and add a variant that clears with no broadcast. While the plan is held, clear server-side through `service`/`handler` instead of the second tab. Then release the plan and assert:
- the plan region count is 0,
- the actions list is empty,
- the next `plan` call carries the new epoch.

Optionally add a mutation check: stub the state re-check to return the stale snapshot and confirm the test fails.

**Blocker B: `loop_state` sits outside the reconciliation window.**
In `loadActions`, the `state` re-check runs before `loop_state` is fetched. Suppose a no-broadcast clear lands between that re-check and the `loop_state` response. The fence is unchanged, so `setLoop(l)` commits loop data from the old epoch. This is the same passive gap, one call later.

Fix: fetch `list` and `loop_state` first, then do one `state` re-check, then commit `actions`, `unavailable_count` and `loop` together. Cover it in the same no-broadcast test by asserting the daily panel shows no old tasks or results.

Non-blocking: the `daily` result in the mount effect is assigned but never used.

### (2) Suspended draft edit withdraws the result: **closed**

- The generation-4 edit of a suspended draft brings the `reading_action` count to 0.
- Re-accepting and creating again yields a new id with `result` null.
- The earlier re-accept without edit at generation 3 still preserves the result and keeps the same id.

That covers the edit-versus-reconfirm distinction.

Optional: replay the original `action_create` `request_id` after the edit and assert it cannot resurrect `recoveryExecution.action_id`.

### (3) Explicit daily wrapper rollback: **closed**

The drop order is correct: wrappers, then `v3` renamed and moved back to `public` with privileges restored, then triggers and functions, then tables in dependency order (`action_receipt` → `reading_action` → `daily_run`). The test runs this rollback before the base rollback and checks the prior draft contract.

Two small suggestions:
- Before running the base rollback, do one draft save or accept through the restored RPC. This proves the restored function body doesn't reference dropped objects. Currently only `list` is exercised.
- If migration `140000` added columns or constraints to `action_draft`, drop them in this rollback. The base rollback's table drop currently hides any leftovers.

### Approval condition
Approve once the no-broadcast browser case (A) and the `loop_state` ordering fix (B) land and the native DB/browser run passes.
