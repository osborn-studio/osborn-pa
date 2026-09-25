# Claude Opus 5.5 — first challenge

Tool-less static review of code and synthetic fixtures. Superseded findings are
resolved/disputed in DAILY-ACTION-VERIFICATION.md; this is not activation approval.

# Review: PA daily reading → action loop

**Verdict: request changes.** With all flags off, the batch is mostly inert, and the new triggers are no-ops until `reading_action` rows exist. Two parts are live even with flags off:

- the static copy changes in `BrainReadingToday.jsx`;
- the hourly cron entry, which safely returns `disabled`.

Five blocking issues need fixing before any activation. Three of them also affect the merge, because they change the semantics of the merged PR68 drafts or of `public.tasks`.

---

## Blocking

### B1. Reading-derived tasks in `public.tasks` bypass the ledger and restore fence

**What happens.** After a PITR restore, the restored DB contains `reading_action` rows and `public.tasks` rows with `source_channel='reading'`. The ledger reconciliation later re-applies clears, which bumps the epoch and fires `purge_daily_actions`. Until that runs, three paths expose data that was cleared after the backup point:

1. `canonical-tasks.js` `listTasks` returns every task row for the user. It has no reading gate.
2. Other `public.tasks` consumers are also ungated. Candidates include the Telegram bot, calendar or Notion sync (the cron route imports `cronAuth` from `lib/notion.js`, so a Notion integration exists), and the sidebar. If any of them sync task titles outward, a later clear can't retract them. The UI copy "清除…会同时删除关联执行任务" then becomes false.
3. `createDailyLoop.fence()` only checks `state` for clearing, runtime generation, epoch and policy. `loop_state`, `action_create` and `action_complete` call the RPC directly and never go through the deletion ledger check that `createService({ledger})` applies to `plan` and `actions`. So `loop_state` can serve restored titles and results before reconciliation.

**Fixes.**

- **Daily loop fence.** Make the fence use the service's ledger gate instead of `state` alone. Expose the guard from `createService` and call it in `fence`:
  ```js
  async function fence(user,input){const s=await reading.guard(user,input); /* same ledger verify/reconcile path as actions/plan */ ...}
  ```
- **Canonical visibility.** Reading-sourced tasks should be visible only through a DB-level predicate, not a JS filter:
  ```sql
  create function brain_reading_private.reading_task_visible(p_user uuid,p_task uuid) returns boolean ...
    -- true iff: a live reading_action exists for this task at the account's current epoch,
    -- account not clearing, and ledger verified for the current runtime_generation
  create view public.tasks_visible as
    select t.* from public.tasks t
    where t.source_channel is distinct from 'reading'
       or brain_reading_private.reading_task_visible(t.user_id,t.id);
  ```
  Point `listTasks` and every other consumer at the view. Find the consumers with `rg "from\(['\"]tasks['\"]\)|public\.tasks" apps packages`.
- **Outbound sync.** Exclude `source_channel='reading'` from all outbound task sync unconditionally. Clear can't retract exported copies.
- **FK audit.** List the foreign keys and triggers on `public.tasks`. A `RESTRICT` FK from a sync or link table would make every clear fail. An insert trigger that enqueues external sync would export reading text the moment a task is created.

### B2. Every runtime-generation bump silently deletes all reading tasks and results

**What happens.** `purge_daily_actions` deliberately deletes only `daily_run` and `action_receipt` when the runtime generation changes. The intent is that actions survive. But the merged `clear_actions` trigger (PR68) fires first, because trigger names sort alphabetically. On a generation change it sets every draft to `status='draft', confirmation_required=true`. That UPDATE fires `withdraw_daily_action`, which deletes the task and the `reading_action` row, including completed results.

The UI's `RUNTIME_STALE` copy covers both "恢复" and "升级", so a routine upgrade wipes every reading task and every recorded outcome. No test covers a generation bump.

**Fix.** Make the choice explicit instead of letting it happen through a trigger cascade. I recommend suspending rather than deleting:

- Add `reading_action.suspended boolean not null default false`.
- In `withdraw_daily_action`, treat the reconciliation transition (`not old.confirmation_required and new.confirmation_required`) as a suspension:
  ```sql
  if tg_op='UPDATE' and new.confirmation_required and not old.confirmation_required then
    update brain_reading_private.reading_action set suspended=true where user_id=old.user_id and epoch=old.epoch and id=old.id;
    return null;
  end if;
  ```
- In `action_create`, when a `reading_action` row already exists and the draft has been re-accepted, clear `suspended` without inserting a new task.
- Have B1's `reading_task_visible` return false while `suspended` is true.
- Dismissing or deleting the draft after a restore still withdraws the task.

