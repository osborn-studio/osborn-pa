# OSBORN PA implementation status — 2026-09-13

> Historical implementation record. For later deployment scope, see the [2026-09-22 release snapshot](../releases/2026-09-22-capture-binding.md) and [documentation index](../README.md).

This is an implementation record, not a production release declaration. The 42-task / 3–6 month roadmap remains the governing backlog. A local passing test is not a real-device, staging, or production acceptance result.

## Workspaces and isolation

- User checkout: `/Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA` remains at `348c0a0` with its original modified AGENTS.md and research files preserved.
- Integration checkout: `/Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA-implementation`, branch `codex/knowledge-reader-foundation`, based on fetched main `27a394f`.
- Capture implementation lane: `/Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA-capture`, branch `codex/capture-receipts-foundation`.
- No production migration, deployment, push or feature-flag activation has been performed in this coding session.

## Implemented locally

- Versioned capture request parser: UUID/epoch, immutable semantic request hash, 2 MiB limit, conservative URL identity, frozen capture date/timezone. This parser alone does not enable v2 ingest.
- Canonical foundation: user-scoped aliases, immutable revisions, receipts, first collection events, reading state, personal value, scores, policy versions and jobs. Composite ownership foreign keys and RLS restrict cross-user access.
- Reader command RPC and private APIs: optimistic/idempotent 0–100 personal value; explicit complete/reopen and independent progress; zero is not absent.
- Current-revision reader/list APIs and frozen first-collection activity. Legacy body is visibly unverified, not promoted to complete or automatically scored.
- Pinned Skill 2.0.0-osborn.1 vendor bundle and adapter v2. Titles come only from immutable original-title metadata. Language/domain/format/full-original gates precede scoring. Rule110 / personal100 / Hub package94 remain separate meanings.
- Score-only worker with database lease fencing, recovery, bounded claims, backoff, atomic score+job completion and safe aggregate logs.
- Collection reading queue and versioned policy backend: default80/75, exact current score identity, no implicit completion, personal override in a separate bucket, bounded scanning with continuation. The UI defaults to the automatic queue, with separate priority/all-collection scopes and explicit policy activation.
- Responsive source reader, 12-week first-collection heatmap/date view, rich Markdown, source links, explicit external-image loading, font controls, independent value/completion, conflict recovery, stale response fencing and frozen retry IDs. Source HTML/scripts remain escaped.
- Eight readable score dimensions replace raw JSON in the reader.
- Owner/explicit-UUID allowlist gating across all reader, activity, value, completion and policy APIs; unknown flag values fail closed. The `on` mode is allowed only in development/test, and rejected in production or an unknown environment. Owner alpha and staging use owner/allowlist modes.
- New local/CI checks for database transactions and browser behavior. `scripts/verify-knowledge-foundation.mjs` runs the complete local foundation gate after capture integration.

- Atomic capture persistence is integrated locally: conservative per-user identity, frozen durable receipts, real compatibility queue rows, raw candidates distinct from published current revisions, epoch/legacy-disable fencing, transactional failures and explicit backfill conflicts. The legacy ingest route has not yet been switched to this adapter.

The new revision-hash guard additionally enforces `body_hash = sha256(UTF8(body_text))` at insertion and validates existing rows without rewriting them. An inconsistent legacy row blocks that migration for investigation.

## Evidence and review

Local raw evidence is intentionally ignored by Git under `docs/knowledge-implementation/evidence/`; keep it private and regenerate it in CI. Curated implementation/validation documents are tracked.

