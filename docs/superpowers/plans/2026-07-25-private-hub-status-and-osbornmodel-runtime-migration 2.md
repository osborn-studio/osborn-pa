# Private Hub Foundation Status and OsbornModel Production Runtime Migration

**Date:** 2026-07-25 (rev 2 — independently re-verified and challenge-audited by Claude the same day; see Section 0 addendum and Section 12 challenge log; pending Codex independent review)

**Status:** Original implementation landed; current Hub catalog acceptance has regressed; cross-product program incomplete; OsbornModel runtime migration proposed and ready for engineering review

**Source plan:** `docs/superpowers/plans/2026-07-14-osstack-private-hub-foundation.md`

**Scope:** Record the verified completion state of the original two-repository plan, then define the next independent production-architecture workstream for OsbornModel.

---

## 0. Audit Addendum — 2026-07-25 Independent Re-verification (Claude)

Every externally checkable claim below was re-verified on 2026-07-25 against live GitHub state, local clean checkouts, and production probes. Verdicts:

| Claim in this document | Re-verification result |
|---|---|
| Hub `main` = `75d54b56`, Catalog `main` = `6f1d204` | **Confirmed** live on GitHub. Note: PR #7 (`cf6a88c6`) merged 2026-07-17 *before* PR #6 (`75d54b56`, 2026-07-18); the Section 2 list is numeric order, not chronological. |
| PA PRs #47–#56 open, #51 open, #72 open draft | **Confirmed** — all 11 open as listed. |
| osstack PR #137 open; `hermes-skill/SKILL.md` says `version: 0.0.0` | **Confirmed** on remote `main`. |
| `research-backend` `/search` and `/fresh-data` outside Bearer middleware | **Confirmed in code**: `src/routes.ts:35–40` guards only `/jobs*`, `/pitch`, `/dcf*`; `/fresh-data` (`:44`) and `/search` (`:58`) are unguarded. |
| In-memory queue, local SQLite, Quick Tunnel | **Confirmed**: `src/queue.ts` (process-local `JobQueue`), `src/db.ts` (`better-sqlite3`), `ops/tunnel-sync.sh` + `ops/supervise.sh` (grep `trycloudflare.com`). |
| `privilegedAuth()` accepts any authenticated session | **Confirmed**, with a material mitigating fact this document omitted: production GoTrue has `disable_signup: true` (probed 2026-07-20), so no second account can currently be created. The flaw is real but **latent, not presently exploitable**. Full evidence: `osborn-runtime/PA-DEBT-WAVE-POSTHOC-AUDIT-2026-07-20.md`. |
| `sync-agents-up.mjs` anon-key breakage; voice-diary silent fallback | **Confirmed** (same 2026-07-20 audit; Codex data-security review verdicts recorded there). Remediation task chips for all three PA items were already spawned on 2026-07-20. |
| Hub catalog `npm run check` FAIL 24/219 | **Not re-run in this pass** (accepted as reported). Caution: a raw `find skills -name SKILL.md` on the Catalog checkout returns **318** files, vs the 219 "file-backed skills" the validator enumerates. The two counts use different enumeration bases — Section 4.2's ratchet MUST pin the exact validator enumerator and a committed baseline file, or every future audit will disagree on the denominator. |

**New finding that upgrades a P0 item to a quick win:** the Vercel proxy (`portal-v2/lib/backend-proxy.ts:18`) already injects `Authorization: Bearer BACKEND_API_KEY` on **every** proxied call including `/api/search`, and `/fresh-data` has **zero** portal callers. Therefore adding the two missing `app.use` guards on the backend is a **zero-downtime, zero-caller-impact change** that does not need to wait for the RM-1 wave. It should ship as an immediate standalone fix (see revised Section 11).

---

## 1. Executive Decision

The original **osstack and Private Hub Foundation** plan has landed all nine implementation deliverables. A fresh clean-checkout audit, however, found that the current combined Hub plus Catalog state no longer passes the plan's required `npm run check`. The foundation is therefore **historically delivered but not fully reproducible as complete today**.

This conclusion applies only to that plan's deliberately narrow scope. It does **not** mean that OSBORN PA, osstack, Osborn Hub, OsbornModel, OsbornAlpha, or the wider product portfolio is complete.

| Measure | Result |
|---|---:|
| Original implementation deliverables landed | **9 / 9** |
| Strict current Task closure | **7 / 9 fully reproducible; Tasks 4 and 9 reopened for verification closure** |
| Historical step evidence | **51 / 51 claimed by merged work and the execution ledger** |
| Current reproducible step intents | **48 / 51; three steps share the same failed Hub catalog check** |
| Current Completion Gate clauses | **10 / 11 supported; the final full-verification clause is failing** |
| Technical closure waves now remaining inside the foundation boundary | **1: Hub Catalog Compliance and CI Gate Restoration** |
| Owner/external follow-ups outside the original completion gate | **2** |
| New independent production workstream | **1: OsbornModel Production Runtime Migration** |

