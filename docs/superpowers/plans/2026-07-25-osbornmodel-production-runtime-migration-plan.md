# OsbornModel Production Runtime Migration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Use isolated worktrees and independent maker/checker review. Production credentials and writes require their own explicit gate.

**Goal:** Remove the mandatory Mac mini dependency from OsbornModel production while preserving authenticated API behavior, financial outputs, reports, and audit evidence.

**Architecture:** First close the exposed backend routes and freeze current contracts. Then move the existing runtime to a stable managed origin. PostgreSQL and a durable queue follow through tested storage and execution interfaces. The Mac mini becomes an optional Edge Runtime, never a hidden production dependency.

**Repository:** `gilosbornhello/re-fund-ai`

## 1. Current Architecture

```mermaid
flowchart LR
    U["User browser"] --> V["Vercel portal-v2"]
    V --> T["Cloudflare Quick Tunnel"]
    T --> M["Mac mini research-backend :8990"]
    M --> Q["Process-local queue"]
    M --> DB["SQLite, WAL, FTS5 trigram"]
    M --> P["LLM and search providers"]
```

The deterministic registry models run on Vercel and are outside this migration. The following journeys still use `research-backend`:

- diligence jobs and reports;
- general research jobs and reports;
- search;
- pitch generation;
- generic DCF generation and recompute.

## 2. Confirmed Risks

- Mac power, sleep, mount, network, or launchd failure can stop production.
- Quick Tunnel URLs rotate and Vercel synchronization can drift.
- Homebrew Node changes can break native `better-sqlite3` bindings.
- The queue is process-local.
- Restart currently marks queued and running work failed.
- SQLite access is synchronous and exposed through a raw database handle.
- The research corpus depends on SQLite FTS5 trigram tables and triggers.
- `/search` and `/fresh-data` are not protected by backend Bearer middleware.
- Cloud data classification, tenancy, residency, retention, and deletion are not yet specified.

## 3. Planned Files

Exact paths may be refined by the RM-0 inventory, but implementation should stay within these ownership boundaries:

### Immediate Security

- Modify: `research-backend/src/routes.ts`
- Modify: `research-backend/tests/api.test.ts`
- Modify: `research-backend/README.md`

### Runtime and CI

- Modify: `research-backend/Dockerfile`
- Modify: `research-backend/package.json`
- Create: `.github/workflows/research-backend-ci.yml`
- Modify: `ops/tunnel-sync.sh`
- Modify: `ops/supervise.sh`
- Create: `ops/research-backend-doctor.sh`

### Persistence and Queue

- Create: `research-backend/src/storage/port.ts`
- Create: `research-backend/src/storage/sqlite.ts`
- Create: `research-backend/src/storage/postgres.ts`
- Create: `research-backend/src/queue/port.ts`
- Create: `research-backend/src/queue/durable.ts`
- Modify: `research-backend/src/db.ts`
- Modify: `research-backend/src/providers/search/research-store.ts`
- Modify: `research-backend/src/pipeline/run.ts`
- Modify: `research-backend/src/index.ts`

### Portal Contract

- Modify: `portal-v2/lib/backend-proxy.ts`
- Modify: `portal-v2/app/api/search/route.ts`
- Modify: relevant `portal-v2/app/api/**/route.ts`
- Modify: `portal-v2/tests/access/*.test.ts`

### Documentation

- Create: `docs/adr/ADR-RM-001-runtime-platform.md`
- Create: `docs/adr/ADR-RM-002-data-governance.md`
- Create: `docs/adr/ADR-RM-003-persistence-and-queue.md`
- Create: `docs/runbooks/research-backend-deploy.md`
- Create: `docs/runbooks/research-backend-rollback.md`
- Create: `docs/runbooks/research-backend-restore.md`

## 4. Task 0: Close Backend Route Exposure

- [ ] Write failing unauthenticated tests for `POST /search` and `POST /fresh-data`.
- [ ] Write authenticated success-path tests for both routes.
- [ ] Inventory source callers across the repository.
- [ ] Inspect production access logs for direct callers where logs are available.
- [ ] Add Bearer middleware for `/search` and `/fresh-data`.
- [ ] Verify all documented non-health routes reject missing and invalid Bearer credentials.
- [ ] Run the complete backend test suite.
- [ ] Deploy through a versioned release.
- [ ] Verify the portal path succeeds and direct unauthenticated origin calls return 401.
- [ ] Use deployment rollback if necessary; do not add an auth-disable flag.