- osstack scoring task: successful, commit `6a2ce98`.
- osstack score-worker task: successful recovery, commit `2209541`; real PostgreSQL verification passed. Earlier attempts failed and are retained as failed evidence.
- osstack reading-queue task: built in `4b3204e`, then integrated and verified through osstack as `779a32c`. The first integration failed because osstack required a fast-forward; the next artifact check saw only unstaged changes. Both failures are preserved. The final verified run used a squash plus unstaging in an isolated checkout, not a skipped verifier.
- Initial capture osstack task succeeded as `f87e74b` with real PostgreSQL verification. Parent compatibility corrections are `875ca6d`. Claude round4 lifecycle corrections passed osstack task `task_0124fa3b` with real PostgreSQL verification as `db229dd` and were merged into the integration branch. Parent review additionally rejected claiming local sync from complete cloud content alone; missing queue mappings now require backfill. The combined foundation migration stack passed the capture database suite.
- Actual Claude CLI reviews used `claude-fable-5-1` in five rounds. Each raw result reports model usage; no other model was relabeled Fable. The earlier Claude Design artifact is at https://claude.ai/design/p/27f64e42-a0a6-4526-b929-24214a1c9f79 .
- Final complete local gate passed at 2026-09-13T16:56:45.379Z on code commit `b11d021`: 2008 Web tests across 151 files; monorepo/shared/bot/Chrome/Safari checks; four real PostgreSQL suites including the combined migration stack; 24 browser checks at 320/390/768/1024/1440; production build. Details and migration checksums are in `local-validation.json`. Remote GitHub CI has not been run or claimed; the workflow is ready in this branch.
- Browser evidence uses actual React components and a synthetic HTTP fixture server. It does not prove application login, production Supabase REST, mobile share payloads, media completeness or end-to-end channel success.
- A built Next server returned the expected unauthenticated401 from the new item endpoint, verifying server bundle import (including scorer files). This was not a production-data read.

osstack's reported zero tokens/cost means the local-command adapter did not report usage, not that execution was free. Empty/no-op loops and failed loops are not delivery evidence.

## Remaining release blockers and work

1. Converge legacy/new identity writers after the locally verified atomic capture foundation and upgrade the materialization consumer. An actual waiting projection must become eligible or a link note at its deadline; queued must keep its original materialization meaning.
2. Trusted extraction commits need complete-content evidence, immutable version transitions, reprocessing and status queries. A supplied full_page claim is not complete evidence. Legacy body migration needs an audited backfill.
3. Browser/device capture credentials, persistent outbox and account epoch lifecycle must be integrated before strong erase can promise protection from old retries. Do not enable a deletion promise while legacy producers can recreate data.
4. Test the user's target phone and actual WeChat/Xiaohongshu/Xiaoyuzhou share payloads, 30 normal +10 edge samples and sustained reliability. User requires one-share automatic full content; manual supplementation does not count as channel completion.
5. Per-source OCR/ASR switches and hard budgets need actual limits. A target phone/OS and monthly cloud OCR/transcription budget are still unanswered. Optional third-party processing must remain disabled without the required source policy/budget.
6. The configured MacBook Pro SSH helper returned exit5 (authentication failure) during one read-only device inventory attempt. No credential was printed and no device result was obtained. No repeated guessing was attempted.
7. Staging migration/restore, complete API+DB+browser integration, multi-user acceptance, source gates and production rollback checks remain required before rollout.
8. RSS discovery/adoption, private media, personal learning/ranking evaluation, PA output links, local materialization conflict handling and later annotations remain backlog work. Current local reader code does not mean the entire roadmap is finished.

## Review decisions

Fable's fixes adopted: strict cursor validation; immutable title hash semantics; ABA visit fences; reject stale refresh after mutations; coalesce concurrent refreshes; preserve retry events until response validation; choose the active scoring identity before the newest row; bind queue cursors to scoring identity and policy version; enforce stored body hashes; recover UI controls when secure UUID generation is unavailable. Round4 identified complete-body downgrade on recapture, legacy projection conflicts and deletion ordering; these cases now have passing real-PostgreSQL regressions. Parent review also rejected queue-free synced claims, with a no-write backfill-conflict regression.

Timestamp normalization retains PostgreSQL microseconds. Converting directly to `Date.toISOString()` would lose sub-millisecond ordering and was therefore not used as the complete cursor solution. The date activity RPC orders and paginates by the same UUID key. Frozen feedback revision provenance is intentional for an existing draft and must be shown when the displayed source version changes.


Round5 adopted: failed/unknown queues are reported as failed/blocked rather than pending sync; all published extractor revisions are protected from unverified replacement; production rejects all-authenticated `on` mode. Explicit retry generations and queue-aware revision retention are documented as P15/P13 release dependencies. These dependent workers are not implemented by the capture RPC and have not been marked accepted.
