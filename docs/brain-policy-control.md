# W4a reading policy control — source-only rollout

Requires `20260924040000_brain_reading_loop.sql` followed by
`20260924080000_brain_policy_control.sql`. The latter pauses the singleton and
increments its generation. It moves the old RPC into a private revoked function;
all reading operations go through the new wrapper. No production migration has
been applied by this source change.

## Provisioning (maintenance only)

- Pause/drain reading traffic before migration; retain verified PA backup.
- Confirm the separate deletion-ledger service and recovery-generation procedure.
- A database administrator sets `brain_reading_private.policy.operator_id` to
  the verified owner auth UUID and explicitly sets the initially unset `traffic_class` to `synthetic` for rehearsal,
  `personal` only for explicitly authorized real-owner use. Never enroll by API.
- PA environment: `BRAIN_POLICY_CONTROL_ENABLED=owner`, `OWNER_USER_ID`,
  `BRAIN_POLICY_CONTROL_TOKEN_SHA256` (SHA-256 of a dedicated random >=32-character
  secret). Existing reading/deletion-ledger settings remain required.
- Brain environment: `BRAIN_POLICY_CONTROL_URL` (HTTPS PA control route),
  `BRAIN_POLICY_CONTROL_TOKEN` (dedicated secret; never public/client config).
- Rehearse status, same-input shadow, activation, fixed-baseline rollback,
  lost-response replay, source revocation, clear and recovery while paused.
- Only after deployment gates pass may maintenance explicitly enable the policy.
  Activation and rollback never enable it. No automatic failure fallback exists.

## Routes and behavior

`POST /api/brain-policy-control`: dedicated bearer only, rejects Cookie/Origin;
server pins operator UUID. `status`, `shadow`, `activate`, `rollback`, `pause`.
`POST /api/brain-policy-pause`: same-origin verified owner browser session, pause
only, independent of Brain and deletion-ledger availability. Today UI exposes it.

Both immutable packages ship in the deployment and the isolated Node worker
imports verified bytes, not a mutable pathname. Version 1.1.0 only alternates
sources within exact tied segments of the selected list; it is experimental,
not a quality upgrade. Runtime package version is 1.1.1.

New snapshot/commit paths require the exact dual-package manifest. A deployment
with a different manifest intentionally fails closed; this rollout requires
controlled downtime, not an unverified blue-green switch. Rollback means selecting
the bundled 1.0.0 policy, not rolling the application back past this SQL migration.
If reverting application/schema is necessary, pause and use a reviewed recovery
procedure; do not restore an old public RPC to bypass policy guards.

Every operation has an idempotency UUID. CAS uses policy generation plus independent
runtime generation. Before PA restore: pause/drain, advance the independent runtime
generation, update configuration, restore, reconcile, verify paused, then review
resume. Undeclared same-generation restore is outside this guarantee.

Shadow compares a single authorized <=100-candidate snapshot. Rechecks source
pins, epoch, state revision and generation before saving nine bounded aggregate
numbers. No article IDs, content, quotes, profile or selected outputs persisted.
Maximum 200 per owner/epoch; hidden after 30 days and pruned on next write. Old
epoch summaries disappear on clear/restore. Synthetic/personal labels come from
DB config, never caller input. W4b exposure/outcome learning and automatic policy
promotion/rollback are deferred.

## Verification

Run `node apps/web/scripts/test-brain-reading-db.mjs` against disposable local
PostgreSQL 17 on 127.0.0.1:55439. Run web Vitest **from apps/web** on Node 22;
repo-root cwd breaks existing path-dependent tests. Build web then run
`node apps/web/scripts/verify-brain-reading-artifact.mjs` from repo root. The latter
copies traced runtime to a clean directory and verifies both package hashes and
golden outputs. Full local web suite: 228 files / 4,986 tests passed.
Production data, real reading outcomes and actual provider deployment are untested.

`baseline_ms` and `candidate_ms` are total worker wall times including startup and golden checks; they are not unbiased algorithm latency comparisons. `owner_reviewed` is an operator-supplied reason, not evidence of reading or a promotion gate.

