# Independent Claude CLI Opus 5 audit

Requested by the user; invoked through the `claude` skill using `claude -p --model claude-opus-5 --effort high --output-format json --disable-slash-commands --tools '' --restricted --strict-mcp-config --no-session-persistence --settings '{"disableAllHooks":true}'`.

Only implementation code and synthetic engineering fixtures/test outputs were supplied. Tool-less Claude reviewed evidence; **it did not execute tests**. Codex executed the verification commands separately. Model usage receipts preserve the actual model identifier. No private article corpus or production credentials were sent.

First-round original: [opus-5-round1.md](audit/opus-5-round1.md); model receipt: [opus-5-round1-receipt.json](audit/opus-5-round1-receipt.json). Findings were independent review claims, including conditional claims from missing upstream implementation context, not all confirmed vulnerabilities.

| First-round finding | Disposition |
|---|---|
| F1 withdrawal export | Existing S1 export RPC already checks tombstones atomically; added explicit candidate route guard. |
| F2 consent across articles | Parent already uses `key={article.id}`; reset form state and check current grant membership as additional defense. |
| F3/F11 JSONB drift | JCS is re-applied to parsed values. Added actual PostgreSQL result-cache/config JSONB roundtrip and grant-removal negative. Unsupported DB strings fail closed; no relaxation of exact grant equality. |
| F4 window starvation | Replaced client window comparison with DB eligible pending query independent of contiguous cursor; status prioritizes old blockers. Added 110-event regression. |
| F5 RPC overload | Confirmed exact S1 signature is replaced. Real migration and existing S1 integration pass. |
| F6 deletion | Cache update remains immutable; explicit owned purge/delete enabled; new cache/cursor owner FKs cascade. Existing S1 historical retention is unchanged; do not claim global erasure/account-delete solved. |
| F7 corpus polling | Context limits raw sources to the requested result's related sources; indexed owner/result/delivery; poll reduced to 60 seconds. Large per-owner histories still need future pagination/retention policy. |
| F8 CSRF | Origin/content-type checks plus strict bounded JSON; negative API tests. |
| F9 scope | Independent explicit scope selection; no personal fallback while result refreshes. Historical workspace scopes selectable. |
| F10 integrity anchor | Recheck manifest digest and DB-captured payload digest; cached body bytes checked by frozen verifier. |
| F12 candidate trust | S1 owned-source export resolves grant/source under server user in atomic DB snapshot. Imported caller metadata is not the trust root. Offline verifier accepts independent trusted configuration. |
| F13 grant options | Filter expired grants/policies, wrong scope and withdrawn sources; server exporter remains final authority. |
| F14 gapless sequence | S1 event/sequence transaction and advisory lock remain unchanged; rollback/concurrent duplicate tests pass. Cursor never trusts remote max. |
| F15 cloud naming | Rejected frozen-contract rename; explicit local_conformance deployment gate and UI wording. Cloud stays blocked pending D1. |
| F16 producer SHA | Existing S1 exporter requires actual build provenance and fails explicitly; no need to disable read-only display when export SHA absent. |
| F17 partial ack | Prevalidate entire batch before writes. DB failure may still partially commit; documented idempotent replay. |
| F18 import scope/race | Check workspace even for metadata-only import; identical concurrent insert rereads digest and returns duplicate. |
| F19 empty refs | Explicit fail-closed guard. |
| F20 normalized hash | Recompute normalized source hash before quote extraction. |
| F21 migration copies | `cmp` enforced in real PostgreSQL harness. |

Production readiness is not inferred from audit completion.

## Second round

Original: [opus-5-round2.md](audit/opus-5-round2.md); [model receipt](audit/opus-5-round2-receipt.json). Claude expressly states that it ran nothing and identifies files missing from that review input.

- Confirmed and fixed: cursor lookup now includes `user_id`, matching the composite index; successful retries are removed from the blocked list; SQL aggregation explicitly preserves priority/sequence ordering. Added successful-retry regression. Import error statuses and UI messages now distinguish invalid/stale content from service outage.
- Conditional grant concern is not a bypass: frozen `result-pack.js:displayConfig` binds every grant's `input_selector.source_ids` to the referenced source, validates current purpose/recipient/owner/expiry, and `requireDailyBaseline` compares exact trusted configurations. That missing file was supplied for focused final verification.
- A cursor that stops at a permanently blocked event is intentional: it means contiguous confirmed delivery. Later eligible events and controls continue independently. We do not mark denied events delivered or invent a skip-as-ack state. The operator sees truthful blockers/counts.
- Attempts count explicit file preparations, not proven network sends; the UI offers an explicit retry after three preparations. This is the bounded file-transport policy, not evidence of a network attempt.
- Polling clears body/citation while authorization is uncertain; this is conservative invalidation. Source withdrawal prevents further display but does not imply automatic erasure. Owner purge API and retention boundary are documented. Broader S1 account deletion/retention is not changed.
- Proxy-origin topology is a D1 deployment integration check; production remains gated. Same-origin local conformance retains strict Origin + JSON checks. Frozen identifiers remain unchanged, and UI local-export wording matches the only enabled mode.
- Additional fixes made after round-two input was captured: independently stored digest anchor, batch receipt prevalidation, metadata import workspace validation, concurrent identical import idempotence; real JSONB roundtrip and malformed-batch tests now cover these. Both migration files are compared by the test harness, not merely assumed identical.
- Remaining low-priority limitations: owner-supplied future generation timestamps can affect revision ordering (owner purge recovers); large per-owner cache histories need pagination/retention; malformed service-role grant rows fail closed; PostgreSQL-incompatible strings fail import; database failure during ack writes may partially commit and requires idempotent replay. None authorizes production enablement.

A third focused Opus 5 invocation checks the corrected P1 paths with the previously omitted frozen grant verifier and final code. Its output is preserved separately.


## Final focused verification

[Original final review](audit/opus-5-final.md), [actual model receipt](audit/opus-5-final-receipt.json). Claude verdict: **PASS (local engineering)**; **No P0/P1 remaining in these paths**. This is a scoped independent code-review conclusion, not a warranty or a deployment approval. The source-selector check was already in the frozen S2 verifier; the final reviewer’s “now requires” describes newly supplied evidence, not a contract change.

Non-blocking notes retained: missing citation source fails closed (generic status); metadata-only multi-source imports have weaker ingress checking but cannot expose content and every display is revalidated; transfer blocked list is a bounded sample (full counts in delivery status); explicit retries may increase attempts indefinitely. Migration parity was verified by the actual harness. Final host regression: 149 files / 1,718 tests, build, browser, PostgreSQL and unchanged Brain consumer all passed.


## Authorized S3.4 follow-up

User subsequently granted local synthetic display/export. Actual business-route walkthrough found and fixed public-origin configuration and an unstable workspace callback in `db842d3`. [Evidence and follow-up Opus 5 reviews](walkthrough/README.md). Final production-delta review reports no concrete P0/P1; host verification passed 1,719 tests, build and real browser/PostgREST/PG/Brain flow. The earlier pending authorization statements are historical, superseded by the recorded explicit consent.