Run:

```bash
npm --prefix research-backend test
npm --prefix research-backend run build
```

**Gate:** Known portal callers work, direct unauthenticated calls fail, and authorization remains fail-closed.

## 5. RM-0: Contract, Data, and Failure Baseline

- [ ] Inventory every portal route that calls `proxyBackend`.
- [ ] Record sanitized request, response, status, and error fixtures.
- [ ] Inventory SQLite tables, indexes, triggers, FTS objects, row counts, and file size.
- [ ] Inventory queue behavior and all state transitions.
- [ ] Inventory reports and local corpus data.
- [ ] Record current latency, completion rate, failure rate, and provider cost.
- [ ] Record current Quick Tunnel, launchd, Node, and native-module dependencies without exposing values.
- [ ] Back up SQLite, WAL/SHM, reports, corpus, launchd configuration, and environment metadata.
- [ ] Restore the backup into an independent directory and verify checksums.
- [ ] Add correlation IDs across portal proxy, backend request, job, worker attempt, and report.

**Gate:** Current behavior and data can be reproduced, measured, restored, and compared after migration.

## 6. RM-0 Security and Data Governance

Before selecting a cloud runtime, accept an ADR covering:

- [ ] data classes: public research, personal research, client-confidential inputs, generated reports, credentials, and logs;
- [ ] current single-owner boundary and future tenant boundary;
- [ ] storage region and data residency;
- [ ] encryption in transit and at rest;
- [ ] secret ownership and rotation;
- [ ] retention and deletion by data class;
- [ ] backup retention and destruction;
- [ ] log redaction and payload exclusion;
- [ ] access audit records;
- [ ] provider data-sharing and model-training settings;
- [ ] incident notification and customer obligations.

**Gate:** Moving from a personal machine to cloud infrastructure does not silently expand who can access customer or research data.

## 7. RM-1: Transitional Runtime Hardening

- [ ] Pin Node 22 by image digest or checksum-pinned runtime.
- [ ] Add a startup native-ABI check for `better-sqlite3`.
- [ ] Add readiness checks for DB open, schema, queue initialization, provider configuration, and corpus initialization.
- [ ] Add install, build, tests, secret scan, and container build to mandatory CI.
- [ ] Make the container start without downloading runtime tooling.
- [ ] Add a named Cloudflare Tunnel only as a temporary bridge.
- [ ] Make tunnel synchronization verify both deployed configuration and reachable backend.
- [ ] Add an external monitor outside the Mac and backend hosting failure domains.
- [ ] Add alerts for API failure, stale jobs, queue backlog, provider errors, and backup failure.

**Gate:** Node upgrades and tunnel drift cannot silently break production, and every build is reproducible in CI.

## 8. RM-2 Decision Gate: SQLite Bridge or Direct PostgreSQL

Do not decide this from row count alone.

### Required Spike

- [ ] Define a storage port for jobs, sections, reports, attempts, and events.
- [ ] Wrap current SQLite behavior behind the port without changing outputs.
- [ ] Remove unrelated consumers of the raw `better-sqlite3` handle.
- [ ] Define a separate research-corpus search port.
- [ ] Produce parity fixtures for FTS5 trigram behavior, including CJK searches.
- [ ] Prototype PostgreSQL equivalents using reviewed text-search extensions or a separate search service.
- [ ] Measure implementation effort, query parity, migration downtime, rollback complexity, and operating cost.

### Decision Criteria

Choose a temporary cloud SQLite bridge only if:

- the target provides durable POSIX-compatible storage;
- exactly one writer is enforced;
- restart recovery and independent backup pass;
- the bridge has an explicit maximum duration;
- the bridge materially shortens removal of the Mac dependency;
- it does not require two risky data transformations.

Choose direct PostgreSQL if:

- storage and FTS parity are already demonstrated;
- the adapter can land without changing financial or report contracts;
- migration and rollback can be rehearsed;
- the additional work does not materially delay Mac-off production.

