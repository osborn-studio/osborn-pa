# Claude Opus 5.5 — second review

Code/synthetic static review. Remaining findings addressed in round 3.

# Final review: daily actions after the fixes

I was wrong earlier. `service.state()` calls `sync()`, which reconciles the independent ledger through `restore` before it reads `state`. The earlier "state without ledger" finding (B1) is withdrawn.

The rest checks out:
- `brain_daily_access` takes the same lock order: advisory lock, then `policy FOR UPDATE`, then the capture account, then the account row.
- It checks clearing, epoch, runtime generation and policy inside the transaction.
- Execution data now exists only in the private tables.

Two concrete issues remain. Both are in the new restore-suspension path.

---

## B1 — A second runtime-generation bump destroys "preserved" results

**Where:** `withdraw_daily_action()` together with PR68 `clear_actions()`.

What happens across two runtime bumps before the owner re-accepts:

1. **First bump.** `clear_actions` sets `confirmation_required=true` and `status='draft'`. The old value was false, so the trigger takes the suspend branch. The execution is suspended and the result is kept. This part is correct.
2. **Second bump.** `clear_actions` runs its update again, because the draft's status is not `'deleted'`. This time `old.confirmation_required` is already true, so the suspend branch is skipped. The next condition, `new.status<>'accepted' or new.confirmation_required`, is true. The trigger then deletes the suspended `reading_action`, its result and its receipts.

**Why it matters:** The rollout doc says: "Results are preserved under that gate … until renewed acceptance and execution confirmation." The UI text also says the old result is only hidden for now (暂不展示). Two restores, or a restore followed by a generation-bumping redeploy, before the owner acts is a realistic sequence. It silently loses the owner's recorded outcomes. None of the listed tests cover it: backup restore, wrong generation, and clear/create race all involve at most one bump.

**Fix:** Make suspension idempotent. Key it on the new state only:

```sql
if tg_op='UPDATE' and new.confirmation_required then
  update brain_reading_private.reading_action set suspended=true, revision=revision+1
   where user_id=old.user_id and epoch=old.epoch and draft_id=old.id and not suspended;
  return null;
end if;
```

The withdrawal branches stay correct:
- PR68 `actions_save` and `actions_delete` always write `confirmation_required=false`.
- Edit, dismiss, reopen and delete still reach the delete branch.
- An epoch change still reaches it through `tg_op='DELETE'`.

The `and not suspended` guard stops the revision from being bumped repeatedly.

**Test to add:** Run two runtime bumps back to back, then re-accept and confirm the draft. Assert:
- the action has the same `id`;
- `result` is preserved;
- a completion from before the restore fails with `REVISION_CONFLICT` or `ACTION_CONFIRMATION_REQUIRED`.

This migration has not been applied anywhere yet, so fixing it now is cheaper than writing a follow-up migration.

---

## B2 — The withdrawal confirmation skips the one case where results are hidden

**Where:** `BrainReadingToday.jsx`, `saveAction` and the draft-status buttons.

After a restore, the draft shows as `status='draft'` with `confirmation_required`. The UI offers three buttons on it: 修改行动草稿 (edit), 采纳 (accept) and 放弃 (dismiss). On the server:
- **Edit:** saving with `status:'draft'` writes `confirmation_required=false` and `status<>'accepted'`, so the trigger deletes the suspended execution and its result.
- **Dismiss:** saving with `status:'dismissed'` deletes them the same way.

On the client, neither path asks for confirmation:
- The edit check requires `a.draft_id===x.id && !a.suspended`, so it excludes suspended executions.
- `status==='dismissed'` is never checked at all.

So the only withdrawal that actually destroys hidden results needs no confirmation. The suspended card even tells the owner to review the draft (请核对…), which invites exactly that edit.

A related gap appears in the documented rollback. With `BRAIN_DAILY_LOOP_ENABLED` off, `loop` is null, so `deleteAction` and reopen show no warning, even though dormant results still exist and get deleted.

**Fix:**
- Server: have `actions_list` return `has_execution` (and optionally `execution_suspended`) for each draft. That way the warning does not depend on the loop flag or on `loop_state` loading successfully.
- Client: ask for confirmation on every non-accept transition of a draft where `has_execution` is true: edit-save, dismiss, reopen and delete.

This blocks enabling the loop flag. It does not block merging while the feature stays dormant.

---

## Check before deploy (not a code defect)

- **Cron frequency on Vercel:** `vercel.json` now schedules an hourly cron. On the Vercel Hobby plan, crons more frequent than daily fail at deploy time, even though the route returns `disabled`. Confirm the project's plan, or check that `workflow-integrity` asserts the plan.
- **Migration order with PR69:** make sure PR69's migration does not re-wrap `public.brain_reading_access` with a timestamp later than `20260925140000`. `brain_daily_access` resolves `public.brain_reading_access` dynamically, so it would pick up whichever wrapper was applied last. Also make sure the operator's migration inventory applies them in the same order as a fresh apply.

## Non-blocking (don't hold on these)

- **Whitespace validation:** JS `trim()` and SQL `btrim()` handle whitespace differently. JS is stricter, so nothing unsafe gets through. The stored result may keep leading or trailing tabs.
- **Retry on a disabled flag:** `DAILY_LOOP_DISABLED` returns 503, which the UI treats as transient and offers "retry". The retry can never succeed.
- **Plan collision:** if the cron and the page commit a plan at the same moment, one gets a write-revision conflict (`REVISION_CONFLICT`) and the day shows as failed. The page compensates and the next cron retries, so this matches the doc.
- **Dead branch:** `task_status==='deleted'` in `DailyActionPanel` can never occur.

## Verdict

**Request changes (small).**
- **B1** is a data-loss bug in migration SQL that contradicts the documented recovery guarantee. It is a one-condition trigger fix plus one test, so fix it before merge.
- **B2** has to be fixed before `BRAIN_DAILY_LOOP_ENABLED` is ever turned on.

The rest of the batch looks sound as reviewed:
- ledger sync;
- in-transaction fencing;
- lease, midnight and plan-id stability;
- one execution per draft;
- result revision checks and replay;
- clear, epoch and restore purge;
- a new ID after withdrawal, with stale completions rejected;
- the private-only storage boundary;
- the scheduler's owner scoping.
