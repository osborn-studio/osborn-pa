# P0/P1 rollout and remaining gates

This branch is a development candidate, **not a production completion report**.

## Implemented candidate

- Strict energy inputs; valid-only daily means, zero vs missing, invalid count.
- Summary and Review unavailable/cache/empty distinctions; weekly save disabled
  when the existing weekly record cannot be fetched.
- Session-only `/api/life-horizon/v2`: server decision UUIDs, owner-scoped
  generation HMAC, explicit daily vs decision feedback, transactional receipts,
  idempotency, CAS, reload, stable retries, account boundary header.
- Separate LH deletion-ledger namespace, epoch + runtime restore fence, clear,
  90-day data pruning; daily authenticated retention cron. Account FK cascade.
- Initial durable generation accepts **date/timezone only**, producing fixed
  fallback suggestions. Validated v2 source adapter exists, but authenticated
  source acquisition and richer persisted generation are not enabled by this
  protocol. No raw health data is stored or sent to an external model.
- Versioned metrics with keyset pagination; unavailable first-capture provenance
  is excluded. The legacy activity log does not prove first capture, so live
  v2 conversion remains unknown rather than fabricating a number.
- W4b opt-in visibility exposures (>=50% visible for 1 second; a client report,
  not proof of attention), explicit current feedback, per-content dedupe, source
  authorization, undo exclusion, minimum evidence and Wilson comparison gates.
  Config/evaluation use generation CAS; automatic changes never enable reading.
  Synthetic traffic cannot promote a policy. No causal benefit claim.
- Vercel notification GET handler corrected; same CRON_SECRET guard as POST,
  and NOTIFY_CRON_ENABLED defaults off to prevent duplicate GCP/Vercel delivery.

## Migrations / flags

Apply in order, after existing main migrations:
1. `20260924120000_life_horizon_feedback_v2.sql`
2. `20260924130000_brain_policy_learning.sql`

Keep LH and learning off during deployment. Retention works independently of
feature flags and must keep running after disabling a feature.

LH requires `LH_V2_ENABLED=owner`, `OWNER_USER_ID`, `LH_HMAC_KEY` (>=32 chars),
`LH_HMAC_KEY_VERSION`, `LH_RUNTIME_GENERATION`, `LH_BACKUP_WINDOW_DAYS`, and
`LH_LEDGER_URL/TOKEN/INDEX_KEY/NAMESPACE/VERIFIED`. The independent provider must
support `brain-deletion-ledger/1` and retain deletion epochs longer than the
restore window. Use a **different namespace/index key** from Brain reading.
`VERIFIED=on` is an operational attestation, not proof supplied by this code.

W4b requires existing reading/control enrollment and independent ledger,
`traffic_class=personal`, reading enabled, owner personalization enabled, explicit
`learning_configure` through the private control bearer, and optionally
`BRAIN_LEARNING_AUTOMATION=owner` for daily evaluation. Both pinned packages run
compatibility preflight before evaluation. Each arm requires >=30 distinct
exposed content hashes and >=20 current explicit outcomes over 30 days, with a
7-day attribution window; disjoint 95% Wilson bounds trigger promotion/rollback.
These are conservative experimental criteria, not an A/B causal experiment.
Default remains hold. Manual exposure to both versions is needed to collect
comparable evidence; shadow output alone never supplies outcome evidence.

## Verified runtime discoveries

- Telegram getMe/getWebhookInfo linked Gosborn_bot to osbornpa.com/api/webhook.
- Old GCP webhook token invalid, **GCP reminder token valid for the same Bot**.
  Do not describe both as invalid. Daily scheduler retirement is awaiting the
  user's choice between Vercel replacement and retained GCP reminders.
- Local knowledge-vault-sync LaunchAgent plist exists, schedule 02:00; no matching
  loaded job appeared in launchctl list. That is not evidence about another Mac
  or every running process. Installed wrapper SHA256:
  `3e6a5f4b60f94c50bf6fa68158dc99c7704bfec7d884e98561413b2bb347339c`.
