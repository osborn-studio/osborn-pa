# Immutable legacy-reader translations

This increment replaces both destructive writes in `/api/knowledge-translate` with a derived artifact. It never updates `saved_urls`, `knowledge_content_revision`, `knowledge_legacy_import`, `content_item.current_revision_id`, or `articles_queue`. No production migration, flag, worker, credential, or deployment is activated by this change.

## Contract and compatibility

`POST /api/knowledge-translate {id}` requires a concrete `resolveAuthorizedUser` principal (session or private integration token), followed by an explicit configured `OWNER_USER_ID` equality check. Missing owner configuration fails closed, and authenticated nonowners are denied before database/provider work. Both routes use `getServiceSupabase`, with no anon client fallback. UUID validation is unconditional; browser-supplied identity is ignored. Shared public inbox tokens and owner fallback no longer authorize this endpoint or `knowledge-content`. The legacy reader uses same-origin session cookies; token-only callers must authenticate. Reads are always scoped to that resolved owner even with rollout flags OFF; unstamped rows are intentionally excluded (production imported rows are stamped). List/mutation authentication outside these two routes is unchanged.

The server calls `knowledge_translation_preflight` before any paid fetch. This is a legacy imported-reader increment: only a row mapped through `knowledge_legacy_import` is eligible. Newly captured items without that import map are not covered. Missing schema returns HTTP 503 `TRANSLATION_SCHEMA_UNAVAILABLE`; an unimported row returns HTTP 409 `CANONICAL_IMPORT_REQUIRED`; drift returns HTTP 409 `TRANSLATION_SOURCE_CONFLICT`; absence/ownership loss returns 404. There is no legacy writer fallback and no automatic import.

Preflight uses shared locks in account → saved row → item order, with a runtime 2-second lock timeout. Concurrent readers can proceed together; writers wait for the bounded read transaction. It checks the same-user import mapping, live canonical identity, and current revision's exact body/hash. Title, read/star state, digest, tags and URL metadata do not invalidate body-derived artifacts. The import epoch and full-row fingerprint are deliberately not reader gates; the write-fence fingerprint gate is unchanged. Legacy originals already overwritten by older translation code cannot be recovered by this migration.

Artifacts are unique by `(user_id, item_id, revision_id, target_language, recipe_version)`. Composite FKs enforce revision ownership. Source hash/epoch, provider, model, prompt SHA-256, recipe, timestamp, and bilingual Markdown are retained. `bilingual-v1:<sha256>` is computed from the shared contract including version/assembly rules, provider, model, both exact system prompts, batch size and model parameters. Prompt construction uses that same definition. It fixes the current English/Chinese detection, paragraph selection, prompt, model (`gpt-4o-mini`), and assembly semantics. Headings, code, images, frontmatter and very short blocks retain their existing untranslated behavior. Full coverage means every eligible paragraph, validated by the retained PR33 SSE parser. No eligible paragraphs returns HTTP 422 `NOTHING_TO_TRANSLATE`, without an artifact or paid call.

Limits: 4 KiB request, 256 KiB source, 500 eligible paragraphs (25 per provider batch), 1 MiB final artifact. Existing per-stream byte/text limits, stop + DONE validation, fatal UTF-8 checks, and complete numbering checks remain. UTF-8 output bytes, including original content and assembly separators, are counted after each batch; exceeding the artifact limit prevents remaining paid batches. Any malformed or partial batch prevents all persistence. Cancellation may consume partial paid work and is not a background-job promise. Fully completed, validated output may still publish after client cancellation; incomplete streams never publish.

Both a new translation and a cache hit pass the **original pin** to `knowledge_translation_publish`. Its transaction acquires exclusive account → saved row → item locks directly (never upgrades shared preflight locks) and revalidates revision, body hash, the request’s CURRENT capture epoch, ownership and removal state before insert. Old in-flight epoch capabilities fail. A fresh preflight can reuse an artifact generated in an older epoch; artifact epoch records provenance, not cache validity. Account serialization also coordinates canonical capture/fence operations; no legacy fence permit is issued. `READ COMMITTED` is required. Same-key deliveries use `ON CONFLICT DO NOTHING` and return the first stored artifact, never overwrite it. Same-recipe provider/model/prompt metadata mismatches explicitly fail; cache reads also validate target, recipe, provider, model, prompt hash and exact source pin. Artifact history remains in the DB when the current recipe changes; future history selection is separate, and this reader does not expose old recipes. A conflicting source after provider work returns an SSE error, never success. Concurrent cache misses can still incur multiple paid calls; no provider-call lease is implemented.