The new foreign keys cascade shadow and operation rows and clear operator enrollment on auth
user deletion. Existing account/event/plan deletion remains governed by the prior
reading-loop cleanup procedure; this change does not claim a new global account
erasure mechanism. The legacy RPC's only recursive path is commit → load and
is exercised by the real database harness. No recursive restore exists.

## W4b learner: recommend only (2026-10-08, knowledge loop item 9)

Migration `20261008140000_brain_learning_recommend.sql` closes audit B2. Previously `evaluate`
wrote `brain_reading_private.policy.artifact` directly and skipped the activation gates.

**What changes**
- `evaluate` uses the same evidence and the same Wilson gates as before.
- It no longer changes the policy. It returns `decision` (`hold`, `promote` or `rollback`) plus:
  - `applied:false`;
  - `recommended` (the target artifact);
  - `active` (unchanged);
  - `generation` (unchanged);
  - `request_id`.
- The receipt in `policy_operation` is the durable record. Pruning removes only `hold` receipts and strips `stats` after 30 days.
- `brain_learning_access('status')` and the control route's `status` both return `learning_recommendation`, which is either `{decision, from, target, request_id, created_at}` or `null`.
  - It is the latest evaluation from the last 30 days, and only while it still applies to the active artifact.
  - The control route also drops a recommendation whose target is not bundled.
  - A learner outage never fails `status`.

**How the owner applies a recommendation**
- **Promote:** `POST /api/brain-policy-control {action:'activate', target, reason:'owner_reviewed', …}`. This runs the bundle check, the preflight and the generation CAS.
- **Rollback to the baseline:** `{action:'rollback', reason:'baseline_recovery', …}`.

**What stays off**
Automatic learning is still disabled: `learning_config.enabled=false` and `BRAIN_LEARNING_AUTOMATION` unset. Turning on the evaluate cron would now only produce recommendations.

**Rollback**
`supabase/rollbacks/20261008140000_brain_learning_recommend.sql` restores the previous learner definition. Keep learning disabled if you use it.

## P3-e: per-user policy and scheduler principals (2026-10-22)

Migration `20261022140000_brain_reading_tenancy.sql` replaces the singleton: `brain_reading_private.policy` and
`learning_config` have one row per user (the owner's row carried over unchanged, `operator_id` retired);
`policy_operation` records the actor (`actor_user` xor `actor_principal`) and the target `user_id`.
`brain_policy_access` / `brain_learning_access` take `(p_actor, p_user, p_action, p_input)`: `p_actor` is the
server-resolved caller, `p_user` the target tenant, and `brain_reading_private.authorize` applies the matrix
(self-service pause / status; admin independent of actor = user, audited when it mutates or reads another
tenant; `scheduler` principals only by capability).

- Control bearer (`/api/brain-policy-control`): register a `scheduler` service principal with capability
  `policy_control` and `tenant_scope.users` = the users it may pause (`admin_register_service_principal`, then set
  `capabilities`). The Brain-side secret must be a 43-character base64url token. The body names `user_id`; the
  route no longer reads `BRAIN_POLICY_CONTROL_TOKEN_SHA256`. Through this bearer only `pause` (and, with
  `evaluate`, learning evaluation) are authorized; status / activate / rollback / shadow / learning_configure are
  admin operations and are refused with `FORBIDDEN`.
- Learning cron (`/api/brain-policy-learning`): register a second `scheduler` principal with capability
  `evaluate`, scope = the evaluated users, and set `BRAIN_LEARNING_PRINCIPAL_ID` to its id. Without it the cron acts
  as each user, which the database accepts only for admins.
- `/api/brain-policy-pause`: any same-origin session holding the `brain_policy_control` grant (the owner always)
  pauses its own recommendations.
- New tenants: `brain_tenant_init(p_user)` (idempotent; called by the invite trigger when `brain_reading` is
  granted, back-filled by the migration, and lazily by the access RPCs). Defaults: policy disabled, learning off;
  `traffic_class` still has to be set by the operator before shadow / learning.
- Today pushes: `POST /api/brain-today` accepts `user_id` from a `scheduler` principal (user in scope) and sends
  only to that user's verified Telegram binding; callbacks are accepted only from that binding for that user's
  own cards. Redis keys are `...:v1:${user}:${card}`.
