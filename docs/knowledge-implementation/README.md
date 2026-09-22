# Knowledge implementation

> Current navigation: [documentation index](../README.md) and [verified production snapshot](../releases/2026-09-22-capture-binding.md). The introduction below records the initial implementation session, not the current deployment state.

User authorized implementation with osstack on 2026-09-13. Base: 27a394f9f7a34a93dad014a01528e30910f50a14. Original design evidence lives in the main checkout research/implementation-blueprint-2026-09-13. Documents are specifications, not proof of implementation or deployment.

The two pre-existing Life Horizon tasks were moved to .osstack/deferred-tasks in this branch only to avoid executing unrelated historical tasks. They are deferred, not completed.

Implementation order: baseline and contracts; fixed scoring adapter and queue rules; transactional capture and immutable revisions; worker; authenticated reader and collection activity; sources and media subject to actual capability tests. All release gates require recorded results.

Pending external facts: target phone/OS, provider/source cost approval, real share payloads, staging target. No production changes had been made in that initial session. Later releases are recorded separately.


## Current developer entry points

- `IMPLEMENTATION-STATUS.md`: what exists, verified scope and remaining release gates.
- `implementation-plan.md` and `channel-feasibility.md`: the detailed schedule, delivery slices and one-share source gates.
- `backlog.json`: the full roadmap; partial implementation is not marked complete.
- `scripts/verify-knowledge-foundation.mjs` (repository root): Node 22 local gate, including monorepo checks, PostgreSQL transaction tests, responsive browser regression and production build.
- `.github/workflows/knowledge-reader.yml`: disposable PostgreSQL 17 and synthetic-browser CI. The service listens at 127.0.0.1:55439; none of these tests target application databases.
- `capture-validation.md`, `score-worker-validation.md`, `reading-queue-validation.md`: subsystem contracts and verification limitations.

To run locally, use Node 22, `npm ci`, a disposable PostgreSQL 17 instance at 127.0.0.1:55439 with a local role allowed to create test databases, and `npx playwright install chromium`. Set `PGUSER` to that local role if needed; then run `node scripts/verify-knowledge-foundation.mjs`. Do not supply application database URLs. Each database harness creates and drops only its own randomized test database. Logs and screenshots are written under the ignored evidence directory and identify synthetic fixtures.

## Automation contracts

- [IMA preflight](../../apps/web/docs/ima-import-automation.md): offline source/baseline classification.
- [Durable delivery](../../apps/web/docs/capture-delivery.md): frozen events, bound receipts and private checkpoints; not a complete daily scheduler.
