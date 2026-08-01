# Hub Catalog Compliance and CI Gate Restoration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Execute tasks in isolated worktrees. Do not deploy production or rewrite catalog history during this plan.

**Goal:** Restore a truthful, blocking governance gate between collected Skill content and release-ready Hub publication.

**Architecture:** The Catalog owns asset lifecycle state and content inventory. Hub owns the versioned validator, managed-asset contract, projection rules, and release gates. Collected content may be discoverable as metadata, but it cannot be advertised as managed, installable, or released until it passes the full Hub contract.

**Repositories:**

- Hub code: `gilosbornhello/osborn-studio-skill-hub`
- Catalog data: `gilosbornhello/osborn-skill-catalog`
- Coordination ledger: `gilosbornhello/osborn-pa`

## 1. Current Evidence

Clean-checkout evidence on 2026-07-25:

- Hub `main`: `75d54b56`
- Catalog `main`: `6f1d204`
- Hub unit tests: 242/242 pass
- Hub `npm run check`: exit 2
- Validator enumeration: 219 file-backed skills
- Fully valid: 24
- Invalid: 195
- Recursive `SKILL.md` count: 252, not a compliance denominator
- Store build: 368 records from 360 base plus 219 overlays with 211 overlapping IDs

The 195 invalid overlays came from Catalog commit `2760f2c`:

- Claude Code: 33
- Hermes Agent: 93
- Codex: 29
- gbrain: 40

## 2. Decisions

### Lifecycle States

Use these explicit states:

| State | Meaning | Public behavior |
|---|---|---|
| `metadata_only` | Catalog record without a managed source tree | Discoverable metadata only |
| `collected` | Source material captured but not governed for release | Not installable, not packageable, no release-ready claim |
| `candidate` | External source reference registered for evaluation | Visible only according to candidate rights; no implied release |
| `managed` | Hub-managed source passes the complete managed contract | Eligible for gate evaluation and packaging |
| `released` | Immutable package and locator transaction completed | Consumable according to rights and audience |
| `deprecated` | Historical release retained for audit but not default consumption | Hidden or flagged according to deprecation policy |

### Authority

- Catalog stores lifecycle assignments and the compliance baseline.
- Hub publishes the validator contract and tooling version.
- Catalog declares which supported Hub validator ref it consumes.
- A Catalog PR cannot silently weaken lifecycle state or increase the invalid-managed set.
- Unknown licenses, missing security review, or missing provenance cannot be synthesized by automation.

### Baseline Location

Store the baseline in the Catalog repository because it describes Catalog-owned inventory. Protect it with required review and a monotonic CI rule.

The Hub repository must not own dynamic Catalog counts.

## 3. Planned Files

### Hub

- Create: `contracts/catalog-lifecycle-v1.schema.json`
- Create: `tooling/catalog_compliance.mjs`
- Create: `tooling/catalog_compliance.test.mjs`
- Modify: `tooling/_lib.mjs`
- Modify: `tooling/validate_skill.mjs`
- Modify: `tooling/build_store.mjs`
- Modify: `tooling/catalog_projection.mjs`
- Modify: `package.json`
- Modify: `README.md`
- Modify: `.github/workflows/hub-ci.yml`

### Catalog

- Create: `catalog/lifecycle.json`
- Create: `governance/hub-tooling-ref.json`
- Create: `governance/collected-baseline.json`
- Create or modify: `.github/CODEOWNERS`
- Modify: `.github/workflows/deploy.yml`
- Modify: `README.md`

### Coordination

- Append: `docs/agent-handoffs/2026-07-14-mac-mini-two-agent/03_EXECUTION_LEDGER.md`

## 4. Task Plan

### Task 1: Freeze the Evidence Baseline

- [ ] Create clean Hub and Catalog worktrees from the audited `main` commits.
- [ ] Run Hub contract, foundation, Phase 2A.5, unit, and full check commands.
- [ ] Generate a machine-readable list of the 219 validator-enumerated IDs.
- [ ] Record the 24 valid IDs and 195 invalid IDs.
- [ ] Record the validator commit, Catalog commit, command, exit code, and output digest.
- [ ] Verify that no generated evidence contains source content, private paths, or credentials.
- [ ] Commit evidence only to the implementation branch, not `main`.

**Gate:** Another machine can reproduce the same 219, 24, and 195 ID sets from the recorded refs.

### Task 2: Add Lifecycle Contract Tests

- [ ] Write failing tests for all six lifecycle states.
- [ ] Test that `managed` and `released` require the complete current Skill contract.
- [ ] Test that `collected` content cannot be marked installable or release-ready.
- [ ] Test that `candidate` registration remains a source reference, not copied managed source.
- [ ] Test that lifecycle changes cannot weaken a released asset.
- [ ] Test that public projection removes private restrictions, captured paths, and unpublished source detail.
- [ ] Test that unknown lifecycle values fail closed.

