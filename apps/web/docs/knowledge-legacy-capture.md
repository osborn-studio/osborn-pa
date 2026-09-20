# Legacy canonical ingest adapter

`KNOWLEDGE_LEGACY_INGEST_V2=owner` (or an explicitly configured capture allowlist) routes SDK-normalized legacy `/api/knowledge-save` requests to the canonical authority. Default OFF. This is separate from reader and capture-v2 flags. There is no production-wide `on` mode.

JS reuses parseCapture, URL normalization and the current epoch. The service-only `knowledge_capture_legacy` RPC holds the same account lock as `knowledge_capture`, decides legacy duplicate strategies/external identity, then delegates normalized capture writes to that existing RPC. It neither copies its serializer nor implements a second identity store. No synchronous extractor, LLM classifier, direct vault write or fail-soft canonical upsert runs after new dispatch.

## Compatibility

- New URL/text saves are durable `queued`; the actual queue is `waiting_for_body`. Never report `saved` without a local write.
- Existing auto keeps original bytes. Skip/ask return their old decision statuses without changing article/revision/queue/jobs; concurrent misses are serialized before decision, not checked in JS.
- Existing external ID scoped by owner and channel takes precedence over strategy and URL, as in the old service. Client title and external metadata are kept for new items; titles remain unverified display hints.
- For compatibility, a duplicate decision does not attach a newly supplied external ID to an existing URL, and an external-ID hit does not restore an archived row. These retain the old external-first/read-only behavior; assigning additional external aliases and explicit restore are separate commands. A URL auto-save can restore legacy archive visibility without deleting identity.
- Archived legacy visibility is restored in place by auto, never delete/reinsert. A canonically removed item is not revived by a legacy bearer.
- Overwrite means `queued` plus `overwrite: {applied:false,state:"refresh_queued"}`. It appends an unverified candidate when supplied, requests a source refresh, and retains any current trusted revision until the trusted worker publishes. It never calls a local overwrite or claims the old original is already replaced. External-ID dedupe still wins.
- `overwrite.applied` describes trusted source publication, not selection of an unverified candidate. `next_attempt_at` reports the reused/new job's due time; explicit overwrite preserves provider backoff instead of retrying a rate-limited source immediately. It bumps the version and cannot reuse an already leased fetch.
- Legacy clients do not have operation UUIDs. Every transport delivery gets a new UUID/time; URL/exact-text identity and scoped external identity dedupe happen transactionally. This is **not exactly-once transport replay**. New v2 clients keep their stronger frozen-envelope contract.
- All provenance is `legacy_unknown`, intent import. No legacy request creates a human heatmap event or directly requests scoring. Supplied body, including short text, remains unverified. No client field can grant full-page trust.
- Epoch mismatch, disabled legacy captures, removed items and missing migration mappings fail closed. No automatic epoch rebase, no fallback writer, no receipt-conflict-as-success.
- Exact-text notes now dedupe by canonical raw bytes. New saves no longer return synchronous generated summaries/tags. Additive processing state tells upgraded clients work is queued.

The RPC's canonical receipt is kept verbatim. Compatibility response projection may omit revision IDs and add title/strategy fields; it does not rewrite canonical replay evidence.

## Activation gate and remaining work

Apply only after foundation, capture and legacy import migrations; legacy saved_urls fields from the existing action-loop/archive/source migrations must exist. No schema/flag/data/cron is activated by merging this implementation.

Before owner rollout: finish the trusted-revision -> waiting queue -> local materializer path; upgrade legacy clients to display queued/refresh/backoff states; provide the asynchronous replacement for old classification, summaries, grains and review/activity scheduling; upgrade or fence all other direct writers (translate, extract-article, import-document, sync/upsert-from-vault, canonical-store and sync-queue); reconcile the held path conflict and new legacy rows; complete real source extraction and normal owner login acceptance. The environment flag is a routing decision, not a database fence against old deployed code. Do not activate while old writers still race these locks. Do not disable back to the old writer after activation; stop captures and reconcile instead.

The public legacy bearer contract is unchanged by this PR. It is still unsuitable for private authenticated reads and must be retired/migrated before invitation rollout. This PR does not claim to fix all legacy bearer response exposure. Text-only capture has no trusted extraction worker yet; the three phone channels remain unsupported by the public worker. Existing complete imported items without a canonical queue mapping still return a backfill conflict on overwrite; never fabricate materialization.

## Verification

`npm test --workspace human-calendar -- --maxWorkers=2` and `node apps/web/scripts/test-knowledge-legacy-capture-db.mjs` (PG17 at 127.0.0.1:55439 only). The latter invokes the actual adapter and service-role RPC with a disposable synthetic schema. It checks strategy and external-ID races, ownership, immutable originals, preserved short bytes/metadata, archive identity, explicit refresh, epoch/revocation/removed/unmapped denial, and absence of fabricated score/heatmap rows. It does not prove production login, complete publisher extraction, phone sharing or local vault sync.
