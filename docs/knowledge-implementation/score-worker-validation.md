# P12 local score worker foundation validation

Recovered and completed in isolated worktree `task_3726c0c7-ca5cc310` on 2026-09-13.
Read `AGENTS.md`, `architecture-contracts.md` (especially sections 6–7), legacy
migration 0020, the knowledge foundation migration, the parent DB harness, the
pinned `article-quality/index.js`, and `scoring-validation.md`.

Only the six requested files were added: score-job migration and rollback,
worker, disposable DB harness, worker unit tests, and this record. No extraction,
capture rollout, reader/UI integration, scorer changes, package changes,
production access, pushes, deployments, or commits were performed. Parent
osstack owns the commit and real database verification.

The recovery files were a first draft, not previously verified final changes.
Current source pins `adapter_version = pa-article-quality-2` and derives the
string-only frozen title inside `scoreArticleRevision(revision)`. The older
adapter signature/version described in `scoring-validation.md` is superseded
by that source. This migration pins v2; neither scorer nor source skill changed.

## Database contract

All functions use `SECURITY DEFINER SET search_path=''`, schema-qualified tables,
and explicit EXECUTE revocation from PUBLIC, anon, and authenticated. Only
service_role receives EXECUTE (apart from the PostgreSQL function owner/admin).
Authorization does not depend on caller-controlled JWT/session variables.

| RPC | Arguments | Result |
| --- | --- | --- |
| `knowledge_score_jobs_claim` | optional batch size and lease seconds | JSON array of job ID, fresh UUID token, kind |
| `knowledge_score_job_input` | job ID + lease token | Actual immutable revision row |
| `knowledge_score_job_renew` | job ID + lease token, optional lease seconds | `true` |
| `knowledge_score_job_fail` | job ID + lease token, optional allowlisted error code | Job state |
| `knowledge_score_job_complete` | job ID + lease token + score snapshot | Persisted score snapshot |

The internal `knowledge_score_job_lock` has the same service-only ACL. It derives
owner/item/revision from the job, locks the nonremoved item before the job, and
rechecks the target and lease using database wall-clock time. Workers supply no
user/item/target IDs. Snapshot revision ID is an assertion checked against the
job's immutable revision; reserved user/item/target metadata keys are rejected.

Claiming uses `FOR UPDATE SKIP LOCKED`, processes at most five due score jobs,
clamps lease length to 1–60 seconds (default 60), and increments attempts only
when granting a fresh UUID lease. Expired leases are reclaimable; attempt five
cannot lead to a sixth claim. Missing/removed targets are cancelled; unsupported
payload versions become dead. Cleanup rows count toward the five-row claim cap,
so a batch may be empty while more work remains. Other job kinds are untouched.

Failure schedules 1/5/30/120-minute backoff with 20% jitter and a hard 120-minute
ceiling; attempt five becomes dead. Arbitrary error text is replaced by a fixed
code. Expired, superseded, removed-target, and non-score job fences cannot read,
renew, fail, or complete. Removal and worker operations serialize on the item.

Completion verifies revision ID, actual UTF-8 SHA-256 body hash (also requiring
the stored immutable body_hash to match), domain, language, format, all six
pinned implementation identities, max 110, applicability/reason/state, integer
score and matching level, and metadata shape. Title SHA-256 comes exclusively
from immutable `source_metadata.original_title`; missing/non-string titles use
empty text, matching the scorer. Mutable `content_item.title_norm` is irrelevant.
Applicability gates mirror the pinned adapter, including its ECMAScript trim
whitespace set. Applicable fast rejection remains 0/C with null profile;
non-applicable results have null score/level. The database validates trusted
scorer results; it does not execute the JavaScript scoring dimensions itself.

`knowledge_rule_score.result_snapshot` preserves the entire result JSON, alongside
existing scalar columns. No original revision is updated. Score insertion and job
success occur in one transaction, with expiry checked both in and after the
final update, including time spent waiting in triggers or constraints.
Unique-score conflicts never overwrite existing results: equal snapshots reuse
the existing score, differing snapshots (including legacy null snapshots) fail.
Success clears the active lease and keeps the completed token/deadline and score
ID separately. Replaying that same completed token before its deadline returns
the persisted snapshot without writes; after its deadline it is rejected. Input
reads are never allowed for a completed job. The rollback locks both affected
tables and refuses to discard nonempty score snapshots or active/completed work.

