# P09 atomic capture persistence foundation

This change is a **dark persistence foundation**, not a capture rollout. No route imports the adapter. No flag is enabled, and no workers, legacy producers, materializer, scoring, UI, or package/shared scripts are changed. The parent release must integrate those components before enabling any capture path.

## Server contract

`persistCapture({ db, userId, input, provenance, parseOptions })` in `apps/web/app/api/lib/knowledge/capture-store.js` parses the original envelope with `parseCapture` and calls one service-role RPC: `knowledge_capture(p_user uuid, p_capture jsonb, p_origin_kind text)`. `userId` must come from server authentication. The server constructs `provenance` separately from request JSON; passing request-provided provenance would violate the interface.

| Trusted source | Explicit originKind | Accepted envelope intent |
| --- | --- | --- |
| `session` | `manual`, `discovery_adoption`, `import` | Must equal originKind |
| `legacy_unknown` | `legacy_unknown` | Any valid capture intent; never counts |
| `system` | `import`, `automatic` | `import`; manual/adoption attempts rejected |

Channel is only a capture-method label. It cannot authorize a manual event. `discovery_adoption` here records trusted manual activity on an identity; actual discovery-candidate transfer/integration is a parent responsibility. `processing_mode=sync` remains a hashed semantic field; this foundation does not perform synchronous extraction or materialization.

The RPC accepts normalized server-parser output, validates its types, bounds, versions, URL/text shape, UUID, epoch, timezone/date, and provenance consistency, and recomputes raw UTF-8 SHA-256 and the fixed-order `capture-json-v2.1` semantic hash in PostgreSQL. The URL normalizer remains the existing server WHATWG implementation; SQL validates normalized URL shape, hashes that normalized URL itself, and performs no URL fetching or normalization upgrade. Raw request bodies are limited by the parser to 2 MiB. SQL independently limits raw text to 2 MiB, the normalized envelope to 2 MiB + 16 KiB, URLs to 8,192 characters, channel to 64, and timezone fields to 100.

Only service_role has RPC EXECUTE, with a fixed empty search_path. Every lookup/write is explicitly user-scoped. The function creates an absent capture account at epoch 1, locks that row through transaction completion, and checks epoch **before replay**. Erase must use the same account row lock. Matching events return the first frozen result; a changed semantic hash or trusted origin returns 409 with only the original receipt ID in addition to error code/status. No receipt content appears in conflicts.

## Persistence behavior

- Versioned user-scoped URL aliases use the conservative normalized URL's actual SHA-256. Text aliases use the exact raw body SHA-256, including whitespace. No title deduplication. Existing aliases preserve item/canonical IDs. An unaliased exact legacy `content_item.url_norm` returns `LEGACY_IDENTITY_BACKFILL_REQUIRED`, even with only one candidate. An orphan legacy saved-URL projection returns `LEGACY_PROJECTION_BACKFILL_REQUIRED`. Both need a separate audited backfill.
- New item and canonical IDs are random UUIDs. Placeholder title comes from the URL or first 80 characters of text; no AI title. `content_item.canonical_path` is additive and initialized to `00-inbox/<canonical_id>.md`.
- Supplied raw body/text creates an immutable `partial` revision with `extractor_version=capture-unverified-v1`. Metadata freezes `claimed_coverage`, `capture_method`, placeholder `original_title`, and `content_kind=unverified`. A full-page claim never produces verified completeness. Only a different body hash advances the current revision; a link-only re-save preserves an existing revision.
- Receipt, at most one resolved first-manual event, extraction outbox, saved_urls, and articles_queue writes are atomic. A projection failure aborts the whole transaction. Imports, automatic captures, and legacy_unknown do not count. A later trusted adoption can create the first event on an imported item. Restoring a removed item keeps its ID and does not create another first event.
- Short hosts recognized by the existing parser remain `pending_resolution`, return `first_manual_collection=null`, create no heatmap event, and enqueue `resolve_identity`. They also enqueue extraction, but no resolver/extractor implementation is included. The parent must coordinate these jobs and subsequent identity arbitration.
- `extract` deduplicates per user/item/revision, or per item/link-only when no revision exists. There are no capture-created score jobs. Trusted extraction is required before scoring.
- Compatibility projection is into **real** `saved_urls` and `articles_queue`. New queue rows use `waiting_for_body`, DB `now()+30 seconds`, canonical item/revision/row-version metadata, and a safe Markdown link placeholder. Frontmatter `id`, `canonical_id`, `source`, and `canonical_path` are JSON quoted. Raw body is stored only in the revision, not copied into the placeholder. A changed body appends a new waiting projection without rewriting saved content or previously synced queue rows.
- Responses include compatible `ok/status/title/folder/tags/obsidian_path`, canonical IDs/path/source/deep-link candidates, materialization status and actual queue ID, durable receipt/first-event/local date, processing states, and `/knowledge/reader?item=<id>`. New saves are `queued`; identity re-saves are `duplicate`, including changed-body saves. Frozen replay may describe an earlier waiting state; current processing reads belong to the parent integration.

## Schema evidence and mandatory preflight

Read sources:

- `apps/web/scripts/migrations/0020-knowledge-canonical-tables.sql`: actual canonical baseline, including soft saved_url_id pointer and per-user canonical uniqueness.
- `supabase/migrations/20260913160000_knowledge_foundation.sql` and `20260913163000_knowledge_activity.sql`: composite ownership, immutable revisions, capture account, receipts, first-event validation, jobs.
- Actual legacy migrations `0011-multi-tenant.sql`, `0014-articles-queue-user-id.sql`, `0016-articles-queue-drop-owner-default.sql`, `0017-knowledge-action-loop.sql`, `0018-saved-urls-user-unique.sql`, and `005-fix-channel-constraint.sql` under `apps/web/scripts/migrations`.
- `apps/web/docs/knowledge-pipeline/ENGINEERING.md`, schema section: older queue/saved_urls DDL. **This is documentation, not evidence of live production constraints.** Its queue status is TEXT with a restrictive CHECK permitting only pending/processing/synced/failed. No versioned migration establishing the original tables or removing that status CHECK was found.

P09 does not remove any global indexes or unknown checks. It requires an existing valid, unconditional per-user `(user_id,url)` unique arbiter (confirmed by actual migration 0018), rejects non-primary unique saved_urls indexes without user_id, and requires queue status to be unconstrained TEXT. Otherwise migration aborts with `CAPTURE_SCHEMA_PREFLIGHT`. Apply/audit prerequisite 0018 separately if necessary; any production queue CHECK change also needs separate review. Additional unexpected constraints/triggers still fail the actual projection transaction closed.

Before applying to staging/production, inventory columns, NOT NULL/defaults, indexes, constraints, triggers, and grants for both legacy tables. Confirm all baseline fields from the task exist, queue `input_type` accepts article/note_clip, channel accepts producer labels, no filename/global URL constraint prevents legitimate versions/users, and no trigger launches external side effects. These facts were not inspected in production. Do not infer them from the fixture.

The parent release gate must unify legacy producers with canonical identity/transaction persistence; upgrade the materializer for waiting_for_body, available_after expiry, canonical/version fencing and idempotent body replacement; integrate trusted extraction and short-link resolution; test existing saved/queued/duplicate clients; and verify staging schema plus the real database suite. Strong erase/replay guarantees additionally require all producers and erase to honor capture_epoch and the shared account lock. None of those integrations is claimed here.

## Validation record

The supplied verifier reported SQLSTATE `42601`, `syntax error at end of input`, while creating the RPC. The extraction-state validation used an unparenthesized SQL `CASE` in a PL/pgSQL `IF` condition. Parenthesizing the complete `CASE` expression fixes that parser boundary. The existing harness applies the actual migration before invoking captures, so it guards this regression without inspecting SQL strings.

Verification in this revision (2026-09-13):

```sh
npm test --workspace human-calendar -- __tests__/knowledge-capture-store.test.js
npm test --workspace human-calendar -- __tests__/knowledge-
```

**Passed: 22 adapter tests; 478 tests across all 31 knowledge test files.** These exercise executable adapter provenance, authentication boundary, RPC arguments, frozen outcomes/conflicts, and failed/malformed persistence responses. An initial quoted-glob invocation found no tests; the commands above use working Vitest path filters and actually executed the suites.

```sh
npm test --workspace human-calendar -- __tests__/knowledge-capture-store.test.js && node apps/web/scripts/test-knowledge-capture-db.mjs
```

**Real database harness blocked, not passed:** this sandbox denies TCP access to `127.0.0.1:55439` with `Operation not permitted` before database creation. Parent must run this exact command outside the sandbox before accepting database concurrency/locking behavior.

**Supplemental SQL execution passed:** a temporary test runner used the already installed PGlite 0.4.3 in-process PostgreSQL engine, without new dependencies or repository files. It executed the actual migrations and the harness's transaction assertions. Restoring the original unparenthesized expression in that temporary runner reproduced `42601`; the fixed migration applied and transaction checks passed. These covered schema preflight, empty rollback/reapply, identity/replay/conflicts, trusted activity, short links, immutable raw revisions, append-only projections, injected-failure rollback, ACLs, JSON quoting, invalid inputs, epoch-before-replay, and nonempty rollback refusal. PGlite serializes operations through one engine: the repeated-capture checks are **not** proof of independent-session concurrency, and the account-lock timing test was omitted from this supplemental run. The committed real DB harness retains both tests unchanged.

The harness refuses alternate hosts/ports/arguments, strips libpq environment overrides, creates a random disposable database on **127.0.0.1:55439, TEMPLATE template0, ENCODING UTF8**, and drops only that database in finally. It uses auth stubs/two users, actual 0020/foundation/activity/0018 migrations, and the realistic minimal legacy table baseline supplied for this task. It first proves global URL/restrictive status schemas are rejected, then uses unconstrained TEXT status.

Executable DB checks cover 10 concurrent same-URL events → one item/saved row/first event and ten receipts; ten concurrent frozen replays; payload conflicts; cross-user and no-title identity; import/adoption/automatic/legacy activity; short-link pending; restore; raw Unicode/quotes and actual hashes; immutable and changed revisions; append-only queue projections with JSON frontmatter; legacy backfill refusal; injected projection failure rolling back all capture tables including an absent account; ACLs/ownership; invalid bounds/shapes/hashes; an erase epoch update waiting on the account lock while capture is inside its delayed projection; epoch change rejecting old replay; and empty/nonempty rollback guards. The complete real-PostgreSQL suite, especially concurrency and account-lock timing, is **awaiting a successful parent run**.

## Rollback

The paired rollback acquires table locks and refuses nonempty receipts, any capture queue metadata, or populated canonical_path. It never deletes production rows, clears receipts, or restores global URL uniqueness. After real capture data exists, disable entrypoints and retain data while correcting application/schema behavior. Structural rollback is for an empty foundation only.
