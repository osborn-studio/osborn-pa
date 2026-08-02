# Three-Product Closeout Audit - 2026-08-02

## Purpose and counting rule

This audit covers the current approved scope of **OSBORN PA**, **OsbornModel**,
and **OsbornHub** across local checkouts, GitHub repositories, CI, production
probes, plans, ledgers, open pull requests/issues, and current source code.

> **OSBORN PA execution update:** the repository/PR facts below are the baseline
> that triggered the closeout wave. PA-1 and PA-3 through PA-5 are now merged;
> Knowledge M1-M5 was restacked into PR #78 and merged at `48c689d`; the nine
> stale PRs are closed; and PA-6 through PA-10 have reviewed local source and QA
> evidence on `codex/life-os-closeout-20260802`. Two controlled production gates
> remain before OSBORN PA can be called closed: apply migrations 0020-0025 and
> deploy/verify the reviewed merge SHA. See
> `docs/audits/2026-08-02-osborn-pa-closeout-execution.md` for current truth.

A **closeout work package** is one independently reviewable delivery or owner
gate that can be completed and verified without mixing unrelated changes. This
is intentionally stricter than counting stale Markdown checkboxes and more
useful than counting individual commits. New product lines that have not been
approved, such as a public marketplace or billing system, are not treated as
existing debt.

## Executive result

| Product | Remaining closeout work packages | Current headline |
|---|---:|---|
| OSBORN PA | **10** | Production is healthy, but the nine-PR Knowledge Layer stack is not on `main`, three security/reliability debts remain, and several Life OS completion boundaries are partial. |
| OsbornModel | **9** | Cloud production is healthy and the durable queue is live; dependency security, reproducible run history, operations closure, provider-key rotation, and RM-3B remain open. |
| OsbornHub | **5** | The private Hub foundation and catalog governance pass; local legacy collector reconciliation, cloud authority, real client pilot, and commercial closure remain. |
| **Total** | **24** | These are work packages, not estimates of equal effort. |

## Repository and production truth

### OSBORN PA

