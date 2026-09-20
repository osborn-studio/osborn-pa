# R20 · Source processing authorization and budgets

This is independent, default-OFF product infrastructure. **No OCR/ASR provider is connected or called.** No budget or vendor is inferred from the user's general permission. Existing capture entrypoints, scoring, and saved/queued/duplicate semantics are unchanged. The local scoring engine needs no paid cloud service.

## Settings and rollout

Stable direct route: `/settings/sources`. The existing shell adds a server-gated navigation entry; its other routes and functions are retained. The server page and GET/PUT `/api/knowledge/source-policies` both require the rollout gate and a verified Supabase **session** (`getUser`, not unverified `getSession`). INBOX, cron, private integration tokens and owner fallback cannot authorize this API. GET contains only source policies and usage, not articles or worker evidence. Responses and errors are private/no-store.

`KNOWLEDGE_SOURCE_SETTINGS` is unset/OFF by default. Only `owner` (valid `OWNER_USER_ID`) or `allowlist` (comma-separated UUIDs in `KNOWLEDGE_SOURCE_SETTINGS_ALLOWLIST`) enable it. Blanket `on` is rejected in every environment, including production. A page-shell check alone never authorizes private data.

Operators may provide `KNOWLEDGE_SOURCE_PROVIDERS` as a JSON object mapping `wechat`, `xiaohongshu`, and `xiaoyuzhou` to lists of stable provider IDs. Default is empty lists. IDs match `[a-z][a-z0-9_-]{0,63}`, max 8 per source, config max 4096 characters; malformed config fails closed. These are explicit identifiers, not endpoints, secrets, or a provider registry. No real vendor is preselected. The UI begins with “未选择”. The API rejects provider IDs absent from this configuration. The service-role policy RPC is a trusted operator boundary and validates ID syntax; operators/workers must use the same configured IDs. Removing an ID from environment configuration does not revoke an already stored database policy: disable that policy or change its provider with a versioned update before removing the ID.

The page distinguishes **saved authorization** from **active processing**: connectors remain unconnected regardless of saved settings. Auth identity changes abort pending requests, remove policy data and drafts, and invalidate stale callbacks. PUT binds the expected principal using `X-PA-Expected-Principal`, requires an exact same-origin Origin, and accepts at most 4096 JSON bytes. Body cannot select a user. A stale policy version yields `VERSION_CONFLICT` / HTTP 409; reload and reconfirm instead of overwriting. Failed/ambiguous saves never announce success. Disabling through the form preserves the cap, ledger and history.

Before rollout: run the disposable PG17 harness and regressions, review/apply the migration through the normal production process, provision the session configuration and owner/allowlist, obtain explicit source/operation permissions and a user-entered cap, then configure explicit provider IDs. **This work authorizes no production migration or provider call.** A later connector release needs a reviewed adapter, pricing/upper-bound strategy, invoice reconciliation and separate activation. There is no connector activation flag or executable provider path in this change.

## Currency, month and limits

All amounts are **integer CNY fen** (100 fen = ¥1). No FX conversion is inferred. Each user/source policy defaults to disabled, both OCR/ASR permissions false, provider null, cap null (not supplied), version 0. Enabling requires a provider, at least one operation and an explicitly supplied cap of 1–10,000 fen (maximum ¥100 per source per month). Disabled policies may store 0 or null. Reservations are 1–10,000 fen. This is a conservative product authorization maximum, not a recommended budget.

Usage is allocated to UTC calendar months starting at `00:00:00Z` on day one. GET exposes the month and exact next reset instant. No device/user timezone semantics are claimed. New reservations after rollover use the new month. An old reservation always settles/releases against its original month. Old unstarted reservations cannot start after rollover; cancel them and obtain a new UUID/reservation if still authorized. Started/unknown reservations retain their old-month holds indefinitely. There is no TTL cleanup or automatic resubmission.

Before a new reservation, `spent + held + requested <= current cap` must hold atomically. All policy/reservation mutations acquire the same transaction advisory lock per user, serializing all sources/months for that user (also covering same-UUID races across sources). Different users are independent, except harmless hash collisions which only reduce concurrency. Locks never span provider calls. Version changes, opt-out, cap edits and provider changes do not reset usage.

## Trusted worker invocation contract

Only the service role can execute ledger/policy RPCs. Anonymous/authenticated roles have no write grants or mutation RPC access. Authenticated users may SELECT only their own policy/month rows through RLS; reservation/evidence rows are worker-only. Even service role has no direct table DML grants; RPCs perform writes under a fixed security-definer search path. Keep the service credential strictly server-side. `source-budgets.js` is the small worker adapter; it exposes no public reserve/start/settle/release route and never invokes a provider.

Future trusted worker order:

1. Determine the authenticated owner from trusted work metadata. Choose the explicitly selected provider and operation. Calculate a conservative upper-bound authorization amount. Persist a random UUID for this logical invocation **before** reserving. Never replace this UUID after an uncertain response.
2. Call `reserve({userId,id,source,provider,operation,amount})`. The UUID is scoped per user. Its source, provider, operation and amount are permanently frozen; changed semantics raise bounded `IDEMPOTENCY_CONFLICT`. Replay returns the existing state/receipt, including across months, and never grants permission to call.
3. Immediately before dispatch call `start({userId,id})`. It rechecks current enabled/operation/provider policy, freeze, month and cap. Only a successfully received `{call_authorized:true}` permits **one** invocation. Concurrent/repeated start fails `START_ALREADY_RECORDED`, even if the first response was lost. A transport retry must never authorize another provider call. If start response is unknown, do not call: reconcile the reservation.
4. A future connector must dispatch once to the frozen provider, bound to this UUID (also use provider idempotency if supported). No HTTP-library automatic retries. Start is the authorization linearization point: revocation ordered before start wins; revocation after start cannot undo a dispatched external call. Keep the start/dispatch gap short. This change has no dispatch implementation.
5. If response/charge is unknown, leave the reservation in `started` with the hold intact. Timeouts are not evidence of no charge. Do not release, auto-settle, recreate a UUID, automatically resubmit, or clean it up by age. Trusted reconciliation may query final billing status in a future integration; it must not rerun processing.
6. `release({userId,id})` cancels only an unstarted reservation. After start, `release({userId,id,evidence})` is an **explicit worker attestation of verified terminal no-charge**, not a timeout convenience. `settle({userId,id,actual,outcome,evidence})` accepts final `charged` (>0) or `no_charge` (=0). Only a trusted billing worker/operator that verified a terminal provider result may supply this attestation. Evidence is an opaque immutable invoice/terminal-receipt reference, 1–160 characters, ASCII letters/digits plus `_.:/-`, starting alphanumeric. No secrets, response bodies, article text, arbitrary JSON or unbounded errors are stored. SQL validates format, not the truth of the external invoice: that remains a trusted-worker responsibility.
7. Settlement can finish after opt-out/provider change. Repeating the exact amount/outcome/evidence is idempotent; a changed terminal receipt raises `SETTLEMENT_CONFLICT`. Release receipts are similarly immutable. Cross-terminal transitions are rejected. Bounds are 0–1,000,000,000 fen per actual bill (bigint storage); out-of-range/invalid evidence fails without clearing the hold. Such exceptional bills require an audited schema/reconciliation change, never truncation, fake no-charge settlement or discarding the bill.

If actual cost exceeds its reservation **or** the month's resulting spent+held exceeds the current cap, the ledger records the full validated actual cost and freezes new reservations/starts for that user/source, across months. Raising the cap or toggling permission never clears freeze. No self-service unfreeze is supplied; reconciliation and any future unfreeze procedure require separate review. An old-month overrun also freezes that source, while preserving each month's accounting.

The authorization cap is **not an external provider billing guarantee**. Provider tariffs/unknown responses/late final invoices can exceed an estimate. The ledger records overruns rather than hiding bills; provider-side hard limits and a reviewed bounded request strategy are still prerequisites for real processing.

## Validation and safe rollback

From the repo root after installing the lockfile dependencies:

```sh
node_modules/.bin/vitest run --configLoader native --root apps/web __tests__/knowledge-source-budgets.test.js __tests__/knowledge-source-policy-api.test.js __tests__/knowledge-source-settings.test.jsx
PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH" node apps/web/scripts/test-knowledge-source-budgets-db.mjs
```

The standalone harness accepts no arguments or database URL, permits only `127.0.0.1:55439`, verifies PG17, creates a random disposable UTF8 database, and drops only that database in `finally`. It tests exact migration replay/empty rollback, real multi-connection reservation/policy/start races, two users/sources, RLS/grants, disabled/provider checks, exact cap, frozen idempotency semantics, revoke/provider change, unknown held charges, opt-out settlement, immutable evidence, overrun freeze and UTC month accounting. Rollover is exercised by aging persisted rows to the previous month as the disposable fixture owner; production RPCs accept no caller-controlled clock/month. The existing Knowledge Reader CI workflow runs this harness and native Chromium on Node 22 and 24.

The parent ran the actual disposable PG17 harness successfully, alongside the full Web unit suite. Native Chromium runs the real component against explicitly synthetic HTTP/auth fixtures at 320/390/768/1440. These checks do not establish production, real-session, real-provider or physical-phone acceptance.

Rollback file: `supabase/rollbacks/20260919080000_knowledge_source_budgets.sql`. Turn off the settings gate and stop workers first. It takes exclusive locks and **refuses any nonempty policy or ledger**, including disabled configurations, released reservations and settled bills. For nonempty systems roll back application exposure only and retain financial history/RPCs for reconciliation. Archive/audit under a separate reviewed plan; never force-drop evidence or release unknown holds to make rollback succeed.

## Product review correction (2026-09-20)

The user enters and sees CNY yuan with at most two decimals; the API and ledger use exact integer fen. Empty is not consent. Maximum ¥100 per source/month is a configurable-product ceiling, not an approved personal budget. No provider or paid connector is enabled by this patch.

Additional verification: `node apps/web/scripts/test-knowledge-source-settings-ui.mjs` runs actual Chromium at 320/390/768/1440 using synthetic HTTP/auth. It checks yuan conversion, failed saves, conflicts and account changes. It is not real-device, real-session or provider acceptance.

## Known operator lifecycle limits

Clearing a cap while a call is in flight conservatively treats that cap as zero at settlement and can freeze the source, even for an amount within the original reservation. Keep the cap when opting out (the form does this by default), reconcile any outstanding bill and review a deliberate unfreeze procedure before enabling paid connectors. No self-service unfreeze exists.

User deletion currently cascades into this ledger through `auth.users`; it is not a durable external accounting archive. A paid-connector release must reconcile open reservations and define account-deletion retention before real charging. Both `settled/no_charge` and `released/no_charge` are terminal no-charge receipts; reconciliation must handle both.