This preserves the merged "never resurrect acceptance" guarantee without destroying outcomes. If you would rather keep delete-on-restore, move it into `purge_daily_actions` explicitly, update the docs and UI to say that upgrades delete results, and add a test.

### B3. The SQL layer doesn't fence epoch, generation or clearing under lock

**What happens.** `brain_daily_access` reads `state` but never compares it to `e` and `rg`. It also doesn't lock `brain_reading_private.account`; it locks `knowledge_capture_account`, which clear doesn't update.

The JS `fence()` runs before and outside the RPC transaction, so it is a TOCTOU check. If any clear or reconciliation path updates `account` without first taking `pg_advisory_xact_lock(18673921,4)`, this race is possible:

1. `action_create` reads the still-committed accepted draft.
2. Clear's trigger deletes `reading_action` under its own snapshot.
3. `action_create` inserts a task plus `reading_action` for the old epoch and commits after clear.

The result is a cleared-epoch task in `public.tasks` that stays visible until the next clear.

The same function also takes locks in a different order from the PR68 wrapper. The wrapper does advisory → `policy` FOR UPDATE → capture. This function does advisory → capture, then whatever `state` locks. Any policy-worker or pause path that doesn't take the advisory lock can deadlock with it.

**Fix.** Add this at the top of `brain_daily_access`, after the advisory lock, using the wrapper's order:
```sql
perform 1 from brain_reading_private.policy where singleton for update;
perform 1 from public.knowledge_capture_account where user_id=p_user for update;
select * into acct from brain_reading_private.account where user_id=p_user for share;
if acct.clearing is not null then return ...'CLEARING'; end if;
if acct.epoch<>e then return ...'EPOCH_STALE'; end if;
if acct.runtime_generation<>rg then return ...'RUNTIME_STALE'; end if;
```
Also verify, and assert in the DB test, that the clear, reconciliation and pause paths take the same advisory lock.

### B4. The UTC day boundary breaks `daily_finish`

**What happens.** JS computes `day` before `daily_start`. SQL rejects `day <> current_date` on both start and finish. Two cases fail:

- A plan that starts at 23:59:30 UTC and finishes after midnight gets `INVALID_INPUT`. The UI shows "设置格式…不符合要求", and the run for the previous day stays `running`.
- Clock skew between the Vercel host and the DB near midnight fails `daily_start` the same way.

The hourly cron at `:00` makes this a daily event.

**Fix.**

- Compute `day` in SQL inside `daily_start` and return it in `run`.
- `daily_finish` should look up the row by `(user, e, rg, attempt, plan_id)` and never re-derive `today`.
- Drop `day` from the JS input.

### B5. Page load: any daily-loop problem hides the existing reading feature

