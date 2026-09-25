# Daily preparation and explicit action outcomes

This batch extends merged PR68 action drafts. It does not enable personal use.

## Product flow

- `/knowledge/today` prepares a 90-minute UTC-day plan on first visit. An optional
  daily scheduler prepares it in advance and retries a failed or abandoned lease.
  A durable status distinguishes running, failed and ready. Manual retry is visible.
  Existing 60/90/120-minute controls and explicit refresh remain available.
- Useful/not useful and read/unread remain independent durable events. Opening a
  source or creating/completing an action never implies either signal.
- Save and explicitly accept a draft, then confirm creation of its execution task.
  The database enforces one execution per accepted draft, even across tabs and
  different request IDs. This confirmation performs no external action or message.
- Enter the actual result to complete an execution. Corrections require its current
  revision. Lost responses replay the same request. Withdrawing intent destroys
  the execution and its result; a newly accepted intent gets a new execution ID.
- Execution is in Reader, not the general task list. General task APIs do not
  reconcile Reader's independent deletion ledger. Copying private wording there
  would bypass restore/clear protection. A future integration must solve that
  boundary before sharing task text or completion state.
- Source invalidation hides the execution and its result, matching action drafts.
  The source identity/version/hash stay pinned; no quote or original body is copied.

## Gates and schedule

Keep all gates off until the production ledger and authorized owner acceptance
have passed. The existing `BRAIN_READING_ENABLED=owner` and policy enrollment remain
required. `BRAIN_DAILY_LOOP_ENABLED=owner` enables the new owner-session commands;
`BRAIN_DAILY_AUTOMATION=owner` additionally enables authenticated scheduler runs.
The route rejects integration/cron credentials on the interactive endpoint. Only
`/api/brain-reading-daily` accepts the existing cron auth, uses configured owner,
never accepts a user ID from the request and returns only a generic status.
No Telegram delivery is added. Sidebar remains off.

The existing Vercel team is Hobby (verified through the team API). Cron is
configured once daily at 00:10 UTC; actual dispatch may vary within the platform
window. No paid-plan upgrade is required. A ready day is a cheap replay; a running
lease expires after two minutes. The database chooses the UTC date and persists one plan request ID per user,
epoch, runtime generation and UTC date. Finish finds the original attempt even
when it crosses midnight. The scheduler is a retry trigger, not a
second recommendation algorithm. The page can compensate for a missed schedule.
The first ready daily plan stays fixed; preference edits and explicit refresh can
produce a newer interactive plan without rewriting the daily preparation receipt.

## Data lifecycle and recovery

Migration `20260925140000_brain_daily_actions.sql` follows merged action drafts.
Three private RLS tables have no direct privileges for anon/authenticated/service.
The only new public RPC grants EXECUTE to service_role, with fixed search path,
existing global policy lock, owner scope, epoch/runtime checks and source auth.

Clear-begin immediately erases executions/results/receipts/daily status. Epoch
reconciliation after backup restore repeats the purge. Runtime-generation restore
reopens inherited drafts through PR68, suspending execution and hiding recorded
results until renewed acceptance and execution confirmation. Results are preserved
under that gate; old request receipts and daily leases are removed. Draft
withdrawal also erases its outcome receipts, so old result text does not linger.
Action receipts are capped at 5,000 per owner, daily status at 30 days; clear is the
supported reset. Existing plan/source/feedback retention rules are unchanged.

Production migrations still require a fresh locally encrypted backup and isolated
restore under the existing authorization. Do not use this synthetic verification
as personal-material permission or production ledger enrollment. Include the
already merged PR69 feedback migration in the operator's pending-migration inventory.
The local Jev RLS fix was renumbered to `20260925130000` to avoid PR69's version.

## Rollback

Disable `BRAIN_DAILY_AUTOMATION` and `BRAIN_DAILY_LOOP_ENABLED`, retaining Reader
and its existing clear path. Do not restore older databases to undo this feature.
New private tables may remain dormant; avoid destructive schema rollback after
collecting owner results. No broader writer or Sidebar flag changes are needed.

Platform constraint: [Vercel cron usage and pricing](https://vercel.com/docs/cron-jobs/usage-and-pricing). Hobby supports a daily schedule; page/manual retries provide same-day recovery.

Maintenance: preserve `has_execution` / `execution_suspended` when changing the public Reader RPC. This migration wraps the prior implementation as `reading_access_v3`; apply/rollback in dependency order.