The unchecked boxes in the 2026-07-14 source plan are partly archival tracking drift: implementation occurred through isolated worktrees, GitHub PRs, the Mac mini two-agent protocol, and the append-only execution ledger rather than by editing the source-plan checkboxes. They must not, however, be replaced with an unconditional `51 / 51 current` claim. The following three verification steps cannot be reproduced against current remote `main` checkouts:

- Task 4 Step 5: `npm test && npm run check`.
- Task 9 Step 1: focused Hub verification including `npm run check`.
- Task 9 Step 6: full Hub verification including `npm run check`.

All three are blocked by the same catalog governance defect described in Section 4. The implementation code for Tasks 4 and 9 exists; their current acceptance checks do not pass.

### Scope Correction

There is no evidence for an "all products complete" conclusion. The long session covered several different programs:

1. OSBORN PA product architecture and Knowledge-to-Action.
2. Knowledge-to-Action production migration and security remediation.
3. Osborn Hub Phase 2A and Phase 2A.5 operationalization.
4. osstack Phase 2B integration, stable-control-plane promotion, and repeated runtime incidents.
5. R2 backup/restore and real team/commercial pilots.
6. PA multi-tenant data and RLS debt closure.
7. OsbornModel product upgrades and its still-transitional research runtime.
8. OsbornAlpha/stock-monitor product defects and incomplete real-data journeys.

Most of the session length came from implementing, reviewing, deploying, recovering incidents, and preserving evidence across these workstreams. Completion of one implementation plan cannot close the other seven.

The central execution ledger currently says `Technical debt: NONE outstanding`. That sentence is valid only for the fixed Phase 2/2.1 closure scope at the time it was written. Later code and product audits found additional work, so it must not be used as a global portfolio status.

The two remaining owner/external items are:

1. A real client-owned pilot, currently `awaiting_owner_source` and formally deferred.
2. Legal and commercial review before any public sale; the existing commercial release remains a private, internal-use-only pilot.

These items must stay visible, but neither is the cause of the reopened Hub catalog verification gate.

---

## 2. Verified Evidence Baseline

This audit used clean checkouts of current remote `main` branches, merged PR records, repository files, CI definitions, the central execution ledger, and fresh local verification.

| Repository | Audited `main` | Relevant evidence |
|---|---|---|
| `gilosbornhello/osborn-studio-skill-hub` | `75d54b56` | PRs #1-#7 merged; code CI passes, but it intentionally excludes catalog-data validation |
| `gilosbornhello/osstack` | `19d0d17` | PRs #138, #146, #149, #150 merged; clean build, typecheck, lint, and full test suite pass when run in documented build-first order |
| `gilosbornhello/osborn-pa` | `d59d1a3` | Execution ledger says `phase_2_complete` and `phase_2_1_technical_closure_complete` |
| `gilosbornhello/osborn-skill-catalog` | `6f1d204` | Team and commercial pilot evidence retained; 195 imported bundles currently fail the Hub release contract |

Primary merge evidence:

- Hub PR #1, merge `d97fceb`: Tasks 1-5 independent Hub foundation.
- Hub PR #3, merge `e2a2b7c`: storage, backup, restore, transaction, read-view, and operational hardening.
- Hub PR #4, merge `86410ef`: real candidate companion CLI.
- Hub PR #5, merge `ade72ec`: formal immutable release transaction and release evidence.
- Hub PR #6, merge `75d54b56`: owner-approved private commercial pilot.
- Hub PR #7, merge `cf6a88c6`: deprecation metadata and test-fixture exclusion.
- osstack PR #138, merge `f1ecf0ee`: Tasks 6-8 plus cross-repository E2E.
- osstack PR #146, merge `fa25d4b6`: final control-plane closure.
- osstack PR #149, merge `4f42895`: post-review runtime hardening.
- osstack PR #150, merge `19d0d17`: Phase 2.1 technical closure.

Fresh verification results:

| Verification | Result |
|---|---|
| Hub package contract | **23 / 23 pass**; example contract valid |
| Hub foundation | **48 / 48 pass** |
| Hub Phase 2A.5 | **128 / 128 pass** |
| Hub full unit suite | **242 / 242 pass** |
| Hub full catalog check | **FAIL: 24 / 219 file-backed skills valid** |
| osstack lint | **Pass: 458 files** |
| osstack build | **Pass: 20 workspace projects** |
| osstack typecheck | **Pass: 20 workspace projects** |
| osstack full test suite | **Pass after the required build-first step** |

The initial direct osstack subpackage test attempt failed because workspace packages import built `dist/` entries. The repository CI explicitly requires build before test, and the correctly ordered rerun passed. This was an audit-command ordering error, not an osstack product regression.

---

## 3. Original Plan Completion Matrix

