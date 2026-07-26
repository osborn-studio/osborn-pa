# OsbornModel RM-2 Cloud Backend Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Use osstack as the control plane, an isolated worktree, and independent maker/checker review.

**Goal:** Remove the Mac mini from OsbornModel's required public production path by deploying `research-backend` to a stable managed cloud origin, preserving current API behavior and financial outputs, and proving the cutover with a 72-hour Mac-off test.

**Architecture:** Keep Vercel `portal-v2` as the authenticated BFF. Move the existing Node 22 `research-backend` into a single-writer managed container with durable POSIX storage as the default RM-2 bridge, unless the evidence ADR proves direct PostgreSQL is lower risk. Expose a stable HTTPS origin, rotate secrets into the platform secret manager, run a shadow deployment, then switch `RESEARCH_BACKEND_URL` through a reviewed production deployment. PostgreSQL and a durable queue remain RM-3, but RM-2 must introduce storage and corpus-search ports so the bridge is bounded and replaceable.

**Tech Stack:** TypeScript, Node 22, Hono, `better-sqlite3`, SQLite WAL/FTS5, Docker, Vercel, managed container and persistent volume, GitHub Actions, Vitest, Cloudflare only as an optional rollback bridge.

**Repositories:**

- Implementation authority: `gilosbornhello/re-fund-ai`
- Program plan and handoff authority: `gilosbornhello/osborn-pa`
- Closed Release Closeout ledger: do not append RM-2 work to the closed sequence.

---

## 0. Status Reconciliation

The 2026-07-25 master plan has stale unchecked boxes. The following work is already merged and must be treated as baseline rather than reimplemented:

- Route authorization is fail-closed for all non-health routes, including `/search` and `/fresh-data` (PR #26).
- Node 22 and the native ABI startup guard are active (PR #27).
- `/ready`, startup dependency checks, backend tests, secret scanning, and container-build CI are active (PRs #28 and #29).
- RM-0 backup and restore evidence exists at the commit recorded in the handoff.
- Hub/Catalog and PA Release Closeout is closed at osborn-pa ledger commit `9081774`; this plan must use `rm2-` event prefixes.

The following remain open:

- accepted platform, region, cost ceiling, data-governance policy, and SQLite-bridge deadline;
- external monitoring outside the Vercel, backend-platform, Cloudflare, and Mac failure domains;
- storage and corpus-search ports;
- shadow cloud runtime and durable volume;
- production data migration, secret rotation, Vercel cutover, rollback rehearsal, and 72-hour Mac-off proof;
- PostgreSQL, durable queue, and Edge Runtime, which remain RM-3 through RM-5.

Local osstack preflight on 2026-07-26 returned `osstack 0.12.0`, phase
`S1.5-controls`, healthy daemon, and zero active runs. The installed
`hermes-skill/SKILL.md` still describes the historical S0 scaffold and is not
runtime authority. Use `osstack version` and `osstack health` as the execution
truth; do not modify or upgrade osstack as part of RM-2.

### Named Tunnel Decision

A Named Tunnel is not an RM-2 prerequisite. It still terminates on the Mac mini and therefore does not remove the dependency. Build it only if:

1. the cloud cutover is blocked for more than seven calendar days; and
2. the current Quick Tunnel has another production incident; and
3. the owner approves the temporary bridge.

Otherwise, replace the Quick Tunnel directly with the managed cloud origin. Do not spend an owner gate on `cloudflared tunnel login` during the normal RM-2 path.

## 1. osstack Execution Contract

Use one parent osstack task for RM-2 and child tasks for the work packages below.

Required task states:

```text
rm2-preflight
rm2-baseline
rm2-storage-ports
rm2-architecture-decisions
rm2-container
rm2-shadow
rm2-data-migration
rm2-cutover
rm2-mac-off
rm2-closeout
```

Rules:

- Start from current `origin/main`; record the exact SHA before edits.
- Use the `codex/rm2-*` branch prefix and a fresh isolated worktree for each PR.
- One maker implementation pass and one independent Codex architecture/security review per PR.
- Never print environment values, provider keys, Vercel tokens, database contents, report contents, or client inputs.
- Non-privileged development, tests, image builds, ADR drafting, and shadow code may run automatically.
- Stop at every owner gate listed in Section 14.
- Do not deploy from a dirty checkout.
- Do not change financial formulas or deterministic Vercel registry models.
- Every completed task appends a non-secret record to `docs/evidence/rm2/EXECUTION_LEDGER.md` in `re-fund-ai`.

PR boundaries:

| PR | Branch | Tasks | Merge condition |
|---|---|---|---|
| A | `codex/rm2-baseline` | Tasks 0-1 | Baseline suites green; backup/restore review clean |
| B | `codex/rm2-storage-ports` | Task 2 | Storage and corpus contracts green; no raw-handle escape |
| C | `codex/rm2-adrs` | Task 3 | Independent architecture/security review clean; owner Gate B0 approved |
| D | `codex/rm2-container` | Task 4 | Image, restart, volume, secret scan, and CI green |
| E | `codex/rm2-shadow-tooling` | Task 5 code and monitoring definitions | Shadow tooling tests green; owner Gates B1/B2 still control provisioning |
| F | `codex/rm2-cutover-evidence` | Tasks 6-9 evidence and runbooks | Production gates C0-C2 satisfied; 72-hour evidence accepted |

After each PR merges, remove its worktree, fetch `origin/main`, and create the next branch from that new exact SHA. Do not stack unmerged RM-2 PRs.

## 2. Target Runtime

```mermaid
flowchart LR
    U["User browser"] --> V["Vercel portal-v2"]
    V --> S["Supabase auth and product data"]
    V -->|"Bearer backend contract"| A["Stable managed research API"]
    A --> Q["RM-2 in-process queue"]
    A --> D["Encrypted persistent volume and SQLite"]
    A --> P["LLM and search providers"]
    X["External synthetic monitor"] --> V
    M["Mac mini rollback only"] -. "bounded rollback window" .-> V
```

RM-2 intentionally retains the in-process queue for the shortest Mac-removal path. Therefore:

- exactly one writable backend instance is required;
- production cutover must occur with zero in-flight jobs;
- container restart may still fail queued/running jobs according to the current contract;
- RM-3 remains mandatory for durable queue semantics and horizontal workers;
- the SQLite bridge receives an explicit expiry date in ADR-RM-003.

## 3. Planned File Map

All implementation paths below are relative to `re-fund-ai`.

### Evidence and Decisions

- Create: `docs/evidence/rm2/EXECUTION_LEDGER.md`
- Create: `docs/evidence/rm2/baseline.json`
- Create: `docs/evidence/rm2/contract-fixtures.json`
- Create: `docs/evidence/rm2/corpus-parity.json`
- Create: `docs/adr/ADR-RM-001-runtime-platform.md`
- Create: `docs/adr/ADR-RM-002-data-governance.md`
- Create: `docs/adr/ADR-RM-003-sqlite-bridge.md`

### Storage and Search Boundaries

- Create: `research-backend/src/storage/port.ts`
- Create: `research-backend/src/storage/sqlite.ts`
- Create: `research-backend/src/providers/search/corpus-port.ts`
- Create: `research-backend/src/providers/search/sqlite-corpus.ts`
- Modify: `research-backend/src/db.ts`
- Modify: `research-backend/src/providers/search/research-store.ts`
- Modify: `research-backend/src/startup.ts`
- Test: `research-backend/tests/storage-contract.test.ts`
- Test: `research-backend/tests/corpus-parity.test.ts`

### Runtime, Migration, and Operations

- Modify: `research-backend/Dockerfile`
- Modify: `research-backend/package.json`
- Create: `research-backend/scripts/rm2/inventory.ts`
- Create: `research-backend/scripts/rm2/backup.ts`
- Create: `research-backend/scripts/rm2/restore-verify.ts`
- Create: `research-backend/scripts/rm2/shadow-smoke.ts`
- Create: `research-backend/scripts/rm2/mac-off-probe.ts`
- Test: `research-backend/tests/rm2-inventory.test.ts`
- Test: `research-backend/tests/rm2-backup.test.ts`
- Test: `research-backend/tests/rm2-shadow-smoke.test.ts`
- Modify: `.github/workflows/research-backend-ci.yml`
- Create: `.github/workflows/rm2-synthetic-proof.yml`
- Create: `docs/runbooks/research-backend-cloud-deploy.md`
- Create: `docs/runbooks/research-backend-cloud-rollback.md`
- Create: `docs/runbooks/research-backend-cloud-restore.md`

### Portal Cutover

- Modify: `portal-v2/lib/backend-proxy.ts`
- Test: `portal-v2/tests/backend-origin-contract.test.ts`
- Modify only if the selected deployment flow requires it: `portal-v2/vercel.json`

## 4. Task 0: Preflight and Control-Plane Evidence

- [ ] **Step 1: Locate or clone the implementation repository**

Run:

```bash
gh repo clone gilosbornhello/re-fund-ai
cd re-fund-ai
git fetch origin --prune
git status --short
git rev-parse origin/main
gh pr list --state open --limit 50
```

Expected: a clean checkout, an exact `origin/main` SHA, and no unreviewed RM-2 PR.

- [ ] **Step 2: Create the isolated worktree**

Run:

```bash
git worktree add ../re-fund-ai-rm2-baseline -b codex/rm2-baseline origin/main
cd ../re-fund-ai-rm2-baseline
```

Expected: branch `codex/rm2-baseline` based exactly on the recorded main SHA.

- [ ] **Step 3: Verify the current baseline**

Run:

```bash
npm --prefix research-backend ci
npm --prefix research-backend test
npm --prefix research-backend run build
npm --prefix portal-v2 ci
npm --prefix portal-v2 test
npm --prefix portal-v2 run build
docker build -t re-fund-ai-research-backend:rm2-preflight research-backend
```

Expected: all commands exit 0. If any command fails on clean `origin/main`, stop RM-2 and create a baseline-fix task.

- [ ] **Step 4: Create the RM-2 ledger**

Create `docs/evidence/rm2/EXECUTION_LEDGER.md` with this header:

```markdown
# RM-2 Execution Ledger

This append-only ledger records non-secret evidence for OsbornModel RM-2.
It is independent from the closed 2026-07-25 Release Closeout ledger.

| Time | Event | Repository ref | Evidence | Result |
|---|---|---|---|---|
```

- [ ] **Step 5: Commit the preflight record**

```bash
git add docs/evidence/rm2/EXECUTION_LEDGER.md
git commit -m "docs(rm2): initialize independent execution ledger"
```

## 5. Task 1: Reproducible Baseline and Safe Backup

- [ ] **Step 1: Write failing inventory tests**

Create `research-backend/tests/rm2-inventory.test.ts` covering:

- the output contains schema version, table names, index names, trigger names, FTS object names, row counts, page count, page size, and database SHA-256;
- it excludes row contents, credentials, absolute home paths, report HTML, notes, and corpus text;
- JSON keys are deterministic.

Run:

```bash
npm --prefix research-backend test -- rm2-inventory.test.ts
```

Expected: FAIL because the inventory command does not exist.

- [ ] **Step 2: Implement the inventory command**

Create `research-backend/scripts/rm2/inventory.ts`. It must:

- open a copied database read-only;
- query only SQLite metadata and counts;
- identify WAL, FTS5, and trigger dependencies;
- emit canonical JSON;
- redact absolute paths to basename plus digest;
- fail non-zero if `PRAGMA integrity_check` is not `ok`.

Add:

```json
"rm2:inventory": "tsx scripts/rm2/inventory.ts"
```

to `research-backend/package.json`.

- [ ] **Step 3: Implement backup and restore verification**

Write failing tests in `research-backend/tests/rm2-backup.test.ts`, then create:

- `research-backend/scripts/rm2/backup.ts`, using SQLite's online backup API rather than raw file copy;
- `research-backend/scripts/rm2/restore-verify.ts`, opening the restored copy independently and comparing integrity, schema inventory, row counts, and logical digest.

Add scripts:

```json
"rm2:backup": "tsx scripts/rm2/backup.ts",
"rm2:restore-verify": "tsx scripts/rm2/restore-verify.ts"
```

- [ ] **Step 4: Run non-production verification**

```bash
npm --prefix research-backend test -- rm2-inventory.test.ts rm2-backup.test.ts
npm --prefix research-backend run build
```

Expected: PASS, with no real production data committed.

- [ ] **Step 5: Record sanitized baseline evidence**

Generate `docs/evidence/rm2/baseline.json` from a synthetic fixture database. Production inventory is stored outside Git and referenced only by SHA-256 and counts in the ledger.

- [ ] **Step 6: Commit**

```bash
git add research-backend docs/evidence/rm2
git commit -m "feat(rm2): add safe inventory and verified sqlite backup"
```

- [ ] **Step 7: Review, open PR A, merge, and remove the worktree**

Require an independent data-safety review proving that no production row content, absolute private path, report body, corpus text, or credential can enter committed evidence. Merge only after all required checks pass.

## 6. Task 2: Storage and Corpus-Search Ports

Start from fresh `origin/main` after PR A merges:

```bash
git fetch origin --prune
git worktree add ../re-fund-ai-rm2-storage -b codex/rm2-storage-ports origin/main
cd ../re-fund-ai-rm2-storage
```

- [ ] **Step 1: Characterize existing behavior**

Create `research-backend/tests/storage-contract.test.ts` covering:

- create, fetch, list, and update job;
- save and list sections in index order;
- save and fetch report;
- startup handling of queued and running jobs;
- timestamp and status behavior.

Create `research-backend/tests/corpus-parity.test.ts` with a fixed 200-document fixture containing English, Simplified Chinese, Traditional Chinese, symbols, company names, and near-miss terms. Record result IDs and ordering for FTS5 trigram queries in `docs/evidence/rm2/corpus-parity.json`.

Run both tests and confirm they pass against the current implementation before refactoring.

- [ ] **Step 2: Define the storage port**

Create `research-backend/src/storage/port.ts` with interfaces for:

```ts
export interface JobStorage {
  createResearchJob(taskType: string, title: string, inputJson: string): JobRow;
  createJob(company: string, notes?: string): JobRow;
  getJob(id: string): JobRow | undefined;
  listJobs(taskType?: string, limit?: number): JobRow[];
  updateJob(id: string, patch: JobPatch): void;
  saveSection(section: SectionRow): void;
  listSections(jobId: string): SectionRow[];
  saveReport(jobId: string, html: string): void;
  getReport(jobId: string): string | undefined;
  failInterrupted(): void;
  health(): { ok: true; backend: "sqlite" };
}
```

Move SQLite-specific implementation to `research-backend/src/storage/sqlite.ts`. Keep `src/db.ts` as a compatibility export during RM-2; it must not expose a new raw handle.

- [ ] **Step 3: Define the corpus-search port**

Create `research-backend/src/providers/search/corpus-port.ts` with query and health contracts. Move current FTS5 implementation into `sqlite-corpus.ts`.

Replace `ResearchStore` use of `db.raw` with the corpus port. After this step, run:

```bash
rg -n "\\.raw\\b|better-sqlite3" research-backend/src \
  --glob '!storage/sqlite.ts' \
  --glob '!providers/search/sqlite-corpus.ts'
```

Expected: no raw-handle consumers and no unexpected SQLite imports.

- [ ] **Step 4: Run contract and full suites**

```bash
npm --prefix research-backend test -- storage-contract.test.ts corpus-parity.test.ts
npm --prefix research-backend test
npm --prefix research-backend run build
```

Expected: golden outputs and public API behavior unchanged.

- [ ] **Step 5: Independent review and commit**

The checker must specifically review ownership boundaries, transaction behavior, raw-handle escapes, FTS query parity, and error typing.

```bash
git add research-backend docs/evidence/rm2
git commit -m "refactor(rm2): isolate sqlite storage and corpus search ports"
```

- [ ] **Step 6: Open PR B, merge, and remove the worktree**

Do not begin ADR scoring against an unmerged storage/search contract.

## 7. Task 3: Architecture and Data-Governance Decisions

Start from fresh `origin/main` after PR B merges:

```bash
git fetch origin --prune
git worktree add ../re-fund-ai-rm2-adrs -b codex/rm2-adrs origin/main
cd ../re-fund-ai-rm2-adrs
```

- [ ] **Step 1: Write ADR-RM-001**

Evaluate, from official documentation at execution time, at least three managed-container candidates against:

- always-on Node 22 container;
- encrypted persistent POSIX volume;
- exactly one writable instance;
- stable HTTPS origin;
- secret manager;
- automated restart;
- independent backup export;
- region and data residency;
- egress and monthly total cost;
- CLI/API automation;
- rollback support.

Reject any platform that requires scale-to-zero, ephemeral-only storage, or multiple SQLite writers. Record a recommended platform, runner-up, monthly cost ceiling, region, outage budget, and rejection reasons.

- [ ] **Step 2: Write ADR-RM-002**

Define enforceable policy for:

- public, personal, and client-confidential research inputs;
- generated reports and logs;
- provider credentials;
- region, encryption, retention, deletion, audit, and incident notice;
- provider model-training and data-sharing settings;
- which operators and service identities may access each class.

The ADR must explicitly state that cloud migration does not grant new human access by default.

- [ ] **Step 3: Write ADR-RM-003**

Default recommendation: a bounded SQLite bridge to remove the Mac dependency first, because the current FTS5/CJK behavior is already production-bound. Approve it only if Task 2 proves clean storage/search ports and the selected platform enforces one writer plus durable storage.

Record:

- bridge expiry date, no later than 90 days after cutover;
- PostgreSQL/queue follow-up owner;
- backup and restore mechanism;
- write-freeze cutover;
- rollback boundary;
- explicit prohibition on horizontal writers.

If the evidence supports direct PostgreSQL with equal or lower risk, document the rejection of the bridge and stop this plan before Task 4 so a direct-PostgreSQL execution plan can replace it.

- [ ] **Step 4: Run plan checks**

```bash
rg -n "TBD|TODO|PLACEHOLDER|FIXME" docs/adr/ADR-RM-00*.md
git diff --check
```

Expected: no placeholders and no formatting errors.

- [ ] **Step 5: Open the design PR and stop at Owner Gate B0**

Do not provision infrastructure before the owner approves:

- selected platform and region;
- monthly cost ceiling;
- SQLite bridge or direct PostgreSQL;
- data-governance policy;
- bridge expiry date.

## 8. Task 4: Hermetic Container and Persistent-Volume Contract

Execute only after Gate B0.

Start from fresh `origin/main` after PR C merges:

```bash
git fetch origin --prune
git worktree add ../re-fund-ai-rm2-container -b codex/rm2-container origin/main
cd ../re-fund-ai-rm2-container
```

- [ ] **Step 1: Write failing container contract tests**

Create tests proving:

- Node major version is 22;
- native ABI check runs before HTTP bind;
- database path is supplied through `DATABASE_PATH`;
- production refuses `:memory:` and a path outside the mounted data root;
- `/health` means process alive and `/ready` means storage, queue, corpus, and providers initialized;
- SIGTERM stops accepting work before process exit.

- [ ] **Step 2: Harden the Docker image**

Update `research-backend/Dockerfile` to:

- use an immutable Node 22 image digest selected by CI;
- install with `npm ci`;
- run as a non-root user;
- contain no source-time secrets;
- set a writable mount point such as `/var/lib/osbornmodel`;
- run the ABI check before startup;
- include a health check against `/ready`;
- avoid downloading tools during startup.

- [ ] **Step 3: Add image verification to CI**

Extend `.github/workflows/research-backend-ci.yml` to build the exact production image, scan it, start it with fixture secrets and a temporary mounted volume, verify `/health` and `/ready`, restart the container, and confirm the fixture database remains readable.

- [ ] **Step 4: Verify locally**

```bash
npm --prefix research-backend test
npm --prefix research-backend run build
docker build -t re-fund-ai-research-backend:rm2 research-backend
```

Expected: all checks pass and the restart test proves volume persistence.

- [ ] **Step 5: Review and commit**

```bash
git add research-backend .github/workflows/research-backend-ci.yml
git commit -m "feat(rm2): harden cloud container and volume contract"
```

## 9. Task 5: Shadow Runtime and External Monitoring

Execute only after Owner Gates B1 and B2.

Develop and review the shadow tooling on branch `codex/rm2-shadow-tooling` before provisioning. The branch must start from current `origin/main` after PR D merges.

- [ ] **Step 1: Provision the shadow service**

Use the ADR-approved platform automation. Requirements:

- one writable instance;
- stable HTTPS origin;
- encrypted persistent volume;
- production-like region;
- no public provider credentials in build arguments;
- backend Bearer enforced;
- platform access restricted to owner and service identities.

- [ ] **Step 2: Rotate secrets**

Generate new backend and provider credentials directly into the platform secret manager. Do not transmit values through chat, osstack events, Git, command arguments, or logs. Retain old Mac credentials only through the bounded rollback window, then revoke them.

- [ ] **Step 3: Implement shadow smoke**

Create `research-backend/scripts/rm2/shadow-smoke.ts` and tests. It must verify:

- `/health` and `/ready`;
- unauthenticated protected routes return 401;
- authenticated search, pitch, DCF, diligence, research, and report retrieval;
- restart behavior;
- typed provider failure;
- financial golden outputs unchanged.

- [ ] **Step 4: Configure monitoring**

Select the external synthetic monitor approved in ADR-RM-001. It must live outside the Mac, Vercel, Cloudflare, and the selected backend platform.

Create `.github/workflows/rm2-synthetic-proof.yml` only as a supplemental auditable proof runner, not the sole availability monitor. It must never print credentials or response bodies.

- [ ] **Step 5: Verify the shadow**

Run the shadow suite against the stable origin and store only timestamps, status codes, latency, correlation IDs, and output digests in the ledger.

Expected: all journeys pass; zero real payloads are committed.

## 10. Task 6: Production Data Migration and Restore Drill

- [ ] **Step 1: Assert the cutover preconditions**

Before copying production data:

- Mac backend is healthy;
- database integrity is `ok`;
- zero jobs are `queued` or `running`;
- WAL is checkpointed;
- a fresh online backup exists;
- backup SHA-256 and sanitized inventory are recorded;
- the shadow service is stopped or read-only.

- [ ] **Step 2: Restore into the cloud volume**

Restore the online backup to a new path, verify it independently, then atomically select it as the shadow database. Do not overwrite the only good copy.

- [ ] **Step 3: Rebuild or verify FTS objects**

Run the fixed CJK/trigram parity suite against the cloud copy. Compare IDs, ordering, counts, and normalized output digest with the RM-0 baseline.

- [ ] **Step 4: Run the independent restore drill**

Restore the same backup into a second clean location or disposable service and run integrity, schema, row-count, report-digest, and corpus-parity checks.

- [ ] **Step 5: Record the rollback boundary**

The ledger must state:

- last Mac-authoritative write time;
- first cloud-authoritative write time;
- whether rollback can discard cloud writes;
- the exact maximum observation window for a lossless Mac rollback.

No improvised dual-write or data merge is allowed.

## 11. Task 7: Reviewed Vercel Cutover

Execute only after Owner Gate C0.

- [ ] **Step 1: Freeze writes and confirm zero in-flight work**

Reject new job submissions with a typed maintenance response, wait for active work to reach zero, and take the final backup.

- [ ] **Step 2: Change only the backend origin**

Update Vercel production `RESEARCH_BACKEND_URL` to the stable cloud origin without printing its value. Do not change the frontend contract or backend Bearer value in the same deployment unless the approved rotation requires it.

- [ ] **Step 3: Deploy and verify**

Run authenticated production smoke tests for:

- diligence create, poll, complete, report;
- research create, poll, complete, report;
- search;
- pitch;
- DCF generation and recompute;
- history/list routes;
- unauthenticated denial.

- [ ] **Step 4: Reopen writes**

Reopen job submission only after all smoke tests pass.

- [ ] **Step 5: Rehearse rollback**

Perform a no-write rollback rehearsal:

1. confirm the old Mac origin remains healthy;
2. verify the documented Vercel environment rollback command without exposing values;
3. restore the cloud origin;
4. verify the production alias and smoke suite again.

Do not create new jobs during the rehearsal.

## 12. Task 8: 72-Hour Mac-Off Gate

Execute only after Owner Gate C1 approves cadence and spending.

- [ ] **Step 1: Power off the Mac mini**

Do not merely stop `research-backend`; power off the machine so power, launchd, network, disk, and tunnel dependencies are all removed.

- [ ] **Step 2: Run layered synthetic traffic for 72 continuous hours**

Minimum evidence:

- `/health` and `/ready`: every 5 minutes;
- deterministic DCF recompute: every 30 minutes;
- authenticated search: every 4 hours;
- complete job to report retrieval: every 8 hours;
- one deliberate cloud-container restart during an idle interval;
- one provider-failure simulation in the shadow environment.

Set the monetary cap before starting. Reaching the cap pauses and fails the gate; it does not shorten the 72 hours.

- [ ] **Step 3: Failure criteria**

Fail the gate on:

- any production request reaching a `trycloudflare.com` origin;
- any need to power on the Mac to complete a public journey;
- lost or corrupted persisted data;
- financial golden-output drift;
- missing correlation ID for a failed synthetic request;
- external monitor silence during an outage.

- [ ] **Step 4: Complete post-cutover review**

Record uptime, probe count, failures, provider spend, restore evidence, origin configuration proof, and remaining RM-3 limitations.

## 13. Task 9: Close RM-2 and Open RM-3

Execute only after Owner Gate C2.

- [ ] **Step 1: Remove the Quick Tunnel from production**

Remove `trycloudflare.com` from Vercel production configuration and the default production runbook. Keep Mac scripts only under a clearly marked rollback/Edge archive.

- [ ] **Step 2: Revoke old credentials**

Revoke the provider and backend credentials that lived on the Mac. Verify presence and rotation state without printing values.

- [ ] **Step 3: Final verification**

```bash
npm --prefix research-backend test
npm --prefix research-backend run build
npm --prefix portal-v2 test
npm --prefix portal-v2 run build
git diff --check
```

Expected: all pass from a clean checkout.

- [ ] **Step 4: Publish the RM-2 closure report**

The report must classify:

- `merged`;
- `deployed`;
- `production_verified`;
- `blocked`;
- `deferred_to_rm3`;
- `deferred_to_rm5`.

It must not call the complete Runtime Migration finished. RM-3 durable state and RM-5 Edge trust remain separate programs.

- [ ] **Step 5: Create the RM-3 handoff**

RM-3 must cover PostgreSQL, durable queue selection, idempotency, leases, heartbeat, bounded retries, cancellation, dead-letter behavior, and restart recovery.

## 14. Owner Gates

| Gate | Owner decision/action | Execution stop |
|---|---|---|
| B0 | Approve ADR-RM-001/002/003: platform, region, cost ceiling, data governance, SQLite bridge, 90-day maximum | Before provisioning |
| B1 | Create/authorize platform account, billing, region, and spending limit | Before shadow deployment |
| B2 | Approve secret rotation; enter new values only through platform UI/CLI hidden input | Before shadow start |
| C0 | Approve production data copy, write freeze, and Vercel origin cutover | Before production writes |
| C1 | Approve 72-hour cadence and provider-spend cap | Before Mac power-off |
| C2 | Accept post-cutover evidence and close RM-2 | Before removing rollback path |

The Named Tunnel owner gate is deliberately removed from the normal path.

## 15. Acceptance Gate

RM-2 is complete only when:

- the Vercel production origin is a stable managed-cloud URL;
- production contains no Quick Tunnel URL;
- the Mac mini remains powered off for 72 hours under scheduled traffic;
- diligence, research, search, pitch, DCF, and report retrieval pass;
- cloud SQLite is on encrypted durable storage with exactly one writer;
- backup and independent restore pass;
- financial and report golden outputs do not change;
- production secrets are rotated into the platform secret manager;
- external monitoring is independent of all primary failure domains;
- the Vercel rollback is rehearsed;
- the bridge expiry and RM-3 owner are recorded.

RM-2 completion means the Mac is no longer required for public production. It does not mean queue durability, horizontal scaling, PostgreSQL migration, or Edge Runtime security is complete.

## 16. osstack Start Command

From the `re-fund-ai` repository checkout, submit one parent task using this exact objective:

```text
Execute the OsbornModel RM-2 Cloud Backend Deployment plan from
/Users/gilbertchen/Documents/CODE/osborn-pa/docs/superpowers/plans/2026-07-26-osbornmodel-rm2-cloud-backend-deployment.md.

Use osstack as the control plane and coordinate Claude Code as maker and Codex as independent checker. Start from current origin/main in an isolated worktree. Execute Tasks 0-3 automatically with TDD, exact evidence, one PR per coherent work package, and append-only rm2 ledger events. Stop at Owner Gate B0 before provisioning infrastructure. Never print credentials or production environment values. Do not modify the closed Release Closeout ledger, financial formulas, deterministic Vercel models, osstack stable runtime, or Hub/Catalog repositories.
```
