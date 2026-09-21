# Bounded canonical article digests

Manual owner rollout only. `KNOWLEDGE_DIGEST_V2=owner` permits explicit generation by a concrete authenticated `OWNER_USER_ID` (or the existing private integration principal). Unset/other values disable provider work before database access. Shared inbox/cron credentials and owner fallback are not accepted. Cache-only owner loads remain available while generation is off.

The route `POST /api/knowledge-digest-article` accepts `{id, action: "load"|"generate"}`; omitted action means explicit generate for existing manual clients. `force:true` returns 409 `DIGEST_FORCE_UNSUPPORTED`. Responses have `ok`, `cached`, `state`, and either `artifact`/`coverage` or a stable `error`; errors never contain provider text or private source content. JSON content type is required; cross-site browser and foreign-Origin requests are rejected before database/provider work. All responses are private/no-store. Load also returns `generation_enabled` and source revision pins. A reader generation supplies those four source pins; a stale request is rejected before provider dispatch. Missing provider configuration is rejected before taking a lease.

`knowledge_digest_artifact` is canonical authority. The retained reader's explicit controls query it; they never save artifacts into the browser article cache or replace original content. Old `saved_urls.digest` stays visible as **旧版摘要 · 未版本化**. For new captures without translation pins, the reader hashes displayed original bytes and retains the digest load’s canonical revision through generation. Hook sessions discard late article, revision, epoch, account-key, close and disposal responses. Existing AppShell account invalidation unmounts business children on account changes. There is no regeneration button.

## Source and publication invariants

The service-only RPC locks account → saved row → live canonical item → claim, entirely inside each short database transaction. It supports imported rows and new capture mappings through `content_item.saved_url_id`; an optional import mapping must agree. For imported originals, body bytes must agree between the canonical current revision and saved original. New captures use the canonical revision, because their legacy projection intentionally contains a placeholder. The retained reader rejects a digest when its displayed body differs; displaying canonical new-capture bodies in that old reader remains separate work. It neither creates import rows nor changes legacy content, digest, import fingerprints, sync queue, reader status or capture epoch.

Identity is user, item, revision, body SHA-256, capture epoch and the complete recipe JSON (recipe fingerprint, prompt hash, provider, fixed model). Title/status changes do not invalidate it; revision or epoch changes do. Every cache read/claim/publish rechecks source under the same locks. History is immutable and old epochs are retained but never served as current. Direct browser and service-role table DML are revoked; only the service RPC is executable.

A committed 90-second claim prevents simultaneous work for one key. No database transaction spans the provider call. The 45-second provider timeout includes response-body consumption. Expired/replaced tokens cannot publish. An already committed artifact is returned idempotently after revalidation, including after a lost publication response or expired lease. Successful publication deletes its claim. Abandoned/failed claims expire; historical failed claim-row housekeeping remains an operational gate; reload does no paid work. No exactly-once billing guarantee: cancellation, crash or lease expiry can cause another explicitly requested call after expiry. No automatic retries.

## Bounded provider contract

The dedicated OpenAI chat adapter requests `gpt-4o-mini-2024-07-18`, requires that exact reported model and a `stop` finish reason, and has no alternate provider/fallback. The hashed recipe includes prompt, validation/metadata rules, source limit, model and parameters. It sends only the entire pinned body, with no title, prefix truncation, summary fallback or private logging.

Limits: request 4 KiB; original UTF-8 body 64 KiB; streamed provider envelope 128 KiB; validated output 64,000 bytes (leaving room for metadata/JSONB formatting); database artifact 64 KiB. Server validation requires exactly five base fields (oneLiner, summary, keyPoints, outline, takeaway), plus matching Chinese fields for English. Nonblank strings, array cardinality, per-field character bounds and no extra fields are enforced in JavaScript and again at publication. Metadata derives from the body: non-whitespace code-point count, language heuristic (Chinese character ratio > .3), and reading minutes (400 Chinese or 1000 English characters/minute, rounded, minimum one). `coverage=canonical_body` means all stored canonical body bytes were input; it does **not** attest full-page extraction or completeness of the original capture.

## Retirement and remaining gates

The automatic save call sites are removed. `generateDigestOnSave` returns `DIGEST_AUTOMATION_RETIRED` without inspecting arguments, environment, database or provider. The backfill script exits 2 with `DIGEST_BATCH_RETIRED` and `migration_complete:false` before reading any environment/file/client. Neither retirement migrates existing cached data. Weekly Telegram digest, general LLM code and translation/status/navigation contracts are unchanged.

Automatic durable job scheduling, spend reservations/budget, generic provider retry policy, regeneration versions and materialization are **remaining gates**, outside this increment. Live provider behavior is unverified: all tests use synthetic output and no paid requests. Keep the flag off until the parent audit, real PostgreSQL/Chromium checks and separately authorized owner smoke test are accepted.

## Deployment and containment runbook

1. Apply `supabase/migrations/20260921040000_knowledge_digest_artifacts.sql` through the normal migration process. It creates no artifacts, imports or policy activations.
2. Deploy this code with the flag off; ensure old application instances/batch schedulers are drained so no old writer remains. No automatic digest generation is claimed.
3. Run the focused checks below and inspect reader unavailable, legacy and current states. If SQL is absent the route fails closed with `DIGEST_SCHEMA_UNAVAILABLE`.
4. Enable `KNOWLEDGE_DIGEST_V2=owner` only for the explicit owner rollout. No production action was performed as part of implementation.
5. Containment: turn the flag off, keep retired-writer code deployed, then apply the matching rollback SQL to revoke the RPC. Rollback preserves artifacts, claims, constraints and RLS. Never roll back to the old direct writers. Reapplying the migration restores RPC access without dropping history.

## Exact focused validation commands

Run from repository root with dependencies already installed:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH TMPDIR=/private/tmp npm test --workspace human-calendar -- __tests__/knowledge-digest-api.test.js __tests__/knowledge-digest-retired.test.js __tests__/knowledge-digest-reader.test.jsx __tests__/knowledge-digest-card.test.jsx __tests__/knowledge-translation-panel.test.jsx __tests__/knowledge-translation-reader.test.jsx __tests__/knowledge-save.service.test.js __tests__/composition.test.js
```

Parent/CI runs external fixtures (never production DB). PostgreSQL must be disposable on **127.0.0.1:55439**; the script creates a unique test database and drops only that database. It rejects alternate host/port and strips inherited PG connection variables. Chromium launches a new isolated profile and allows only the local synthetic HTTP server, at 390 and 1440 pixels.

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH TMPDIR=/private/tmp PGHOST=127.0.0.1 PGPORT=55439 PGUSER=postgres node apps/web/scripts/test-knowledge-digest-db.mjs
PATH=/opt/homebrew/opt/node@22/bin:$PATH TMPDIR=/private/tmp KNOWLEDGE_UI_EVIDENCE=/private/tmp/pa-digest/browser node apps/web/scripts/test-knowledge-digest-browser.mjs
```

The knowledge-reader CI workflow runs both scripts plus the focused digest tests. Unit tests prove orchestration, adapter bounds, retirement and GUI session behavior; the real-PG fixture proves SQL permissions, original preservation, claim/publish concurrency, expiry/token fencing, source/version/epoch changes, new capture mapping, active legacy fence and rollback retention. External fixture execution is intentionally delegated to the parent in this task.
