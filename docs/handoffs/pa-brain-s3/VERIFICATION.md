# Executed verification

2026-09-22. Final implementation snapshot: `f0cdf400dd8fda06a238393a5ef519218093d56c`. Candidate fixture was produced by ancestor `c0fe11c` (full producer SHA in `golden/digests.json`); its builder/schema are unchanged by the audit fixes. This is isolated conformance only; no deployed PA/Brain or production data was modified.

| Check | Result and boundary |
|---|---|
| PA Vitest | 149 files, 1,718 tests passed. Permission, stale/version/scope isolation, strict API JSON/origin, receipt hash binding, bounded retries, candidate consent, mixed behavior/value IndexedDB ordering and unchanged retries. |
| Next production build | Passed with public bridge flags on. No production deployment. |
| Workspace checks | Existing workspace governance/shared-package checks passed; evidence preserved. |
| Actual Chromium/Next/IndexedDB | Eight checks passed, including original Reader/session behavior, network retry, conflict recovery, value feedback and clearing derived body after server permission denial. Brain response is mocked; not S3.4 operational acceptance. |
| Actual temporary PostgreSQL | Both migration copies identical; original S1 transaction/concurrency/rollback tests and S3 value semantics, duplicate/CAS handling, out-of-order receipts, contiguous cursor, 110-event gap/starvation test passed. |
| Actual PostgreSQL JSONB | Cache and exact trusted-config persistence roundtrip passed; removal of grant denies display. Source context is a synthetic test double. |
| Unchanged real Brain consumer | Frozen S2 archive + five-value golden accepted. Five new PA SQL-produced value events accepted; close/reopen Brain store and replay returns duplicates without duplicate labels. Original plans remain untouched/null. Files/receipts exercise injected Brain-owned adapter. |
| Standalone CandidatePack | Verified without fetch from unrelated working directory; fixture-operational rejection, tamper, wrong scope, expired grant and denied redistribution negatives passed. |
| Frozen ResultPack | Exact S2 schema/golden retained; metadata-only fixture verified but rejected for daily display. |

Reproduction commands: [HANDOFF.md](HANDOFF.md). Test outputs and real synthetic consumer receipts: [evidence/](evidence/). Candidate fixture: [golden/](golden/). Independent audits: [AUDIT.md](AUDIT.md).

No claim of actual user-authorized PA display/Alpha export, S3.4 completion, cloud transport conformance, deployment, or S4 readiness is made. Test fixtures are not permission grants. The complete application/database/Brain GUI walkthrough requires the outstanding new-purpose authorization and an explicitly isolated service setup.


## Subsequent authorized S3.4 run

The previous pending-purpose statement describes the earlier audit snapshot and is superseded by the user's explicit approval. [Authorized walkthrough](walkthrough/README.md) now passed on `db842d3`; 149 files / 1,719 tests and build passed after real-UI fixes. Real Next business routes, PostgREST/PG, original Brain consumer and browser downloads/receipts were exercised. Auth remains an isolated signed-session adapter. S3.4 closes for this synthetic engineering sample; cloud D1 and production acceptance remain separate.