| Task | Status | Verified outcome |
|---|---|---|
| 1. Open Hub Package Contract | **Done** | JSON Schema, canonical vectors, deterministic validation, digest checks, contract scripts, and interoperability tests exist on Hub `main`. |
| 2. Candidate Registration | **Done** | External source is registered by deterministic candidate identity without copying working source; idempotency and client restriction gates are tested. |
| 3. Atomic Immutable Releases | **Done and hardened** | Immutable packages, same-identity idempotency, byte-conflict rejection, durable storage adapter, secret admission scan, fsync, and path/symlink protections are implemented. |
| 4. Namespace and Rights Catalog | **Implementation done; current verification reopened** | Audience-aware namespace/rights projection exists, but Task 4's final Hub check now fails against the current Catalog. |
| 5. Publication Evidence | **Done and hardened** | Successful publication returns immutable release identity and digest; blocked/error results do not invent identity; publication runs through the formal transaction. |
| 6. Hub Contract in osstack | **Done** | Typed Hub package contract, vectors, parser, exports, and compatibility tests exist in `@osstack/contracts`. |
| 7. Loop Publication Evidence | **Done** | `published_asset` is persisted; `loop.skill.release_recorded` is emitted; reports render release identity, digest, gate, namespace, and reasons. |
| 8. CLI Candidate and Publish | **Done** | `osstack hub candidate` and `osstack hub publish` use argument arrays, real Hub tooling, fail-closed gates, and JSON contracts. |
| 9. Cross-Repository Proof | **Historical proof done; current full gate reopened** | Real companion and publication E2E, loop evidence, daemon restart recovery, R2 restore drill, team pilot, commercial pilot, and blocked-rights paths were verified, but the required current Hub full check fails. |

### Implementation Deviations That Are Not Gaps

- Planned `tooling/build_catalog.test.mjs` became `tooling/catalog_projection.test.mjs`.
- Planned `tooling/osstack_publish.test.mjs` exists as `tests/osstack_publish.test.mjs`; additional coverage lives in `publish_txn.test.mjs` and `publish_release.test.mjs`.
- Early `dist/packages/...` evidence evolved into a durable logical `storage_key` backed by the authoritative external store. This is a stricter production implementation, not a missing `packagePath`.
- The plan required a blocked client-rights case, which passed. A real client-owned production pilot was not part of the original Completion Gate and is explicitly deferred.

---

## 4. Completion Gate Reconciliation

Ten original clauses remain supported by implementation and tests:

- A third-party producer can register a candidate without osstack and without source copying.
- osstack can register a candidate and publish a Hub-managed asset through CLI argument arrays.
- Candidate registration remains separate from release promotion.
- Source provenance binds to an exact repository commit.
- Hub owns immutable namespace, asset, and version release identity.
- Repeat publication is idempotent; changed bytes at the same identity are rejected.
- Client scope requires restrictions and redaction evidence.
- Existing Hub assets remain compatible through additive ownership defaults.
- Existing retry, busy, blocked, and error behavior remains compatible.
- Release identity appears in loop state, events, reports, and proof evidence.

The eleventh clause, "Full tests, typechecks, and builds pass in both repositories", is **not currently satisfied as written**. Hub code tests pass, but the required Hub `npm run check` exits with code 2 against the authoritative sibling Catalog.

### 4.1 Catalog Governance Regression

The failing state is precise and reproducible:

- Catalog commit `2760f2c` imported 195 file-backed bundles before this plan: 33 Claude Code, 93 Hermes Agent, 29 Codex, and 40 gbrain bundles.
- Those 195 bundles account exactly for the current invalid set. Only 24 of 219 file-backed skills pass `validate_skill.mjs`.
- Common failures include missing license, changelog, evals, provenance, scorecard, security review, trigger boundaries, and contract fields.
- `build_store.mjs` still builds a 368-skill surface from 360 base records plus 219 local overlays, with 211 overlapping IDs. Invalid overlays are therefore not automatically quarantined from the built Store.
- Hub code CI deliberately omits catalog-data checks because the data lives in a sibling repository.
- Catalog deployment CI runs Hub unit tests and anti-shrink checks, but does not run `validate_skill.mjs` or `npm run check`.

This creates a real governance gap: a bundle can be collected, overlaid, built, and deployed while failing the release-readiness contract.

### 4.2 Required Closure: Hub Catalog Compliance

Create an independent closure wave before restoring a `complete` status:

1. Define explicit lifecycle tiers for `metadata-only`, `collected/candidate`, `managed`, and `released` assets.
2. Keep `skills/` as the governed managed-asset layer, or change the validator and projection contract explicitly. Do not leave directory meaning ambiguous.
3. Do not fabricate licenses, evals, or security evidence for the 195 imports.
4. Quarantine non-ready imported bundles from managed/public release projections, or materialize them through the real Hub gates.
5. Add a catalog CI gate using the checked-out Hub validator. At minimum, fail on every new invalid bundle and ratchet the existing invalid baseline downward. The gate MUST pin (a) the Hub validator to an exact commit SHA and (b) the enumeration basis as a committed machine-readable baseline file — raw `SKILL.md` file counts on the Catalog checkout (318) already disagree with the validator's enumeration (219), so an unpinned denominator will make every future audit report different numbers.
6. Require the production deployment workflow to consume only the validated projection.
7. Restore clean-checkout `npm test && npm run check` and record the evidence in the execution ledger.

