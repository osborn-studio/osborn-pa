# Private Hub and OsbornModel Program Audit

**Date:** 2026-07-25

**Status:** Audited; implementation evidence is substantial, but the Private Hub foundation is not currently reproducible as fully complete.

**Original plan:** `2026-07-14-osstack-private-hub-foundation.md`

**Challenge input:** [Fable rev 2](<./2026-07-25-private-hub-status-and-osbornmodel-runtime-migration 2.md>)

## 1. Purpose

This document is the stable status snapshot and entry point for the work discovered during the 2026-07-25 re-audit. It deliberately does not contain full implementation plans or unresolved architecture debates.

Use the companion documents for execution:

- [Hub Catalog Compliance Plan](./2026-07-25-hub-catalog-compliance-plan.md)
- [OsbornModel Production Runtime Migration Plan](./2026-07-25-osbornmodel-production-runtime-migration-plan.md)
- [Accepted Architecture Decisions](./2026-07-25-open-architecture-decisions.md)

## 2. Executive Verdict

The original nine implementation deliverables landed, but the current Hub plus Catalog state does not pass the original full verification command.

| Measure | Current verdict |
|---|---:|
| Original implementation deliverables landed | **9 / 9** |
| Strict current Task closure | **7 / 9** |
| Tasks reopened for verification closure | **Task 4 and Task 9** |
| Historical step evidence | **51 / 51 claimed** |
| Currently reproducible step intents | **48 / 51** |
| Current Completion Gate | **10 / 11** |
| Foundation closure wave remaining | **Hub Catalog Compliance** |

The missing three step results share one cause:

- Task 4 Step 5 requires `npm test && npm run check`.
- Task 9 Step 1 requires focused Hub verification including `npm run check`.
- Task 9 Step 6 requires full Hub verification including `npm run check`.

## 3. Verified Repository Baseline

| Repository | Audited `main` | Result |
|---|---|---|
| `gilosbornhello/osborn-studio-skill-hub` | `75d54b56` | Contract, foundation, Phase 2A.5, and unit tests pass; catalog check fails |
| `gilosbornhello/osborn-skill-catalog` | `6f1d204` | Authoritative catalog contains 219 validator-enumerated file-backed skills |
| `gilosbornhello/osstack` | `19d0d17` | Lint, build, typecheck, and full test suite pass in CI order |
| `gilosbornhello/osborn-pa` | `d59d1a3` | Ledger records Phase 2 and Phase 2.1 closure, but its global debt wording is stale |
| `gilosbornhello/re-fund-ai` | `01a13ef` | OsbornModel research runtime still depends on the Mac mini production path |

Fresh verification:

| Check | Result |
|---|---|
| Hub package contract | **23 / 23 pass** |
| Hub foundation | **48 / 48 pass** |
| Hub Phase 2A.5 | **128 / 128 pass** |
| Hub unit suite | **242 / 242 pass** |
| Hub `npm run check` | **FAIL, 24 / 219 valid** |
| Catalog recursive `SKILL.md` count | **252**, not an authoritative compliance denominator |
| osstack lint | **Pass, 458 files** |
| osstack build/typecheck/tests | **Pass after required build-first ordering** |

The validator's 219-item enumeration is the compliance authority. Recursive `SKILL.md` counts include nested supporting skills and must not be used as the release-readiness denominator.

## 4. Hub Catalog Finding

Catalog commit `2760f2c` imported 195 bundles:

- 33 Claude Code bundles;
- 93 Hermes Agent bundles;
- 29 Codex bundles;
- 40 gbrain bundles.

These 195 bundles account for the current invalid set. Common failures include missing licenses, changelogs, evals, provenance, scorecards, security reviews, trigger boundaries, and contract fields.

The deployment gap is structural:

1. Hub code CI intentionally excludes catalog-data validation.
2. Catalog deployment CI runs Hub unit tests and anti-shrink checks.
3. Catalog deployment CI does not run `validate_skill.mjs` or `npm run check`.
4. `build_store.mjs` still consumes local overlays that fail release-readiness validation.

The result is a governed-release promise without a blocking governed-content deployment gate.

## 5. Fable Rev 2 Corrections

The rev 2 document contains useful improvements, but it is not accepted as an authoritative audit artifact without these corrections:

| Rev 2 claim | Accepted correction |
|---|---|
| Every externally checkable claim was re-verified | Rejected; the document admits the key Hub check was not rerun |
| Recursive Catalog count is 318 | Rejected; current remote `main` produces 252 recursively and 219 through the validator |
| `disable_signup=true` makes `privilegedAuth()` not currently exploitable | Rejected; signup configuration does not prove the absence of existing, invited, admin-created, OAuth, or compromised sessions |
| Route lockdown is zero-caller-impact | Reduced to "safe for known portal callers"; production traffic and external scripts remain unknown until checked |
| Keep an auth-disable environment flag for rollback | Rejected; authorization must remain fail-closed and rollback must use deployment versions |
| Knowledge work is a 10-PR linear stack | Rejected; there are 9 Knowledge Layer PRs, PR #51 is separate, and PR #54/#55 branch from the same base |
| Small row count should decide direct PostgreSQL migration | Rejected; adapter complexity, FTS5 parity, cutover, and rollback are the primary decision variables |

## 6. Security State

### Immediate OsbornModel Fix

`research-backend` currently protects `/jobs*`, `/pitch`, and `/dcf*`, but not `/search` or `/fresh-data`.

The portal proxy already adds the backend Bearer token to known proxied requests. Ship the two missing guards as a standalone security fix with:

- unauthenticated 401 tests for both routes;
- authenticated success-path tests;
- a source and production-traffic caller inventory;
- deployment rollback rather than an auth bypass flag;
- a direct public-origin verification after deployment.

### PA Privileged Session Boundary

`privilegedAuth()` accepts any authenticated Supabase session and is used by multiple private knowledge and operations routes. `disable_signup=true` reduces self-registration exposure but does not establish owner or tenant authorization.

Required before multi-user expansion:

- inventory existing users and enabled identity providers;
- define owner, organization, role, and entitlement policy;
- enforce authorization after authentication;
- add cross-user denial tests;
- record a durable security review.

## 7. Knowledge Layer PR State

Current open topology:

- Knowledge Layer PRs: #47-#50 and #52-#56, nine PRs.
- PR #51 is a separate default-home change.
- PR #54 and PR #55 share the same base and are not a single linear continuation.
- PR #47 and PR #51 are currently dirty against `main`.
- Draft security runtime PR #72 is currently clean against `main`.

Decision:

1. Review and land the supported security runtime first.
2. Do not blindly rebase the entire historical Knowledge stack.
3. Produce a product acceptance matrix.
4. Re-extract surviving capabilities as small vertical PRs against the supported runtime.
5. Explicitly supersede and close obsolete PRs.

## 8. Open Cross-Product Work

### Priority 0

- Hub Catalog Compliance and deployment gate restoration.
- OsbornModel `/search` and `/fresh-data` authorization.
- OsbornModel Production Runtime Migration.
- PA supported security runtime.
- PA owner/tenant authorization boundary.

### Priority 1

- `sync-agents-up.mjs` service-role migration and non-zero failure exit.
- Voice diary honest durability state and telemetry.
- Cross-product error collection, correlation, retention, and review surface.
- Hub deployment bypass removal.
- osstack Hermes skill metadata correction.
- Knowledge Layer reconciliation.
- Workspace default-entry decision.
- Unified Review reminders and usage acceptance.
- OsbornAlpha real-data stock detail path for tickers such as `688472.SH`.

### Owner or External

- Real client-owned Hub pilot.
- Public-sale legal and commercial review.

### Unknown Until Separately Audited

- Final Workspace, Priority Matrix, and Knowledge navigation acceptance.
- Strategic Radar to Goal/Project conversion quality.
- Agent Portal/Ops Cockpit product decision.
- OsbornModel model-by-model product acceptance beyond runtime.
- iHiking, iDiving, OSCut, OSEdit, and other portfolio products.

## 9. Explicit Original-Plan Exclusions

The 2026-07-14 plan intentionally did not deliver:

- SaaS organization authentication;
- subscription billing;
- Model Studio;
- public marketplace discovery;
- a graphical osstack dashboard;
- generic external Candidate promotion into Hub-managed source;
- monthly Team packaging as a commercial product;
- a cloud authoritative artifact store.

These are productization work, not hidden completions.

## 10. Execution Order

1. Ship the OsbornModel route authorization fix.
2. Start Hub Catalog Compliance and OsbornModel RM-0/RM-1 as isolated parallel workstreams.
3. Complete PA security runtime and owner/tenant authorization before reviving multi-user Knowledge work.
4. Append a scope correction to the Phase 2 ledger; never rewrite historical entries.
5. Run production migrations and privileged writes only through their own reviewed gates.