- Product repository: [`gilosbornhello/osborn-pa`](https://github.com/gilosbornhello/osborn-pa).
- Audited remote `main`: `44834b7`; latest `Monorepo Health` run is green.
- Local checkout `/Users/gilbertchen/Documents/CODE/osborn-pa` is **not safe to
  fast-forward**: it is 3 commits ahead and 131 commits behind, with two
  untracked paths. The local-only commits and untracked files were preserved.
- GitHub has **9 open pull requests**: [#47](https://github.com/gilosbornhello/osborn-pa/pull/47), #48, #49, #50, #52, #53, #54, #55,
  and #56. PR #47 is `DIRTY` against current `main`; the remaining PRs are a
  clean stacked chain whose root is #47.
- Production probes on 2026-08-02: `osbornpa.com` and `humaner.me` reach the
  login surface; `/api/knowledge-list` returns 401 without credentials as
  designed.
- Current lockfile audit: 0 known vulnerabilities.

### OsbornModel

- Product repository and local checkout: [`gilosbornhello/re-fund-ai`](https://github.com/gilosbornhello/re-fund-ai) at
  `/Users/gilbertchen/Documents/CODE/re-fund-ai`.
- Local `main` and `origin/main` are synchronized at `251ad48`.
- GitHub has 0 open pull requests and 1 open issue ([#2](https://github.com/gilosbornhello/re-fund-ai/issues/2), the July read-only
  product audit). Much of that issue is now stale, but several product gaps in
  it remain real.
- Production probes on 2026-08-02: `osbornmodel.com` redirects to login;
  `research-api.osbornmodel.com/health` returns 200 `{"ok":true}` and `/ready`
  returns 200 `{"ready":true,"bridgeExpired":false}`.
- Scheduled cloud synthetic proof is active rather than skipping: the latest
  run checks health, readiness, auth, search, typed provider failure, fresh
  data, pitch, DCF, DCF golden, and 50-job history with 0 failures.
- Dependency audit is **not clean**:
  - `portal-v2`: 8 findings (1 critical, 6 high, 1 low), including direct
    `next` and `vitest` upgrades with fixes available.
  - `research-backend`: 4 findings (1 high, 2 moderate, 1 low).

### OsbornHub

- Code repository: [`gilosbornhello/osborn-studio-skill-hub`](https://github.com/gilosbornhello/osborn-studio-skill-hub), audited remote
  `main` at `e213afd`.
- Data SSOT repository: [`gilosbornhello/osborn-skill-catalog`](https://github.com/gilosbornhello/osborn-skill-catalog), local clean clone
  synchronized at `49eece2`.
- The existing local Hub checkout is intentionally on
  `macbook-legacy-tooling` at `e553f74`, 159 remote-main commits behind, and
  contains uncommitted `chenbin-money-system` work. It was not reset or edited.
- GitHub has 0 open pull requests and 0 open issues in both Hub repositories.
- Fresh clean-checkout verification:
  - `npm test`: 396/396 passed.
  - catalog compliance: 26/26 managed/released assets valid, 195 collected
    assets quarantined, 0 invalid.
  - full `npm run check`: passed; store built 370 entries and 3 packs.
- Latest Hub and Catalog workflows are green. `osbornhub.com` returns 401
  without credentials as designed for the current private/password-gated
  phase.

## OSBORN PA - 10 remaining work packages

1. **Reconcile the local PA checkout.** Preserve the three local-only commits
   and untracked documentation on named branches, compare their behavior with
   newer remote commits, then restore a clean local `main` matching
   `origin/main`. Do not blindly merge the current divergent histories.
2. **Restack, merge, migrate, deploy, and verify Knowledge Layer M1-M5 plus the
   enterprise workspace UI.** This is the nine-PR stack #47-#56. PR #47 must be
   rebased onto current `main`; its migration numbers collide with the already
   merged 0017-0019 migrations and must be renumbered/rehearsed. The whole stack
   then needs current full-suite, production migration, authenticated UI, and
   rollback evidence.
3. **Enforce owner authorization in `privilegedAuth`.** The current gate accepts
   any valid Supabase session and does not compare the session user with the
   configured owner/admin policy. This is safe only while the installation is
   effectively single-user and must close before broader account use.
4. **Repair `sync-agents-up.mjs`.** It still uses the anon key against tables
   locked to service-role access by migration 0019, reports row errors but can
   finish with exit 0, and therefore can silently sync nothing.
5. **Make voice-diary persistence observable and fail honestly.** A Supabase
   failure currently falls through to HTTP 200 with `storage: activity-log`
   even though no durable diary write is proven.
6. **Finish the Beijing-time horizon rollover contract.** Current code covers
   only a subset of tomorrow/week/month movement and has duplicated client/test
   logic. The approved work still needs one shared resolver, year/lifetime
   policy, pin/defer protection, on-read or scheduled execution, and boundary
   tests.
7. **Finish the shared Life OS command path.** Telegram and Feishu need one
   canonical payload and complete create/update/query/complete/review coverage,
   with channel formatting kept outside business logic.
8. **Finish Calendar Skill, Goal Skill, and bidirectional completion.** Direct
   routes and goal-to-time-slot linking exist, but the calendar is not yet the
   full day/3-day/week/month module with task panel and duration resize, and the
   UI explicitly does not synchronize event completion back to linked goals.
   Goal achievement/archive/restore/review behavior should close in the same
   user journey.
9. **Extract the Morning Focus priority resolver.** It must rank one to three
   active goals across today/tomorrow/this week, hide when empty, refresh after
   decisions, and be reusable by web, mobile, bots, and review agents.
10. **Run authenticated owner QA and rebaseline the active documentation.** The
    remaining Today/Life Horizon visual risk and the new Knowledge workspace UI
    require authenticated desktop/mobile verification. After that, update the
    task breakdown so implemented materialization, Markdown, Brain/MCP,
    `/calendar`, `/goal`, Review Center, and link work is no longer shown as
    open.

## OsbornModel - 9 remaining work packages

1. **Close the current dependency-security and CI hygiene wave.** Upgrade the
   vulnerable Next/Vitest/transitive graph, restore a functioning ESLint flat
   configuration and CI lint gate, and make the CI/runtime Node pin exact rather
   than minor-floating. Re-run build, tests, image contract, audit, and
   production smoke.
2. **Complete reproducible run history for all five registry models.** Version
   manifests and response `modelVersion` exist, but the generic model compute
   route does not persist immutable input/config/output snapshots to run
   history and cannot replay an old run without mutable dependencies. Finish
   schema/RLS, persistence, history/detail/replay UI, drift states, and rollback
   evidence.
3. **Replace the `income-hold` characterization with owner-approved golden
   truth.** The current 5/5 coverage gate is honest but explicitly says this
   model is not Excel-verified and remains at 0.9.0.
4. **Expose durable-queue controls through the HTTP/product contract.** The
   queue supports idempotency keys and cancellation internally, but portal
   submission does not bind `Idempotency-Key`, there is no complete cancel API,
   and portal status labels do not cover all queue terminal states.
5. **Persist fresh-data provenance and show degradation.** Store source/as-of
   evidence with each relevant run and surface missing/stale/provider-failure
   states instead of allowing an empty result to look normal.
6. **Formally close the Mac-independence operations gate.** Convert the already
   accumulated multi-day GitHub synthetic evidence into an accepted C1 record,
   add actionable alert delivery and an owner-visible service-status surface,
   and update stale comments that still call a paid monitor primary. A new
   theatrical 72-hour power-off test is unnecessary if the equivalent isolation
   evidence and independent checks are formally accepted.
7. **Rotate and revoke the reused provider credentials (C2).** New cloud-only
   credentials must replace the values copied during cutover; old Mac-era
   provider credentials must be revoked, with presence-only verification and no
   secret values in logs or Git.
8. **Complete RM-3B on an independent Research Postgres project.** The approved
   direction is a separate OsbornModel research database. Pass the 11 real
   Supavisor/FTS/backup/security gates, migrate with dual-read/shadow evidence,
   and retire SQLite as production authority. RM-3A already removed the urgent
   restart-loss defect, so this migration should remain gated rather than
   rushed.
9. **Close product identity and the stale GitHub audit.** Remove remaining
   user-facing `RE-Fund-AI` branding, align repository/operator docs with
   OsbornModel and Tencent cloud production, post the fresh disposition to
   Issue #2, and close it only when the still-open items above have linked
   evidence.

## OsbornHub - 5 remaining work packages

1. **Reconcile and retire the MacBook legacy collector.** Preserve or move the
   uncommitted `chenbin-money-system` work into the catalog SSOT, prove all local
   direct-deploy paths are disabled/revoked, align the local checkout with
   current Hub main, and remove the stale README/MACBOOK_HANDOFF warning only
   after the proof exists.
2. **Move package authority off the Mac mini, or explicitly approve it as a
   bounded private-pilot exception.** Today the filesystem store on
   `/Volumes/AIMATE_WORK` is authoritative and R2 is encrypted backup only. A
   commercially final Hub needs a cloud/object-store authority adapter,
   immutable conditional writes, restore verification, and a cutover/rollback
   record. The current filesystem design remains valid for the private pilot.
3. **Run one real client-owned pilot.** Provide an exact private source commit,
   path, client owner, restrictions, and redaction rules; register the candidate
   without copying private source; exercise the client gate and audit trail; and
   decide whether it is released or rejected. Do not substitute a fixture.
4. **Complete public-sale legal and commercial review.** The existing
   `LicenseRef-Osborn-Commercial-Pilot-1.0` covers the internal commercial
   pilot, not unrestricted public sale. Terms, liability, redistribution,
   privacy, and customer support policy require owner/legal approval.
5. **Run and record the final Hub closeout gate.** After 1-4, rerun code and
   catalog CI, immutable-store reconcile, real R2 restore, consumer fetch,
   lifecycle/public-projection checks, production deployment proof, and update
   all stale ledgers/TODOs with one final status record.

## Explicit exclusions from the counts

- The 195 `collected` Hub assets are governed inventory, not 195 defects. Their
  gradual promotion is an operating backlog unless the owner approves a finite
  migration campaign.
- Hub marketplace UI, billing, public discovery, and Model Studio expansion are
  new product programs, not unfinished work from the private-foundation plan.
- New PA modules and new OsbornModel financial models are roadmap scope, not
  closeout debt.
- A repository rename is included only as identity cleanup after runtime and
  evidence gates; it must not interrupt production work.

## Recommended execution order

1. **Security first:** OsbornModel dependency wave; PA privileged auth, agent
   sync, and voice-diary reliability.
2. **Repository truth:** reconcile PA and Hub local work without data loss;
   update GitHub issue/TODO state.
3. **Merge existing value:** restack and land the PA Knowledge Layer PR chain.
4. **Close operations:** Model C1/C2 and Hub legacy collector proof.
5. **Finish product loops:** PA Life OS boundaries; Model run history/fresh-data
   provenance/queue HTTP controls.
6. **Run gated migrations and external approvals:** Model RM-3B, Hub client
   pilot/cloud authority/legal review.
7. **Final evidence pass:** production smoke, authenticated QA, restore drills,
   closeout ledgers, and GitHub issue/PR closure.

## Sync actions performed by this audit

- Fetched/pruned all four remotes.
- Fast-forwarded the clean OsbornModel local `main` to `origin/main`.
- Cloned the missing catalog SSOT locally and verified it matches
  `origin/main`.
- Used detached clean worktrees for current PA and Hub remote-main verification.
- Did **not** reset, overwrite, stash, or merge the divergent PA checkout or the
  dirty Hub legacy checkout.