Successful SSE retains `ok`, `content`, `direction` and adds `artifact`, `source_revision`, and `materialization: "not_implemented"`. Content is the persisted winning artifact, not the losing model result. **Translations are not materialized into Obsidian**, and no legacy queue item is created.

`GET /api/knowledge-content` adds `translations`, `source_revision` (including expected target and recipe), and a non-sensitive `translation_status`, while keeping `content` as original. Original and artifacts come from the same final locked snapshot. Missing/unavailable artifact schema and import conflicts fall back to a fresh, always user-scoped original read with empty translations. A detected deletion/ownership loss returns 404. Missing-schema codes (42883/42P01/PGRST202) are classified separately from permission, timeout and unexpected RPC failures; unexpected failures log only a sanitized code. The reader defaults to original, provides a small original/bilingual switch, and shows an unobtrusive unavailable/stale reload hint. Committed selection sessions and pinned metadata reject stale loads and translation completion (including A → B → A). Both original and translation use the safe Markdown ReaderDocument (no raw HTML execution, safe URLs, deferred remote images, safe vault attachment mapping). Only original is cached offline, and that cache may contain historical content left by older clients; late cache reads cannot replace the authoritative response. The new canonical reader has no translate entry in this increment; its artifact integration is deferred.

## Controlled rollout and rollback

1. Independently review and run the disposable PostgreSQL and browser harnesses below. CI runs them on Node 22/24 with PostgreSQL 17, alongside the full web suite and production build.
2. In a separately authorized rollout, apply `20260921020000_knowledge_translation_artifacts.sql` after `20260921010000`. It is transactional and installs no activation rows. Confirm service-role RPC permissions and deny direct artifact table access to application roles. Import eligibility remains an operator-reviewed prerequisite.
3. Deploy this application change only through a separately authorized release. Before migration, translation fails closed and original reads continue. Do not activate legacy fencing solely because this translation writer was removed; other metadata writers remain out of scope.
4. For containment, disable translation application entry and run the separately authorized rollback SQL. It **only revokes RPC execution**, retaining all artifact rows, constraints, RLS and immutability triggers. Original reading continues. Never roll back to the old overwrite/queue route. Reapply the migration after review to restore RPC access. No destructive automatic data rollback is provided.

RLS has no browser policies: internal service-role-only RPCs mediate access and derive trusted identity in the server. Even `service_role` has no direct artifact DML/read grants. An update/truncate trigger protects immutability; existing account/item FK cascades remain supported. Privileged schema owners remain trusted. Account deletion behavior is not redesigned.

## Verification

From `apps/web`:

```sh
../../node_modules/.bin/vitest run --configLoader native --no-cache --maxWorkers 4 __tests__/knowledge-translate.test.js __tests__/knowledge-content-artifacts.test.js __tests__/knowledge-translation-reader.test.jsx __tests__/knowledge-translation-auth.test.js __tests__/knowledge-translation-panel.test.jsx
../../node_modules/.bin/vitest run --configLoader native --no-cache --maxWorkers 4
```

From repository root (synthetic fixtures only):

```sh
node apps/web/scripts/test-knowledge-translation-db.mjs
node apps/web/scripts/test-knowledge-translation-ui.mjs
npm run build --workspace human-calendar
node scripts/workflow-integrity.test.mjs
node scripts/script-integrity.test.mjs
node scripts/sync-policy.test.mjs
node scripts/workspace-readonly.test.mjs
```

The database harness requires disposable local PostgreSQL at `127.0.0.1:55439` with database creation rights and creates/drops only a random test database. It clears PG connection/credential environment, disables pgpass, and uses no application credentials. It checks actual full-row snapshots/fingerprints, revision/import/pointer and queue preservation, role denials, cross-account FKs, source drift, stale revision/epoch, deletion/ownership loss, concurrent first-writer behavior, epoch lock waits, active legacy fence compatibility, and rollback retention. Mocked route tests do not substitute for these checks. The browser harness uses actual hook/ReadingPanel with synthetic HTTP, records screenshots and checks responsive selection/reload/stale requests; it does not exercise real auth or a real provider.

Parent reported baseline validation: real PostgreSQL harness, retained ReadingPanel Chromium smoke at 1440/390, and 197 files / 4,519 tests with fresh locked dependencies. Those results predate these bounded fixes. This pass passed 89 tests across five focused Vitest files on Node 22, plus `git diff --check`; updated SQL concurrency/abort tests and retained browser harness need parent reruns. Fullsource, fence activation and phone release remain pending. No real credentials, provider call, production SQL or deployment is part of this pass.

Uppercase saved UUIDs are normalized before snapshot matching. The original response also retains the structured digest consumed by the existing panel; missing digest still returns null.
