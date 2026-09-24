# Verification and Opus 5.5 dispositions

2026-09-24 UTC / 2026-09-23 local. Synthetic, isolated source/build verification only. Production remains disabled.

## Executed checks

- Final PA Web suite on Node 22.22.1: **4,982 tests / 227 files passed** through OSStack one-task verification; includes two real worker isolation/timeout tests.
- Production Next build passed. The traced route dependencies were copied into a clean directory and its real worker golden ran successfully on Node 22.22.1 and Node 26.5.0. The final runtime package is `@osborn/brain-reading-runtime@1.0.2`; the unchanged Brain policy tarball SHA-256 is `a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02`.
- Real disposable PostgreSQL: user separation/private grants; concurrent identical event receipts; competing revisions; daily plan reuse; independent value and read state; undo; source revocation; refresh replay with JSONB reordered keys; old plan still authorized after 101 later captures; clear failure/retry; clear then restore of old personal rows; ledger unavailable; old runtime generation; null clear inputs.
- Quote roundtrip includes emoji before Chinese text and exact Chinese UTF-8 bytes. A malformed byte slice drops only that match. Stored plan JSON contains no source quotations.
- Chromium at 320/768/1024/1440: real component → HTTP handler → service → installed worker → real PostgreSQL. Explicit interest/value/completion/undo/clear; lost-response retry preserves event; interrupted clear hides old data and resumes original operation; keyboard activation; no horizontal overflow or page errors. Verified screenshot visually. Browser auth and independent ledger are injected synthetic substitutes, not production evidence.
- Production dependency audit reports 0 vulnerabilities. Existing development dependencies reported 3 during install; not silently upgraded in this feature.

The first all-suite attempt on host Node 26 exposed the existing jsdom `localStorage` global issue in 13 unrelated navigation tests; the production-target Node 22 run passes. A new-page navigation-inventory failure was fixed by registering Today Reading in the actual shell routes. The first worker build failed due to dynamic worker tracing; the final pinned external runtime tarball and clean trace check replace that failed approach.

## Three real Claude CLI calls

All three returned `modelUsage: claude-opus-5-5`, `is_error: false`. Tool-less static audits; Claude did not execute database/browser tests. Raw model responses and logs stay in the local private verification directory, outside Git.

1. Plan challenge: recovery-generation reuse, clear fencing/idempotency, service-only RPC privileges, source pins, worker isolation and UI clear semantics. Implemented and exercised the applicable boundaries.
2. Code review: found the missing generation in commit→load (also caught by DB test); recent-100 reauthorization bug; stored source quotes; JSONB replay ordering; worker packaging and error UI. Fixed, with real DB/build/browser evidence.
3. Focused review: questioned UTF-8 offsets, null clear RPC inputs, capture-epoch meaning and full snapshot pin checking; also suggested reducing capture lock duration and pre-import bundle checks. Offsets were already UTF-8 by the frozen Brain contract: retained them, added explicit unit/defensive renderer and emoji SQL test. Added clear validation both in service and SQL. Existing capture code initializes/compares epoch, not increments on every article; 101-capture regression confirms it. Retained checking all snapshot pins at commit intentionally: a changed candidate can change the ranking even if previously unselected. Read-only actions no longer hold the capture lock during expensive body hashing. Bundle is hashed before dynamic import; hash mismatch has its own safe code. Ledger-behind synchronization retries a fresh ledger read once, without rebasing client mutations.

Final fixes were verified by Codex execution, not represented as a fourth model sign-off or unanimous zero-issue approval.

## Boundary of completion

W2/W3 application source and isolated reading/feedback loop are delivered. **W2 production acceptance is not complete**: the independent retention-enforced ledger endpoint, backup retention and operator recovery-generation procedure must be provisioned and tested. The HTTP client and restore tests are not a substitute. No migrations, credentials, deployments or switches were changed in production. W4 activation/shadow UI and W5 real daily outcomes remain separate.

## OSStack final evidence

Finite loop `loop_ee0d4fd6-f43d-4413-8d98-07675c75ee4e`: one explicit task, one iteration, success; diff check and full Node 22 suite exit 0. An earlier git-diff discovery ran eight checks, seven passed and one failed; its shortened state report did not retain the underlying assertion. That run is not represented as clean. The final explicit task preserves the complete successful test log. An expired September 21 repository lock had a non-existent PID; its bytes were preserved before removing only that stale lock. No active process was stopped.

CI now includes disposable PostgreSQL + four-width browser verification and post-build traced artifact verification, in its existing Node 22/24 matrix. Remote CI results remain separate from these local checks.

## Independent-provider increment (2026-09-24)

PA now pins a provider namespace UUID and sends runtime generation before writes. Response validation rejects namespace/generation mismatches, non-integer retention and non-exact advance epochs. Eight focused reading tests pass. Brain's independent PostgreSQL provider was exercised with the actual PA client/service; the PA test database was dumped, cleared, dropped/recreated and restored while the provider database remained intact. Restored preferences/plans were purged before access. This is local synthetic acceptance with HTTP transport substitution, not production TLS/auth/retention or disaster recovery evidence. The standalone PA harness still defaults to a synthetic ledger; use Brain's cross-project harness for the independent-provider test.

CI uses pg_dump from its PostgreSQL 17 service container to match the server. Production settings/flags remain unchanged.

A follow-up same-class security check reproduced temporary-type hijacking in the new PA reading RPC as well: a synthetic service-role session changed private policy from enabled to disabled through a hostile pg_temp.jsonb domain. Added pg_temp explicitly last to every new reading function's search path and a fresh-session regression. The original draft migration is amended because it has not been deployed; this does not claim an audit of older PA migrations. The initial SQL-language exploit was denied by schema permissions; the deferred PL/pgSQL variant reproduced the issue.

A further actual Claude CLI call (`claude-opus-5-5`, `is_error:false`, tool-less) confirmed the temp-type fix and identified a forged undo-target source-gate bypass. Fixed by validating the input type/record identity, rejecting undo metadata on ordinary events and resolving undo targets from stored same-epoch events. Added exact regressions for forged/missing types, revoked source metadata, expired plan loads, duplicate/oversized pins, owner/search_path catalog and no writes on LEDGER_BEHIND. Local PostgreSQL acceptance passes. Retained the existing full-candidate pin model with a 100-item unique cap; the auditor's suggested 12-item cap would conflict with the approved full-ranking snapshot integrity rule. Statement timeout must be configured before the RPC by the caller/role; an in-function setting is not presented as a deadline. No additional model sign-off or production acceptance is claimed.

## W4a follow-up (local, source only)

Dual-package control and aggregate shadow comparison: real disposable PostgreSQL,
full Node 22 web suite (4,986 tests), focused control/reading suite (13 tests), Next
build and both routes' clean-directory traced worker golden checks passed. Claude
CLI modelUsage confirmed `claude-opus-5-5` for plan, adversarial code and follow-up
reviews; reviewer did not execute tests. Runtime generation floor, explicit data
classification and new foreign-key deletion behavior were strengthened after review.
Legacy account-erasure workflow remains separate; no production migration/enablement.
See [rollout procedure](../../brain-policy-control.md).
