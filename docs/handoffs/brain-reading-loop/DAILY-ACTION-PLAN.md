# Daily reading → explicit action delivery

Status: local implementation batch, synthetic acceptance only. Sidebar stays off.
Reuse the existing session-only owner route, independent ledger, policy worker,
confirmed action drafts and explicit value/completion feedback. Do not infer usefulness
from an open, read completion or task completion. No external model receives data.

## Ordered work and acceptance

1. Durable daily preparation: owner-only, separately gated daily scheduler prepares
   one 90-minute UTC-day plan, with a leased attempt, persisted plan request ID,
   visible sanitized failure and manual retry. No messages are sent. Browser can
   recover a missed schedule. Concurrent calls / lost response / new day verified.
2. Explicit action: confirm edited title before creating an execution task in Reader. Store
   source identity, version and hash separately; no automatic action from feedback.
   A database transaction inserts execution state and provenance together; unique confirmed draft per
   owner/epoch prevents duplicate clicks across tabs or request IDs. Verify source
   authorization at execution creation; revoked sources cannot create new tasks.
   A saved accepted draft remains confirmable while its pinned source is authorized.
3. Result: task completion and entered result commit atomically with a version
   fence and exact operation replay. Display reading, usefulness and action/result
   independently. Keep source links only while source is authorized. Confirmed
   action text is user-authored; it stays private and is hidden if the source disappears.
4. Recovery/UI: refresh/restart reads committed state; retry retains operation ID.
   Clear removes reading-created tasks, provenance, results and daily records;
   restore epoch reconciliation also purges them. Runtime changes invalidate daily
   leases and old operations; restored execution/results are suspended until
   renewed draft acceptance and explicit execution confirmation. Existing non-reading tasks are untouched. Execution state stays in private Reader
   storage: general task APIs do not reconcile the independent ledger, so copying
   action text there would create a restore/clear bypass.
5. Verification: real PostgreSQL concurrency/ACL/source deletion/clear/restore;
   route validation and feature gates; native browser at four widths with lost
   responses and reload. Run full tests/build plus Claude CLI Opus 5.5 code-only
   review/challenge; address findings before one batched push.

## Delivery constraints

Private production use requires ledger enrollment/recovery and explicit scope.
All new flags default off. Schema release requires a fresh encrypted backup and
isolated restore. Current app deployment is not proof of these acceptance gates.
Daily cutoff is explicitly UTC; configurable local-time schedules are deferred.
Reuse merged PR68 action drafts; each confirmed draft creates at most one task.
Execution completion requires a result; it never implies read or useful.
