# Deployment and recovery gate

No steps below have been executed against production in this delivery.

## Before enabling

1. Build on the actual PA deployment Node runtime and run `verify-brain-reading-artifact.mjs`. It copies the Next route trace to a clean directory and executes the worker there; source-only tests are insufficient.
2. Install additive `supabase/migrations/20260924040000_brain_reading_loop.sql` during a reviewed change window. It starts policy disabled. Verify private tables/RPC privileges and compatibility on a staging database first.
3. Provision and verify the independent provider described in [ledger contract](LEDGER-CONTRACT.md), including retention/read-back and recovery generation. Do not use production articles for the probe.
4. Set private server configuration: `BRAIN_READING_LEDGER_URL` (HTTPS), `BRAIN_READING_LEDGER_TOKEN`, `BRAIN_READING_LEDGER_NAMESPACE`, `BRAIN_READING_LEDGER_INDEX_KEY` (at least 32 characters, stable and separately recoverable), `BRAIN_READING_BACKUP_WINDOW_DAYS`, `BRAIN_READING_RUNTIME_GENERATION`, `BRAIN_READING_LEDGER_VERIFIED=on`, `OWNER_USER_ID`. No key belongs in `NEXT_PUBLIC_*`.
5. After actual session auth and restored-backup checks, set the database policy enabled and `BRAIN_READING_ENABLED=owner`. This is owner-only beta, not a multi-company rollout. Existing personal articles need canonical mapping; shared workspace content is excluded.
6. Verify a bounded statement timeout configured on the calling database role/API before the RPC begins. The function caps unique source pins at 100 and locks at 5 seconds; setting statement_timeout inside PL/pgSQL is not a running-statement deadline. Do not change the shared service role globally without checking other PA workloads.
7. Run W5: 20 authorized real materials, three daily reading loops, record unavailable sources, P match coverage, C* unknown rate, feedback coverage and one cited action draft. Do not call synthetic QA or model self-review evidence of recommendation benefit.

The independent ledger is currently the material external activation blocker. No fake provider or always-successful gate was shipped.

## Clear and recovery

Clear locks the user's state → independently appends a durable tombstone → purges PA personal state/events/plans → advances epoch. While locked, the state endpoint returns only minimal resume information, not the old profile. Ledger errors leave the clear pending. Retrying uses the same clear operation. A lost confirmed ledger response is reconciled on the next state request.

For PA PITR/recovery: pause recommendation/API access; advance the independent recovery generation; deploy all instances with that generation; restore PA to a staging/isolated target; reconcile independent epochs before any read; verify old client epochs/generations and offline requests reject. A ledger outage or older ledger epoch fails closed. Only then reopen. The code does not auto-refresh and resubmit stale client intentions.

Deleting personal records does not physically erase old managed backups immediately. Retention policies must expire them; recovery filtering prevents old personal records reappearing. Configure platform access logs/error trackers not to store RPC bodies or personal data. Record retention evidence outside this repository.

## Pause / rollback

Set `BRAIN_READING_ENABLED=off` and set `brain_reading_private.policy.enabled=false` using an authenticated operator migration. The library and existing reading pages remain available. Settings/clear retain authenticated access when the ledger is healthy. The rollback SQL is a non-destructive pause; do not drop the new tables or downgrade epoch/generation.

This phase bundles one approved policy. W4 will implement the dual-version allowlist, activation CAS, last-good switch and shadow/exposure dashboard. Do not describe this phase's pause control as a tested automatic policy rollback.

## Known operational limits

- Plans use UTC day boundaries, shown in UI; no inferred timezone.
- 100 candidate window; no whole-vault search or old-question retrieval yet. Existing plan authorization is keyed and remains valid after new captures push it out of the window.
- At most 10 active stored questions, 100 blocked sources, 1000 completed/deferred/value entries. Expanding retention/capacity requires a versioned migration, not silently dropping explicit controls.
- Source transport bounded at 2 MiB/body and 64 MiB total; worker heap 256 MiB and 5-second deadline. Maxima are rejection ceilings, not performance guarantees.

## Provider identity fence (2026-09-24)

Every request and response now includes `namespace_id` (UUID) and `runtime_generation` (positive integer). PA requires `BRAIN_READING_LEDGER_NAMESPACE` pinned outside its database backups. Provider checks both **before** reading or appending. Missing fields fail closed; do not enable an old provider/client combination. Initial namespace is manually enrolled once; an empty replacement database never silently becomes a new ledger. A PostgreSQL provider implementation is being verified in Brain; production provisioning/restore evidence is still required.
