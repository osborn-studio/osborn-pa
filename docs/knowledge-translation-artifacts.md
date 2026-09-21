# Immutable legacy-reader translations

This increment replaces both destructive writes in `/api/knowledge-translate` with a derived artifact. It never updates `saved_urls`, `knowledge_content_revision`, `knowledge_legacy_import`, `content_item.current_revision_id`, or `articles_queue`. No production migration, flag, worker, credential, or deployment is activated by this change.

## Contract and compatibility

`POST /api/knowledge-translate {id}` requires a concrete `resolveAuthorizedUser` principal (session or private integration token). UUID validation is unconditional; browser-supplied identity is ignored. Shared public inbox tokens and owner fallback no longer authorize this endpoint or `knowledge-content`. The legacy reader uses same-origin session cookies; token-only callers must authenticate. List/mutation authentication outside these two routes is unchanged.

The server calls `knowledge_translation_preflight` before any paid fetch. Only a legacy row imported through `knowledge_legacy_import` is eligible. Missing schema returns HTTP 503 `TRANSLATION_SCHEMA_UNAVAILABLE`; an unimported row returns HTTP 409 `CANONICAL_IMPORT_REQUIRED`; drift returns HTTP 409 `TRANSLATION_SOURCE_CONFLICT`; absence/ownership loss returns 404. There is no legacy writer fallback and no automatic import.

The preflight locks the account, saved row, then item, and checks the import's full-row fingerprint (UTC JSON encoding), imported identity link, current revision's exact body/hash, removal state, and import/account epoch. This intentionally rejects **metadata-only changes since import**, as the existing writer fence does. Review drift rather than rewriting fingerprints to make a translation succeed. Legacy originals already overwritten by older translation code cannot be recovered by this migration.

Artifacts are unique by `(user_id, item_id, revision_id, target_language, recipe_version)`. Composite FKs enforce revision ownership. Source hash/epoch, provider, model, prompt SHA-256, recipe, timestamp, and bilingual Markdown are retained. `bilingual-v1` fixes the current English/Chinese detection, paragraph selection, prompt, model (`gpt-4o-mini`), and assembly semantics. Headings, code, images, frontmatter and very short blocks retain their existing untranslated behavior. Full coverage means every eligible paragraph, validated by the retained PR33 SSE parser. No eligible paragraphs means an identity artifact with provider `none` / model `identity` and no paid call.

Limits: 4 KiB request, 256 KiB source, 500 eligible paragraphs (25 per provider batch), 1 MiB final artifact. Existing per-stream byte/text limits, stop + DONE validation, fatal UTF-8 checks, and complete numbering checks remain. Any malformed or partial batch prevents all persistence.

Both a new translation and a cache hit pass the **original pin** to `knowledge_translation_publish`. Its transaction reacquires account → saved row → item locks and revalidates the revision, hash, capture epoch, ownership, removal state and unchanged legacy fingerprint before insert. Account serialization also coordinates canonical capture/fence operations; no legacy fence permit is issued. `READ COMMITTED` is required. Same-key deliveries use `ON CONFLICT DO NOTHING` and return the first stored artifact, never overwrite it. A conflicting source after provider work returns an SSE error, never success. Concurrent cache misses can still incur multiple paid calls; no provider-call lease is implemented.

Successful SSE retains `ok`, `content`, `direction` and adds `artifact`, `source_revision`, and `materialization: "not_implemented"`. Content is the persisted winning artifact, not the losing model result. **Translations are not materialized into Obsidian**, and no legacy queue item is created.

`GET /api/knowledge-content` adds `translations` and `source_revision`, while keeping `content` as original. Original and artifacts come from the same final locked snapshot. Missing/unavailable artifact schema and import conflicts fall back to a fresh, always user-scoped original read with empty translations. A detected deletion/ownership loss returns 404. The reader defaults to original and provides a small original/bilingual switch. Selection generations and pinned metadata reject stale loads and translation completion (including A → B → A). Only original is cached offline; late cache reads cannot replace the authoritative response. The new canonical reader has no translate entry in this increment; its artifact integration is deferred.

## Controlled rollout and rollback

1. Independently review and run the disposable PostgreSQL and browser harnesses below. CI runs them on Node 22/24 with PostgreSQL 17, alongside the full web suite and production build.
2. In a separately authorized rollout, apply `20260921020000_knowledge_translation_artifacts.sql` after `20260921010000`. It is transactional and installs no activation rows. Confirm service-role RPC permissions and deny direct artifact table access to application roles. Import eligibility remains an operator-reviewed prerequisite.
3. Deploy this application change only through a separately authorized release. Before migration, translation fails closed and original reads continue. Do not activate legacy fencing solely because this translation writer was removed; other metadata writers remain out of scope.
4. For containment, disable translation application entry and run the separately authorized rollback SQL. It **only revokes RPC execution**, retaining all artifact rows, constraints, RLS and immutability triggers. Original reading continues. Never roll back to the old overwrite/queue route. Reapply the migration after review to restore RPC access. No destructive automatic data rollback is provided.

RLS has no browser policies: internal service-role-only RPCs mediate access and derive trusted identity in the server. Even `service_role` has no direct artifact DML/read grants. An update/truncate trigger protects immutability; existing account/item FK cascades remain supported. Privileged schema owners remain trusted. Account deletion behavior is not redesigned.

## Verification

From `apps/web`:

```sh
node_modules/.bin/vitest run --configLoader native --no-cache --maxWorkers 4 __tests__/knowledge-translate.test.js __tests__/knowledge-content-artifacts.test.js __tests__/knowledge-translation-reader.test.jsx
node_modules/.bin/vitest run --configLoader native --no-cache --maxWorkers 4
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

Local verification in the isolated checkout: Node 22 with `TMPDIR=/private/tmp` and `--maxWorkers 4` passed all 197 web test files / 4,519 tests; the focused three files passed 52 tests. Workflow/script/sync/read-only/bootstrap/doctor/workspace-tools checks and all three shared-package tests passed. The synthetic browser bundle compiled, but its server could not listen (`EPERM`). The PostgreSQL harness could not connect to localhost (`Operation not permitted`); no real DB assertions ran here. Default production build failed because Turbopack rejects the externally symlinked dependency directory; a sanitized webpack build then failed on missing declared `react-markdown`/`remark-gfm` dependencies. Full CI with installed lockfile dependencies and parent DB/browser validation remain required. No mocked test is reported as real PostgreSQL evidence.
