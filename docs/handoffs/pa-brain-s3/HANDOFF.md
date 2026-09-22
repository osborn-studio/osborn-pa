# PA Reader → Brain feedback → Alpha candidate — S3

Status: implementation and isolated engineering conformance; **not operational acceptance or production deployment**. S3.4's authorized user walkthrough remains outstanding. The synthetic source processing permission from S1 does not grant PA display or Alpha export. The additional purpose question remains unanswered. Test grants below are test doubles, not owner decisions.

## Delivered behavior

- Existing Reader can show an independently accepted baseline ResultPack, revision ancestry and controlled citations. Imported grants alone cannot authorize display. Every read resolves current owner/workspace, immutable source version, current content hash, withdrawal/scope state, and exact trusted display grants. Invalid newest baseline never falls back to old body; shadow/fixture cannot enter daily display.
- Same S1 IndexedDB queue, CAS state revision, immutable event ID and transactional SQL outbox carry behavior and five value events (`worth_reading`, `defer`, `not_relevant`, `changed_view`, `action_taken`). `plan_id` remains null. Value actions do not alter read/star/archive meaning.
- Explicit file transfer prepares pending events, requires unchanged Brain consumer's durable receipt, and records pending/delivered/blocked, attempts and contiguous per-scope cursor. Three automatic attempts maximum; retry is explicit. An early blocked gap does not starve later events or disappear behind the latest 100 receipts. All receipt inputs are prevalidated before acknowledgement writes; a database failure during writes can partially commit and must be replayed idempotently.
- Candidate export requires a currently owned source, exact `alpha_research_import` / `alpha-local` grant and explicit confirmation. It includes the allowed S1 source snapshot, provenance, rights, user-entered reason, optional unverified company, and optional Wiki revision/hash reference. It never automatically copies private notes or makes an investment decision. Standalone verifier needs independently trusted configuration.

## Contracts and authority

Frozen S1/S2 schema and upstream golden files were not regenerated. `upstream/` contains byte-preserved S2 fixtures. S2 metadata-only fixture is deliberately rejected as a daily baseline. See `golden/digests.json` for candidate contract hash and producer SHA.

New `research-candidate-pack/1.0` schema: `apps/web/app/api/lib/bridge/candidate-pack.schema.json`. Wrapper manifest validates canonical payload hashes, sizes, safe paths and nested S1 source pack. `pa.evaluation_mode=fixture` requires the verifier's explicit `allowFixture` option; fixture evidence is not a real Alpha delivery. Alpha importer remains S4 work.

Brain owns derived revisions and its SQLite writes. PA owns ingest, authorization, cached read model, outbox and cursor. `brain-file-adapter.mjs` runs at the Brain boundary with an injected existing S2 consumer; the PA runtime never opens Brain storage. There is no invented Brain HTTP API.

## Isolated setup and reproduction

Prerequisite: existing S1 migration plus `0027-pa-reader-bridge.sql` (identical Supabase migration copy). Apply only to an isolated test database; this task did not migrate existing services. Rollback revokes RPC access and retains data. Cached revisions cannot be updated; owner-scoped `purge` may delete them. Withdrawal blocks display; it is not a promise of complete deletion from all historical stores.

Flags (off by default): `PA_BRIDGE_ENABLED=on`, `PA_READER_BRIDGE_ENABLED=on`, `PA_READER_BRIDGE_DEPLOYMENT=local_conformance`, `NEXT_PUBLIC_PA_BRIDGE_ENABLED=on`, `NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED=on`. Export requires the actual 40-character `PA_BRIDGE_PRODUCER_COMMIT`.

```sh
npm test --workspace human-calendar
PA_TEST_S3=1 node apps/web/scripts/bridge/test-browser.mjs
PA_TEST_S3=1 PA_TEST_BRAIN_ROOT=/path/to/unchanged/Osborn-brain-studio bash apps/web/scripts/bridge/test-postgres.sh
node apps/web/scripts/bridge/reader-cli.mjs verify-result docs/handoffs/pa-brain-s3/upstream/result-pack
node apps/web/scripts/bridge/reader-cli.mjs verify-candidate docs/handoffs/pa-brain-s3/golden/candidate-pack docs/handoffs/pa-brain-s3/golden/trusted-test-config.json --fixture
```

The PostgreSQL harness creates/stops a fresh Unix-socket database and never loads `.env` or production credentials. Brain tests use new temporary databases and disable fetch. Browser tests use actual Next/Chromium/IndexedDB but mock server responses; they are not a live deployed PA→Brain walkthrough. JSONB roundtrip tests exercise real cache/config serialization but use test source context, not operational owner grants.

Authenticated PA route `/api/knowledge-brain`: GET result/claim, delivery status, owned scopes; POST import, value, prepare, ack, candidate, purge. POST limit 2 MiB, strict JSON, same-origin browser mutations; no-store responses. Use the UI's explicit scope selector for historical workspace feedback. CLI network operations require explicit `PA_BRIDGE_URL` and private `PA_BRIDGE_TOKEN`; there is no default service address. Import the CLI's UTF-8 `result-transport` file in Reader. Transfer → injected Brain consumer → durable receipt file → PA ack; export alone is never delivery.

## Exit conditions still open

1. Owner authorizes the new synthetic sample's PA Reader display and local Alpha export purposes, then perform and record S3.4's actual user walkthrough (behavior receipt + value receipt + candidate).
2. D1 jointly freezes cloud deployment authorization, endpoint/auth/scope/receipt/limits and transport conformance. Frozen `local_brain_processing` / `brain-local` do not authorize cloud usage; any deployment mode except `local_conformance` is blocked.
3. Target PA/Brain are separate services on the same cloud host, separate credentials/storage. Mac mini is only lightweight IMA capture/optional copies. Production enablement remains gated by v1.2.1 deployment requirements. No production migration, Jev, OSStack development, Alpha/DSH relocation or S4 implementation occurred here.

See `VERIFICATION.md` and `AUDIT.md` for executed evidence and Claude Opus 5 dispositions.