- Read-only Vercel production env-name inventory found CRON_SECRET and
  INTEGRATION_TOKEN; no LH, Brain-reading-ledger, policy or writer configuration
  matching this rollout was present. Secret values were not logged.

## Production blockers (do not bypass)

- Initial Claude invocation had expired OAuth. Later actual Opus 5.5 round 1
  returned REQUEST CHANGES; round 2 approved a default-off merge. Follow-up fixes and source coverage
  are tracked in audit dispositions; this is not production release approval.
- Actual writer host/OS identity, token holders and exclusive destination remain
  unconfirmed. Need stop/revoke/drain/quarantine/exclusive-root/restore evidence.
- No independently verified production LH/Reader deletion ledger, restore
  window, provider namespace, RPO/RTO or canary owner configuration yet.
- Global account deletion endpoint/backup suppression must advance every
  applicable independent namespace before enabling LH. FK cascade alone is
  insufficient when an old backup can restore account rows.
- Real-material / multi-day product acceptance is not authorized by the current
  synthetic-only grants and has not occurred. Brain/Alpha consumer-side checks
  and deployment are separate acceptance, not inferred from PA tests.

## Recovery

If automation selected a candidate, first use the existing policy-control
`rollback` action with `baseline_recovery` and current generation, then verify
the active artifact is the reviewed baseline. Disable `LH_V2_ENABLED` and `BRAIN_LEARNING_AUTOMATION`; explicitly disable
learning using the control endpoint. Never restore the old broad writer. Keep
new tables/receipts and pruning; do not DROP tables or overwrite newer feedback
with an old database backup. On isolated DB restore, consult independent ledger
before any read and advance runtime generation; old exposure/feedback is purged
at reconciliation. Verify source authorization again. New RPC execution can be
revoked with the companion rollback SQL after disabling endpoints.

Production migration IDs, deployment IDs, owner canary, RPO/RTO and service-stop
receipts must be filled from actual execution; they are intentionally not
invented here. No cloud deployment, migration or scheduler change has been performed. The confirmed unsafe local legacy LaunchAgent was explicitly disabled; see the execution ledger.

## CLI compatibility

`node skills/life-horizon/scripts/daily-brief.mjs` preserves v1 stdout, including
its historical `recorded` envelope. That word does **not** mean database storage.
Explicit `--schema 2` feedback returns `status: prepared` and
`delivery: not_configured`; no CLI network upload/session mapping is configured.

## Verification commands

Use Node 22. All database scripts refuse remote hosts and use disposable local
PostgreSQL databases on 127.0.0.1:55439; synthetic fixtures only.

- `npm test --workspace human-calendar`
- `npm run ci:workspace`
- `npm run build --workspace human-calendar`
- `node skills/life-horizon/skill.test.mjs`
- `LH_BROWSER=on node apps/web/scripts/test-life-horizon-db.mjs`
- `node apps/web/scripts/test-brain-learning-db.mjs` (isolated SQL learning
  criteria with a synthetic source-authorization fixture)
- `node apps/web/scripts/test-brain-reading-db.mjs` (full existing reading
  migrations, actual source authorization and dump/restore reconciliation)
- `node apps/web/scripts/test-review-source-browser.mjs`

Browser tests run real React components in Chromium over a local HTTP harness;
LH writes use real PostgreSQL. Auth is synthetic fixture auth in that harness,
not production Supabase login. Separate route tests cover session/origin/owner
checks. These tests do not prove production identity or product usefulness.

`LH_RUNTIME_GENERATION` is a restore fence: increasing it erases restored LH
data during reconciliation. Do not bump it for ordinary deploys.

### Erasure versus policy history

Retention pruning preserves minimal promote/rollback metadata after removing
stats. An explicit operator clear/restore epoch reset instead erases all personal
learning receipts, restores `last_good`, increments policy generation and pauses
learning with an observable reset reason. Erasure therefore cannot leave an
unexplained learned candidate active. Other users' reset does not pause owner
learning. This is the chosen resolution of Opus round-2 C1.