Run:

```bash
npm run contract:test
node --test tooling/catalog_compliance.test.mjs
```

Expected: tests fail before implementation for missing lifecycle behavior.

### Task 3: Implement Lifecycle-Aware Validation

- [ ] Add the lifecycle schema and deterministic parser.
- [ ] Load lifecycle assignments from Catalog without adding defaults that imply release readiness.
- [ ] Keep the 219-item validator enumeration stable and explicit.
- [ ] Apply full validation only to `managed` and `released`.
- [ ] Apply a separate collected-content safety contract to `collected`.
- [ ] Reject any managed asset missing license, evals, provenance, scorecard, security review, or required contract fields.
- [ ] Emit machine-readable results with ID, lifecycle, status, and reason codes.
- [ ] Add `catalog:compliance` and `catalog:compliance:check` scripts.

**Gate:** The validator can distinguish collected inventory from governed managed assets without declaring missing evidence complete.

### Task 4: Quarantine the 195 Imports

- [ ] Classify the 195 imported IDs as `collected`.
- [ ] Classify the 24 currently valid IDs according to actual release state.
- [ ] Do not edit imported Skill bodies merely to make checks green.
- [ ] Do not invent license ownership, eval results, provenance, or security approval.
- [ ] Generate `collected-baseline.json` as an explicit sorted ID list, not a count.
- [ ] Require every new collected item to carry source and rights metadata.
- [ ] Verify no released locator or immutable package identity changes.

**Gate:** The managed-invalid set is zero while all 195 collected assets remain auditable and non-release-ready.

### Task 5: Make Projection Fail Closed

- [ ] Write a failing test proving an invalid collected overlay cannot be advertised as managed or released.
- [ ] Add lifecycle and readiness fields to internal projection records.
- [ ] Exclude collected source payloads from installable and Model-consumable projections.
- [ ] Preserve optional metadata discovery only where rights allow it.
- [ ] Make package and release commands reject `metadata_only`, `collected`, and unpromoted `candidate` states.
- [ ] Verify public projection contains no private paths, client restrictions, or unpublished evidence.

**Gate:** Store generation cannot turn collected content into a release-ready product surface.

### Task 6: Restore the Cross-Repository CI Gate

- [ ] Add a supported Hub tooling ref to `governance/hub-tooling-ref.json`.
- [ ] Make Catalog CI checkout that exact reviewed Hub ref.
- [ ] Run Hub unit tests before Catalog validation.
- [ ] Run `catalog:compliance:check` before anti-shrink, build, or deploy.
- [ ] Fail if a PR adds a new invalid-managed ID.
- [ ] Fail if a PR adds to the collected baseline without the required governance approval.
- [ ] Fail if a PR weakens `managed` or `released` lifecycle state.
- [ ] Build production output only from the validated projection generated in the same job.
- [ ] Record the Hub tooling ref and Catalog commit in the deployment artifact.

**Gate:** A Catalog deployment cannot proceed with a newly invalid managed asset or an unreviewed baseline increase.

### Task 7: Full Verification and Closure

Hub:

```bash
npm run contract:test
npm run contract:check
npm run hub:foundation:test
npm run hub:2a5:test
npm test
npm run check
```

Catalog-aware check, run from the Hub checkout:

```bash
CATALOG_DIR=/absolute/path/to/osborn-skill-catalog npm run catalog:compliance:check
```

- [ ] Run both command sets from clean checkouts.
- [ ] Confirm the managed-invalid set is zero.
- [ ] Confirm the 195 collected IDs are not installable or release-ready.
- [ ] Confirm the two real pilot releases remain unchanged and verifiable.
- [ ] Run secret, private-path, and public-projection scans.
- [ ] Run a non-production Store build and inspect the readiness labels.
- [ ] Obtain independent architecture and security review.
- [ ] Merge Hub before updating the Catalog tooling ref.
- [ ] Merge Catalog only after its required CI is green.
- [ ] Append a scope-correcting ledger entry with refs and evidence.
- [ ] Mark original Tasks 4 and 9 closed only after all checks pass.

## 5. Rollback

- Hub code rollback uses the prior reviewed Hub release.
- Catalog lifecycle changes are additive and should be reverted by a new commit, never history rewriting.
- Production deployment must retain the previous validated projection.
- Rollback must not re-enable publication of invalid collected assets.
- Immutable packages, locators, approvals, and R2 backups are not modified by this plan.

## 6. Completion Gate

This plan is complete only when:

- the compliance denominator is generated by the versioned validator;
- every managed and released Skill passes the full contract;
- the 195 imports are either collected or individually materialized through real gates;
- collected assets cannot be advertised as installable or released;
- Catalog CI blocks new governance regressions;
- production consumes the validated projection;
- clean-checkout Hub `npm run check` passes;
- the central ledger contains an append-only correction with final refs.