**Gate:** ADR-RM-003 records evidence, rejected alternatives, cost ceiling, outage budget, and bridge deadline.

## 9. RM-2: Managed Runtime Cutover

- [ ] Build and scan the reviewed container image.
- [ ] Rotate provider and backend credentials into the platform secret manager.
- [ ] Deploy a shadow backend at a stable HTTPS origin.
- [ ] Run contract, provider, job, report, restart, and failure-path probes.
- [ ] Verify database durability and backup behavior.
- [ ] Verify only one writer if the SQLite bridge is selected.
- [ ] Update Vercel backend configuration through a reviewed deployment.
- [ ] Run authenticated production smoke tests.
- [ ] Retain a bounded Mac rollback window.
- [ ] Run scheduled synthetic traffic during the observation window.

**Gate:** With the Mac powered off, all documented research journeys pass through the stable origin.

## 10. RM-3: PostgreSQL and Durable Queue

- [ ] Implement additive PostgreSQL schemas for jobs, sections, reports, attempts, leases, events, and idempotency records.
- [ ] Select a durable queue through ADR comparison rather than implementer preference.
- [ ] Define the idempotency contract:
  - same key and same payload returns the existing job;
  - same key and different payload returns a typed conflict;
  - the retention window is explicit;
  - side effects and report writes are also idempotent.
- [ ] Add worker leases, heartbeat, bounded retries, backoff, cancellation, and dead-letter state.
- [ ] Rehearse migration with row counts, checksums, sampled content comparison, and FTS parity.
- [ ] Define cutover as a controlled write freeze or reviewed dual-run; do not improvise dual writes.
- [ ] Define the rollback boundary before accepting new PostgreSQL-only writes.
- [ ] Restart API and workers during active test jobs.
- [ ] Verify queued work survives and leased work recovers according to policy.

**Gate:** API and workers can restart independently without losing or silently duplicating work.

## 11. RM-4: Observability and Operations

- [ ] Emit structured logs with correlation ID, job ID, attempt, stage, provider, result, and latency.
- [ ] Exclude raw client payloads and credentials from logs.
- [ ] Add queue, retry, failure, stale lease, cancellation, provider, storage, and backup metrics.
- [ ] Set availability and durability objectives.
- [ ] Add external synthetic monitoring and platform-native telemetry.
- [ ] Add deploy, rollback, backup, restore, and incident runbooks.
- [ ] Run a restore drill.
- [ ] Run a worker-failure game day.

### 72-Hour Mac-Off Gate

Use layered probes:

- health and readiness probes at high frequency without provider spend;
- authenticated deterministic DCF recompute probes at moderate frequency;
- bounded real search probes at low frequency;
- full job, completion, and report-fetch probes at low frequency.

Set the cadence and spend cap before the window starts. Reaching the cap fails or pauses the gate; it does not justify shortening the observation period.

**Gate:** An operator can trace a failed user request without accessing Mac-local logs.

## 12. RM-5: Optional Osborn Edge Runtime

RM-5 requires a separate security ADR.

- [ ] Give each Edge node an independent identity and revocable credential.
- [ ] Scope credentials to node, capability, owner/organization, and environment.
- [ ] Rotate credentials and record node version and health.
- [ ] Require explicit consent for private-corpus or local-model routing.
- [ ] Fail closed when the Edge node is unavailable.
- [ ] Keep cloud execution as the default public path.
- [ ] Do not reuse one global backend Bearer token across nodes.

**Gate:** OsbornModel remains fully functional with zero registered Edge nodes.

## 13. Overall Completion Gate

The migration is complete only when:

- the Mac remains powered off for 72 hours under scheduled synthetic traffic;
- production contains no Quick Tunnel backend URL;
- backend runtime and native dependencies are reproducibly built;
- all non-health routes reject unauthorized direct callers;
- cloud data governance is accepted and enforced;
- job creation and side effects are idempotent;
- queued and running work has a tested recovery contract;
- backup and independent restore drills pass;
- rollback is rehearsed;
- financial and report golden outputs remain unchanged;
- the Mac is documented and implemented only as an optional Edge Runtime.