Closure gate:

- Either all 219 file-backed skills are valid, or the 195 collected bundles are represented outside the managed layer and every remaining managed skill is valid.
- Catalog deployment cannot publish a newly invalid managed asset.
- Hub `npm run check` passes against the authoritative Catalog checkout.
- Tasks 4 and 9 can then return to strict `done`, and the current Completion Gate can return to `11 / 11`.

Additional outcomes delivered beyond the original plan:

- Cloudflare R2 encrypted backup and non-vacuous independent restore drill.
- Authoritative external Hub store and per-release locator index.
- Fail-closed OsbornModel read-only consumer view.
- Owner-bound commercial approval evidence.
- Fixture deprecation while preserving audit and restore ability.
- Versioned Node runtime, stable osstack control-plane isolation, guarded DB access, doctor checks, rollback, and bounded soak.

---

## 5. Cross-Product Open Work Register

The following items are verified open, deferred, or unresolved as of this audit. This register is broader than the original Private Hub plan.

### 5.1 Priority 0: Production and Security

| Workstream | Verified current state | Required outcome |
|---|---|---|
| Hub catalog governance | `npm run check` currently reports only 24 of 219 file-backed skills valid; deployment CI does not enforce this validator | Execute Section 4.2, quarantine or materialize the 195 imports, and restore a blocking catalog compliance gate |
| OsbornModel production runtime | `/diligence`, research, search, pitch, and generic DCF still depend on Mac mini, local SQLite, an in-memory queue, and a Quick Tunnel | Execute the Runtime Migration in Part II; public production must work with the Mac powered off |
| OsbornModel backend route protection | Code-verified: `src/routes.ts:35–40` guards `/jobs*`, `/pitch`, `/dcf*` only; `/fresh-data` (`:44`) and `/search` (`:58`) are open. Anyone holding the current tunnel URL can burn paid search-provider quota unauthenticated. Verified safe to fix immediately: the Vercel proxy already sends the Bearer on `/search`, and `/fresh-data` has zero portal callers | **Quick win — do not wait for RM-1.** Add the two guards + a fail-closed contract test, deploy, and verify direct tunnel calls return 401. Keep an env-flag rollback for one release |
| OSBORN PA supported security runtime | Draft PR #72 upgrades Next 14/React 18 to patched Next 16/React 19 and reports 12 prior production dependency findings; it is not merged into `main` | Rebase/review the draft, rerun the full gate, merge, deploy, and verify rollback |
| PA privileged session boundary | `privilegedAuth()` accepts any authenticated Supabase session without an owner/role/entitlement check. Mitigation verified 2026-07-20: production `disable_signup: true`, so the flaw is latent, not currently exploitable. Remediation task chip already spawned | Define the intended authorization policy (owner-ID match against `OWNER_USER_ID` at minimum) and enforce it before registration or multi-user access expands. This is a **hard precondition** for merging the PA Knowledge Layer workspace/multi-user PRs (#52–#56) |

### 5.2 Priority 1: Broken or Misleading Operations

| Workstream | Verified current state | Required outcome |
|---|---|---|
| Agent configuration sync | `apps/web/scripts/sync-agents-up.mjs` still uses the anon key after agent-table RLS lockdown and logs per-row errors while exiting successfully (verified 2026-07-20; remediation task chip spawned) | Use the service role, fail non-zero on partial failure, add tests, and verify a real sync |
| Voice diary durability | `/api/voice-diary` swallows Supabase failures and returns `success:true` with `storage:"activity-log"` even when durable persistence did not occur (verified 2026-07-20; remediation task chip spawned; note the graceful-fallback response shape is intentional — the defect is the zero-telemetry failure path) | Return an honest degraded/failure state, emit safe telemetry, and test the unavailable-DB path |
| Cross-product error observability | The requested three-day error collection was not completed as a durable, repeatable system | Add product-specific error sources, correlation IDs, incident grouping, retention, and a daily review surface |
| Hub deployment authority | Hub README still records a MacBook-side collector that may deploy `osbornhub.com` outside the guarded path | Complete the MacBook handoff and revoke or remove the bypass deployment route |
| osstack skill metadata | `hermes-skill/SKILL.md` still says `S0`, `0.0.0`, and only health/version work, while the actual CLI is `0.12.0` | Update, test, publish, and reinstall the skill metadata; disposition open PR #137 |

### 5.3 Priority 1: Product Functions Not Integrated

| Workstream | Verified current state | Required outcome |
|---|---|---|
| PA Knowledge Layer M1-M5 | PRs #47-#50 and #52-#56 remain open as a stacked branch chain; they contain canonical identity, grain extraction, lexical/vector search, workspace permissions, MCP, enterprise UI, and workspace filtering | Reconcile against the newer Knowledge-to-Action/main schema; merge in a reviewed order or explicitly supersede and close each PR |
| PA default product entry | PR #51 changes the default home from `/today` to `/workspace` but remains open | Re-evaluate against the approved three-entry information architecture and merge or close |
| Knowledge Reader repositioning | Knowledge-to-Action exists, but the broader enterprise knowledge layer and its workspace/search/MCP experience are not on `main` | Produce one consolidated product acceptance matrix from capture through recall and actionization |
| Unified review and reminders | A two-lane `/review` center was delivered, but proactive reminder policy, scheduled reviews, and measurable completion behavior are not proven as a finished product loop | Add reminder scheduling, review cadence, user controls, and end-to-end usage evidence |
| Personal Event Timeline and journal behavior | Event and journal foundations exist, but the intended automatic daily narrative and user-facing review habit are not proven complete | Define the daily/weekly review journey and verify it with real usage rather than route existence |

### 5.4 Separate Product Defect: OsbornAlpha / stock-monitor

The earlier `688472.SH` screenshot is not an OsbornModel error. It comes from the separate `stock-monitor` / OsbornAlpha codebase:

- `src/app/stock/[ticker]/page.tsx` calls `getStockOrStub()` from `src/lib/data/mock.ts`.
- The page explicitly renders "本 demo 仅含有限的 mock 数据" when the ticker is outside the curated mock universe.
- Therefore the defect is an incomplete real-data stock-detail journey, not a Mac mini research-backend outage.

Required outcome:

- Replace the mock-only lookup with the authenticated real quote/fundamental/research data path.
- Preserve an explicit demo fixture mode for tests only.
- Add a regression test for a valid real ticker such as `688472.SH`.
- Verify stock detail, watchlist, quote, AI perspective, and error states in production.

### 5.5 Owner and External Work

| Item | State | Completion condition |
|---|---|---|
| Real client pilot | `awaiting_owner_source` | Owner supplies repository, exact commit, relative path, client owner, and restrictions; then run the existing client gate and pilot. |
| Public-sale legal review | External | Owner and qualified counsel approve license, liability, privacy, data-processing, customer terms, and resale boundaries. |

### 5.6 Explicit Productization Exclusions From the Original Plan

The source plan explicitly excluded the following. They are not implementation failures in Tasks 1-9, but they remain real product work:

| Capability | Current classification | Required product decision |
|---|---|---|
| SaaS organization authentication | **Not delivered by the foundation** | Define tenant, organization, role, invitation, entitlement, and audit boundaries |
| Subscription billing | **Not delivered** | Define plans, usage/seat entitlements, invoicing, cancellation, and enforcement |
| Model Studio | **Not delivered** | Decide whether this belongs in OsbornModel, Hub, or a separate runtime product |
| Public marketplace discovery | **Not delivered** | Define listing, ranking, trust, review, seller, moderation, and purchase journeys |
| Graphical osstack dashboard | **Explicitly excluded** | Keep CLI-first unless a validated operator workflow requires a UI |
| Generic external Candidate promotion | **Explicitly excluded** | Design a reviewed transformation from external reference to Hub-managed source without collapsing registration and release |
| Monthly Team packaging | **Commercial layer only, not implemented by the plan** | Define packaged service, included products, limits, support, billing, and renewal behavior |
| Cloud authoritative artifact store | **Not delivered** | Current authority is Mac mini filesystem with encrypted R2 backup; decide the migration trigger and storage adapter |

### 5.7 Unknown Until Reconciled

The following product areas were discussed but were not comprehensively audited in this document:

- final Workspace / Priority Matrix / Knowledge navigation acceptance;
- Strategic Radar to Goal/Project conversion quality;
- Agent Portal/Ops Cockpit product decision;
- OsbornModel model-by-model product acceptance beyond the runtime layer;
- iHiking, iDiving, OSCut, OSEdit, and other portfolio products.

They must remain `unknown`, not silently classified as done.

### 5.8 Documentation Drift Found During This Audit

The remote `osstack/hermes-skill/SKILL.md` still declares `version: 0.0.0` and “S0 scaffold”, while the actual CLI is `0.12.0` and the stable control plane supports substantially more functionality. This is independent of the Hub catalog verification failure, but it should be corrected as a small documentation-release task. Open PR #137 partially addresses capability documentation but does not by itself prove the installed Hermes skill metadata is current.

---

# Part II: OsbornModel Production Runtime Migration

## 6. Project Charter

**Project name:** OsbornModel Production Runtime Migration

**Goal:** Remove the mandatory Mac mini dependency from OsbornModel's public production journeys while preserving existing API behavior, financial outputs, access controls, reports, and audit evidence.

This is a new workstream. It was not part of the original osstack/Private Hub Phase 2 scope, and it must not be confused with the separate Hub catalog verification regression.

### Current Verified Architecture

```mermaid
flowchart LR
    U["User browser"] --> V["Vercel portal-v2"]
    V --> S["Supabase auth and product data"]
    V --> T["Ephemeral Cloudflare Quick Tunnel"]
    T --> M["Mac mini research-backend :8990"]
    M --> Q["In-memory job queue"]
    M --> DB["Local SQLite and FTS5"]
    M --> P["LLM, search, diligence, pitch, and generic DCF"]
```

The five deterministic registry models run on Vercel and do not require the Mac mini. The following journeys still proxy to `research-backend`:

- diligence jobs and reports;
- general research jobs and reports;
- search;
- pitch generation;
- generic DCF and recompute.

### Current Failure Domains

Any one of these can break authenticated product journeys:

- Mac mini power, sleep, network, or disk-mount failure;
- launchd process failure;
- mutable Homebrew Node version and native `better-sqlite3` ABI drift;
- in-memory queue loss on restart;
- local SQLite availability or corruption;
- Quick Tunnel rotation;
- failed Vercel environment synchronization;
- missing end-to-end monitoring and alerting.

---

## 7. Target Architecture

```mermaid
flowchart LR
    U["User"] --> V["Vercel Portal and BFF"]
    V --> S["Supabase Auth and PostgreSQL"]
    V --> API["Stable Research API domain"]
    API --> Q["Durable job queue"]
    Q --> W["Managed worker runtime"]
    W --> S
    W --> O["Report and artifact storage"]
    E["Optional Osborn Edge Runtime"] --> API
```

Target principles:

1. Public production must work while the Mac mini is powered off.
2. Vercel communicates with a stable backend origin; no rotating Quick Tunnel URL is stored in production configuration.
3. Jobs survive API and worker restarts.
4. All state-changing requests have idempotency and durable status.
5. Existing endpoint contracts remain compatible during migration.
6. Mac mini becomes an optional Edge Runtime for private corpus, local models, or enterprise-local execution.
7. Deterministic registry-model execution remains isolated from research-backend migration.

---

## 8. Delivery Sequence

### Phase RM-0: Baseline and Contract Freeze

**Purpose:** Capture behavior before infrastructure changes.

- Inventory all portal routes that proxy to `research-backend`.
- Record request/response/error contracts and representative sanitized fixtures.
- Add correlation IDs across Vercel proxy, API, queue, worker, and report.
- Back up SQLite, local research corpus, reports, launchd configuration, and production environment metadata.
- Record current latency, completion rate, restart behavior, and known failure modes.
- Confirm no secret values appear in evidence.

**Gate:** Reproducible contract suite, data inventory, backup, and rollback baseline exist before any production change.

### Phase RM-1: Immediate Transitional Hardening

**Purpose:** Reduce recurrence while cloud migration is built.

- Pin a versioned Node 22 runtime; do not execute through mutable `/opt/homebrew/bin/node`.
- Prefer the existing Node 22 Docker image or a checksum-pinned internal-disk runtime.
- Add startup ABI verification for `better-sqlite3`; fail closed before accepting traffic.
- Protect every backend route except `/health` with the backend authentication contract. In particular, verify and close direct access to `/search` and `/fresh-data`. (Verified 2026-07-25: the Vercel proxy already sends the Bearer on every proxied route and `/fresh-data` has no portal caller, so this is a zero-downtime change — pull it forward as an immediate fix rather than batching it into RM-1.)
- Add `research-backend` install, build, all tests, secret scan, and container build to GitHub CI.
- Replace Quick Tunnel with a named, stable tunnel as a temporary bridge.
- Add readiness checks that fail when SQLite, queue initialization, provider configuration, or corpus initialization fails.
- Add external health monitoring and alerts for API, worker, tunnel, and stale job age.
- Make tunnel/config synchronization verify the deployed Vercel value and the reachable backend before declaring success.

**Gate:** Node upgrades and tunnel rotation can no longer silently break production; backend CI is mandatory; direct unauthenticated backend access is closed.

### Phase RM-2: Move the Existing Backend Off Mac

**Purpose:** Remove the Mac mini from the required production path with minimal product-code change.

- Produce a platform decision matrix (ADR) before any deployment: candidates must be scored on persistent-volume support, single-instance guarantees, secret management, egress cost, and monthly price. **Constraint that must be stated explicitly:** keeping SQLite means exactly one writable instance and no scale-to-zero — this rules out serverless platforms without persistent disks (e.g. Cloud Run without sidecar volumes) and makes the SQLite-preserving step incompatible with any horizontal scaling until RM-3.
- Set a monthly cost ceiling for the always-on container + volume + egress before committing; record it in the ADR.
- Build and scan the existing `research-backend/Dockerfile`.
- Deploy the current backend as an always-on managed container with a stable HTTPS origin.
- Initially preserve SQLite semantics on a persistent encrypted volume to reduce migration blast radius. **Decision point (feed from RM-0 data inventory):** if job/report row counts are small, evaluate skipping the SQLite-in-cloud intermediate entirely and cutting over to PostgreSQL in one step — two sequential data migrations (Mac SQLite → cloud SQLite → PostgreSQL) double the reconciliation burden for a possibly trivial dataset.
- Migrate provider secrets (LLM, search) into the platform secret manager **with rotation**: treat the move as a rotation event, not a copy — the old values have lived on a personal machine.
- Store production secrets in the target platform secret manager.
- Deploy a shadow instance and run contract, provider, job, report, restart, and failure-path probes.
- Switch Vercel `RESEARCH_BACKEND_URL` to the stable origin through a reviewed production deployment.
- Preserve the Mac backend as an immediate rollback target during the bounded observation window.

**Gate:** With the Mac mini powered off, authenticated diligence, research, search, pitch, DCF, and report retrieval all pass.

### Phase RM-3: Replace SQLite and the In-Memory Queue

**Purpose:** Make job state durable and horizontally operable.

- Design additive PostgreSQL tables for jobs, sections, reports, attempts, leases, and events.
- Rehearse SQLite-to-PostgreSQL migration with checksums and row-count reconciliation.
- Replace the process-local queue with a proven PostgreSQL-backed durable queue or an equivalently reviewed managed queue. Name and score concrete candidates in an ADR (e.g. pg-boss, Graphile Worker, or the platform's managed queue) — "proven" must mean an explicit selection with rejection reasons, not an implementer's default.
- Add idempotency keys for job creation and side effects, and **define the idempotency contract precisely**: same key + same payload → return the existing job; same key + different payload → typed conflict error; specify the key's retention window.
- Add worker leases, heartbeat, bounded retries, backoff, dead-letter state, and safe recovery.
- Add cancellation and explicit retry operations.
- Ensure API and worker deployments can restart independently without losing queued/running work.
- Keep reports in PostgreSQL initially unless size and retention evidence justify object storage.

**Gate:** Restart API and workers during active work; queued jobs remain queued, leased jobs recover according to policy, completed reports remain available, and no job runs twice beyond the idempotency contract.

### Phase RM-4: Production Observability and Operations

**Purpose:** Operate the backend as a product service rather than a personal machine process.

- Emit structured logs with correlation ID, job ID, task type, attempt, stage, provider, outcome, and latency.
- Add counters for enqueue, start, complete, fail, retry, cancel, stale lease, provider failure, and report persistence.
- Define availability and durability objectives appropriate to the current user volume.
- Add alerting for unreachable API, queue backlog, stale jobs, repeated provider failure, storage errors, and failed backups.
- Add deployment, rollback, backup, restore, and incident runbooks.
- Run a restore drill and a worker-failure game day.

**Gate:** An operator can identify a failed user request and its complete job lifecycle without reading Mac-local logs or exposing sensitive payloads.

### Phase RM-5: Reposition Mac mini as Osborn Edge Runtime

**Purpose:** Keep local execution as an optional capability rather than a hidden production requirement.

- Define an explicit Edge Runtime registration and capability contract.
- Allow jobs requiring private corpus or local models to target an authorized Edge node.
- Keep cloud execution as the default for public SaaS journeys.
- Add per-node health, version, capability, consent, and data-boundary metadata.
- Fail closed or route to an allowed cloud fallback when an Edge node is unavailable.
- Remove Quick Tunnel and Mac launchd dependencies from the default production runbook.

**Gate:** OsbornModel remains fully functional without any Edge node; adding a Mac mini provides an optional private/local capability rather than basic availability.

---

## 9. Cross-Phase Acceptance Gates

The migration is complete only when:

- Mac mini can remain powered off for at least 72 hours without breaking public production journeys. The window is only meaningful with traffic: run scheduled synthetic probes (authenticated job submit → completion → report fetch, plus search and DCF) at a fixed cadence for the full 72 hours; an idle backend passing a health check proves nothing.
- Production contains no `trycloudflare.com` backend URL.
- Backend runtime and native dependencies are reproducibly built and pinned.
- `research-backend` tests and container build are mandatory CI checks.
- Direct backend routes reject unauthorized callers except documented health endpoints.
- Job creation is idempotent.
- Queued and running work has a documented restart/recovery contract.
- API, worker, database, and queue failures produce typed, traceable errors.
- Backup and independent restore drills pass.
- Vercel-to-backend rollback is rehearsed.
- No deterministic financial formula or golden output changes as an infrastructure side effect.
- Mac mini is documented and implemented only as optional Edge Runtime.

---

## 10. Required Reviews and Boundaries

Required maker/checker gates:

- Architecture review before selecting the managed container and durable queue.
- Security review for backend authentication, secrets, route exposure, and Edge-node trust.
- Data migration review before any PostgreSQL production write.
- Independent contract review before Vercel cutover.
- Production approval before switching `RESEARCH_BACKEND_URL`.
- Post-cutover review after the 72-hour Mac-off observation window.

Out of scope:

- Rewriting financial formulas.
- Rebranding or repository rename.
- Folding OsbornModel into OSBORN PA.
- Building an osstack dashboard.
- Public marketplace work.
- Treating a named tunnel alone as completion of the migration.

---

## 11. Immediate Next Action

### Workstream 0 (pull-forward, ships first): Backend Route Lockdown

Before either workstream below starts, ship the verified-safe standalone fix: add `app.use("/search", guard)` and `app.use("/fresh-data", guard)` to `research-backend/src/routes.ts`, plus a contract test asserting every non-`/health` route returns 401 without the Bearer. Zero downtime (proxy already sends the token; `/fresh-data` has no callers). This closes the only currently-exploitable P0 in the register within hours instead of weeks.

Start two isolated, parallel workstreams. Do not mix their repositories, approvals, or production gates.

### Workstream A: Hub Catalog Compliance

Open a dedicated Hub plus Catalog issue and implementation plan for Section 4.2. The first delivery should produce:

1. A machine-readable inventory of the 24 valid and 195 invalid bundles.
2. A lifecycle-tier ADR defining collected, candidate, managed, and released assets.
3. A non-fabricated quarantine or migration plan for every invalid bundle.
4. A catalog CI ratchet that blocks new invalid managed assets.
5. A production projection test proving invalid assets cannot be advertised as release-ready.
6. A clean-checkout command matrix that can eventually restore `npm run check`.

### Workstream B: OsbornModel RM-0 and RM-1

Open a dedicated OsbornModel issue and implementation branch for **RM-0 + RM-1 only**. The first delivery should produce:

1. Route and data-flow inventory.
2. Contract fixtures and current failure baseline.
3. Backend-wide authentication fix.
4. Node 22/runtime pin.
5. Backend CI and container build gate.
6. Named-tunnel transitional design.
7. Monitoring and rollback design.
8. An engineering review that selects the managed container target for RM-2.

Do not combine Hub catalog edits with OsbornModel work. Do not combine RM-2 cloud cutover, RM-3 data migration, or production privileged writes into the first OsbornModel PR.

---

## 12. Challenge Log — Open Questions for Independent Review (2026-07-25)

These are unresolved challenges raised during the 2026-07-25 re-verification. The independent (Codex) reviewer should give an explicit verdict on each rather than re-litigating the verified facts above.

1. **PR #72 vs the Knowledge Layer stack (#47–#56).** The security runtime upgrade (Next 16/React 19) and the 10-PR stacked knowledge chain will conflict heavily. Proposed order: merge #72 first (security wins), then rebase-or-supersede the stack. Challenge: is rebasing a 10-PR stack over a framework major upgrade cheaper than closing the stack and re-extracting the surviving work as fresh PRs against the new runtime?
2. **Two data migrations vs one (RM-2/RM-3).** The plan preserves SQLite on a cloud volume before moving to PostgreSQL. If the RM-0 inventory shows a small dataset, the intermediate step is pure overhead and doubles the reconciliation surface. Which trigger (row count? report blob size?) decides the one-step path?
3. **Single-writer constraint duration.** Between RM-2 and RM-3 the product runs as exactly one container instance with a local SQLite file. Is that availability profile acceptable for the interim (it is strictly better than the Mac mini, but restart = brief outage), and is that explicitly accepted in the architecture review?
4. **Edge Runtime (RM-5) trust model is undefined.** Node registration, mutual authentication (token vs mTLS), and data-boundary consent are named as metadata but no mechanism is proposed. Acceptable to defer, but RM-5 must not start without its own security design review — flag if the reviewer sees a cheaper contract worth fixing earlier (e.g. reusing the existing Bearer contract per-node).
5. **Catalog ratchet enumerator.** Section 4.2 now requires pinning the validator SHA + a committed baseline. Challenge: should the baseline live in the Catalog repo (self-describing, but editable by the same PRs it gates) or in the Hub repo (cross-repo coupling, but tamper-evident)?
6. **`Technical debt: NONE outstanding` ledger sentence.** Section 1 correctly scopes it, but the sentence remains in the ledger and will keep misleading future audits. Should a scope-correcting ledger row be appended now (append-only correction), or is editing history-adjacent records worse than the drift?
7. **72-hour gate cost.** Synthetic probes at meaningful cadence for 72 hours consume real LLM/search spend. Set the probe cadence and a spend cap before the window starts, or the gate will be quietly shortened when the bill shows up.
8. **Monitoring platform choice is unnamed.** RM-1 and RM-4 require external monitoring/alerting but never name a target (UptimeRobot-class ping vs platform-native metrics vs a self-hosted probe from the Mac mini — the last being circular). The reviewer should force a concrete selection criterion: the monitor must live outside both the Mac mini and the backend platform's failure domain.