**What happens.** In the mount effect, the plan only loads if the daily run is ready:
```js
if(!daily||daily.run.status==='ready')await loadPlan(s);
```
- If the daily run is `running` or `failed`, no plan is shown, even though the manual plan path works.
- If `daily` throws (`DAILY_STALE`, `PERSONAL_CONTEXT_GONE`, B4's `INVALID_INPUT`), `loadActions` and `loadPlan` are both skipped and the whole page shows a load error.
- The same gating in `request()` after a manual `daily` click is fine; the problem is only on page load.

**Fix.** Isolate the daily call and always load the plan:
```js
if(s.daily_loop_enabled&&s.policy_enabled!==false){try{await api({action:'daily',...});}catch(e){setError(ERR[e.code]||'今日准备暂不可用，推荐仍可使用。');}}
await loadActions(s);await loadPlan(s);
```

---

## Should fix before activation

1. **Receipt replay after withdrawal returns success for a deleted action.** Receipts survive withdrawal. On replay, check that the `reading_action` still exists (and isn't suspended); otherwise return `ACTION_GONE`. Receipts also grow without bound until a clear or generation change, so add a retention delete (for example, 30 days) alongside the `daily_run` cleanup.

2. **Reopening a draft destroys a recorded result with one click.** The only warning is a static note. Make `actions_save` to `draft` on an accepted draft that has a linked `reading_action` return `ACTION_TASK_LINKED` unless the request carries `withdraw_task:true`, and add a confirm step in the UI. This is an additive field on the PR68 contract, so no schema churn.

3. **Source revocation contradicts the plan.** The plan says confirmed action text is user-authored and stays usable, and only source links are dropped. `loop_state` instead hides title, result and status, and the UI removes the completion form. Meanwhile the same text is still visible in canonical tasks.
   - **Fix:** when `src.v is null`, still return `title`, `result`, `revision`, `task_status` and `completed_at`, and omit `saved_id`, `body_hash`, `read` and `value`.
   - In the UI, keep the result form and drop the link.
   - Stop returning `body_hash` to the client entirely; it isn't needed.

4. **Failure codes are too coarse.** `LEDGER_NOT_VERIFIED` and `LEDGER_BEHIND` collapse to `READING_UNAVAILABLE`. Add them to both the JS and SQL `error_code` allowlists so the "visible sanitized failure" is actionable.

5. **Lease vs route duration.** The 2-minute lease is hard-coded. If the browser route's `maxDuration` can reach 120s, two runners will overlap. The first then gets `DAILY_STALE`, and the second may record `failed` for a plan that exists. It self-heals on retry, but derive the lease from route `maxDuration` plus a margin.

6. **Cron route noise.**
   - If there is no profile, `epoch` is undefined, which produces `INVALID_INPUT` and a 503 every hour.
   - Paused or clearing states also return 503.
   - Return 200 with `{status:'no_profile'|'paused'|'clearing'}`, and reserve 503 for real failures.

7. **`request()` stale-reload list is missing the new codes.** It lacks `ACTION_GONE`, `DAILY_STALE`, `ACTION_CONFIRMATION_REQUIRED` and `POLICY_DISABLED`, so the panel shows stale data after those errors. Add them to the reload branch.

8. **Copy is visible with the flag off.** The "读后行动" and "清除个人推荐数据" copy now mention execution tasks even when `daily_loop_enabled` is false. Make those phrases conditional on `snapshot.daily_loop_enabled`.

9. **Scheduler side effects of `refresh:true`.** Verify that an unattended plan doesn't record exposure or skip signals that feed ranking. The plan says usefulness must not be inferred from opens; unseen impressions shouldn't count either.

10. **Tasks deleted in the canonical UI leave orphans.** The `reading_action` row stays with `task_status:'deleted'` and nothing in the loop panel removes it. Offer "移除记录" or treat it like withdrawal.

11. **Minor validation gaps.**
    - SQL `btrim` strips only ASCII spaces, while JS `trim()` strips all Unicode whitespace. The stored `result` can keep tabs and NBSP. Normalize the same way on both sides.
    - The UUID regex `^[a-f0-9-]{36}$` accepts 36 dashes. The `::uuid` cast then throws, which surfaces as a 503 instead of a 422.

---

## Tests to add

These use synthetic fixtures only.

- **Generation bump:** after upgrade, the task and result are not deleted (with B2's fix) and are hidden until re-confirmed. Re-accepting reattaches to the same `task_id`, and task count stays 1.
- **PITR before reconciliation:** the canonical `tasks_visible` view, `loop_state` and the cron path expose no reading task text. After reconciliation, the task count is 0.
- **Clear racing `action_create`:** run both through `parallelSql` with no sleeps. No `reading` task may survive with an old epoch.
- **Midnight:** fake the clock and DB `now()` across 23:59:59 → 00:00:30. `daily_finish` succeeds against the start row.
- **Replay after withdrawal:** returns `ACTION_GONE`.
- **Revoked source:** `loop_state` still returns the title and result but no link, and `action_complete` succeeds.
- **ACL:** `anon` and `authenticated` cannot `EXECUTE brain_daily_access`.
- **FKs on `public.tasks`:** introspect `pg_constraint` and assert none are `RESTRICT`/`NO ACTION`, so clear can never be blocked.
- **Flags off:** `/api/brain-reading-daily` returns `disabled`, loop actions return 503 `DAILY_LOOP_DISABLED`, and the static copy doesn't mention tasks.

## Already sound

- **Duplicate prevention:** the global advisory lock, the `reading_action` primary key on `draft.id`, and receipt conflict detection. The concurrent two-`request_id` test covers it.
- **Explicit confirmation:** `confirmed===true`, accepted status and a revision CAS.
- **Completion doesn't train preferences:** the test asserts the profile revision is unchanged.
- **Clear cascade:** both `clear_actions` and `purge_daily_actions` delete by `user_id` across epochs.
- **Plan idempotency:** the stable plan ID is used as the plan `request_id`.
- **Scheduler gating:** it requires all three flags.

Recommended order: fix B3 and B1 first, since they are the privacy guarantees. Then settle B2's policy and record the decision in `DAILY-ACTION-PLAN.md`. Then B4 and B5. None of this requires activation, and every check above can run against the synthetic harness.
