# Claude Opus 5.5 — third review

Code/synthetic static review. Findings and proof gaps addressed in verification.

# Verdict: REQUEST CHANGES (narrow)

Both second-round blockers are fixed at the SQL and UI level. The repeated-bump preservation is correct, and so is the flag-independent withdrawal warning. What remains is mostly proof gaps in the new code, plus one behavioral gap in the cross-tab fence.

## Confirmed fixed

- **Repeated runtime bump.** With `new.confirmation_required` plus `and not suspended`, the trigger is idempotent. A second bump increments only the draft revision (3→4) and leaves `reading_action` untouched. Your test proves the full sequence: second bump, then suspended count still 1, `ACTION_CONFIRMATION_REQUIRED` on a stale complete, reaccept at rev 4, `action_create` at rev 5 returning the same id and the preserved result.
- **Warnings with the loop flag off.** The `actions_list` decoration comes from the reading RPC wrapper, gated by the inner owner/ledger checks. It exposes only booleans, not result text. The browser test covers loop-off, dismissing the dialog, and the draft staying `accepted`.

## Remaining blockers

### 1. Cross-tab stale-plan fence is passive, and the test may be vacuous

`actionFence` is per-tab, so another tab's clear never bumps it. The only protection is the post-plan `state` re-read in `loadPlan`. When that check fails, the function just `return`s:

- The previously rendered plan stays on screen.
- The old `snapshot` stays too, carrying the old epoch.

The tab then holds pre-clear state until the next error, and further actions fail with epoch/runtime errors instead of converging.

The assertion `region count === 0` only proves something if a plan region was visible before `releasePlan()`. The first tab has just finished its own clear, so the region may already be absent. In that case the test passes whether the late response was discarded or not.

**Fix:**
- In the stale branch, call `setPlan(null); setSnapshot(latest)` and reload actions for the new epoch.
- In the test, assert the region is visible (or that a specific old card exists) before releasing. After release, assert the tab shows the new epoch, e.g. a subsequent `换一批` succeeds.

`loadActions` has no equivalent epoch re-check. A list response committed just before the other tab's clear can still render pre-clear drafts. Apply the same `latest`-state check there, or share one helper.

### 2. Missing DB proof that edits on a suspended draft withdraw

Everything now depends on an invariant: every user write path sets `confirmation_required=false`. Any path that preserves the flag instead would be treated as a suspension, not a withdrawal. The riskiest cases are text edits, source revocation, and any `confirmation_required = confirmation_required` style update.

The consequence would be a changed draft text that later re-accepts and resumes an execution result bound to the old text.

**Required test:** runtime bump → suspended → `save` with edited text → assert the `reading_action` row is gone, and that `action_create` then yields a new id. Repeat for the source-revocation path if it updates `action_draft`. Alternatively, make `action_create` resume only if a stored draft content hash or revision matches.

### 3. Rollback for the wrapper migration

`20260925140000` moves and renames the original RPC and installs a wrapper, so its rollback must do three things in order:
1. Drop the wrapper.
2. Move `reading_access_v3` back to `public` and rename it.
3. Restore the `service_role` grant.

The recovery test only runs the `20260925120000` rollback on top of 140000. That leaves `reading_access_v3` orphaned and never exercises the 140000 rollback.

**Fix:** add or verify `supabase/rollbacks/20260925140000_brain_daily_actions.sql`, and exercise it before the 120000 rollback in the test.

## Non-blocking notes

- **Maintenance hazard.** A future `create or replace function public.brain_reading_access` would silently drop the decoration, and edits to reading logic must now target `brain_reading_private.reading_access_v3`. Add a comment in the migration and a one-line note in the handoff doc.
- **Unchecked sibling path.** Confirm that "撤销上一次明确操作" (undo) can never revert an acceptance, since it bypasses the `has_execution` confirm.
- **Accept path of the loop-off dialog is untested.** The test only dismisses it; accepting it should withdraw the execution and delete the result.
- **Minor.** `loadPlan`'s second stale check omits `pauseRequested.current`.

Items 1 and 2 are small and local. Once they are addressed and the 140000 rollback is verified, this is mergeable.