## Worker operation

The worker imports the existing pinned scorer and reads bodies only through the
fenced revision-input RPC. It uses `source_metadata.original_title`. There is no
LLM, extraction, body URL fetch, shared API-service import, or `.env` loading.
Network use in an explicitly launched worker is limited to Supabase RPCs, with
10-second request timeouts. Credentials are read from its explicit
`SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` environment; logs contain aggregate
counts and fixed error codes only.

```sh
node apps/web/scripts/knowledge-score-worker.mjs --once
node apps/web/scripts/knowledge-score-worker.mjs --continuous --concurrency=2
```

Continuous mode is the default, polling every two seconds. Concurrency defaults
to two and caps at five. Heartbeats run every 15 seconds during asynchronous
processing; renewals do not overlap, and completion waits for them. Because the
scorer is synchronous, an additional renewal precedes commit and the database
rejects work that already expired. Waiting jobs can expire under sustained slow
processing and are safely recovered later. SIGINT/SIGTERM stop polling and drain
the bounded batch. No worker was launched against a Supabase environment here.
Before processing any claimed row, the worker validates the entire batch: no
more than the requested size, explicit score kind, UUID strings, and unique job
IDs and lease tokens (case-insensitive UUID comparison). Malformed or duplicate
rows fail the batch before any revision read or write.

## Actual verification and limits

New regression tests were added before changing the recovered worker or SQL.
The actual red run at 08:53:06 collected 28 worker tests: nine failed and 19
passed. Failures reproduced missing/empty kind, malformed/non-string UUIDs,
duplicate job IDs, duplicate lease tokens and UUID case aliases being accepted.
The green targeted run at 08:53:48 passed all 28 worker tests and 136 existing
scorer tests. Non-string original titles include null, number, boolean, object
and array; each hashes the empty string using the actual v2 scorer. Fake RPCs
are used only for worker control flow; the scorer itself is real. Other cases
cover no network fetch, not-applicability, bounded concurrency, heartbeat lease
loss, safe error handling/logs, once/abort and CLI validation.

```sh
npm --prefix apps/web test -- __tests__/knowledge-score-worker.test.js __tests__/knowledge-quality.test.js
# 2 files passed, 164 tests passed (08:53:48)
npm --prefix apps/web test
# 148 files passed, 1913 tests passed (08:54:14), exit 0
node --check apps/web/scripts/knowledge-score-worker.mjs
node --check apps/web/scripts/test-knowledge-score-jobs-db.mjs
```

Both script syntax checks passed. These counts are from this recovery session;
no earlier worktree's results are claimed.

**Real PostgreSQL verification is blocked, not passed.** This session attempted
the harness after adding its new regression cases, before implementation fixes:

```sh
node apps/web/scripts/test-knowledge-score-jobs-db.mjs
```

The sandbox rejected the initial connection before database creation:

```text
psql: error: connection to server at "127.0.0.1", port 55439 failed: Operation not permitted
LOCAL_POSTGRES_UNAVAILABLE: real DB validation did not run
```

The parent osstack verifier must run that command outside this restriction.
Neither mocks nor another database engine replaced this test. SQL migration
execution and all DB assertions remain unverified here.

The harness pins `127.0.0.1:55439`, rejects alternate host/port/arguments, strips
libpq environment overrides, creates a random disposable database using
`CREATE DATABASE ... TEMPLATE template0 ENCODING 'UTF8'`, forces client encoding
UTF8 and asserts server encoding UTF8. This addresses the supplied verifier
feedback about SQL_ASCII inheritance. It bootstraps
auth stubs plus repository 0020/foundation, and drops the database in `finally`.
Its assertions cover migration replay/rollback, role ACLs, two-user target
ownership, score-only selection, locked-row skipping, ten concurrent claimers,
batch/lease bounds, wrong snapshot identities and shapes, rollback after an
injected failure following score insertion, expiry during score INSERT and final
job UPDATE using real delay triggers, full metadata persistence, immutable
titles, fast rejection/non-applicability, expired and superseded workers,
retry/dead behavior and backoff bounds, conflicting cached results, removed
items, and unchanged original revisions. These describe implemented test cases,
not successful database evidence. The parent verifier must run the exact local
harness above to establish SQL correctness; no alternate host, socket, embedded
database, or mocked SQL execution was used to bypass the sandbox restriction.
