---
ledger_version: 1
package_status: ready
active_phase: phase_1
active_plan: docs/superpowers/plans/2026-07-14-osborn-pa-knowledge-to-action.md
branch: codex/knowledge-to-action
minimum_commit: bb4ee22
project_manager: osstack
implementation_agent: unassigned
review_agent: unassigned
last_reconciled_at: not_run
---

# Execution Ledger

This is the shared state across Codex, Claude Code, osstack, sessions, and
machines. Update the current task row and append an event after meaningful state
changes. Do not silently rewrite completed evidence. Corrections append a new
event that names the corrected entry.

Allowed status values are `not_started`, `ready`, `running`, `review`,
`verify`, `deploy`, `rollback`, `blocked`, and `done`. Use `not_run` for an
acceptance check that has not executed and `not_applicable` only when the active
canonical plan excludes it.

## Reconciliation Snapshot

| Item | Recorded state | Acceptance meaning |
| --- | --- | --- |
| Remote feature branch | `origin/codex/knowledge-to-action` pushed through `4a164ff` before package implementation | Mac mini must fetch and confirm this commit or a descendant |
| Phase 1 implementation | Commits through `13932d3` | Includes authenticated RLS service-role hardening |
| Handoff design | `bb4ee22` | Approved control-plane and package design |
| Mac mini general runbook | passed on `feat/osborn-money-entry` | Useful host evidence; does not satisfy Phase 1 feature-branch gates |
| Web suite reported on Mac mini | 1,368 tests passed after `npm install` | Must rerun on current feature branch |
| Production public smoke | passed except unimplemented `/api/life/priorities` returned 404 | Must add authenticated feature-specific smoke checks |
| Migration `0011` state | not_run | Inspect before applying |
| Migration `0012` state | not_run | Inspect before applying |
| IMA double import | not_run | Must prove same canonical ID and one open Review item |
| Obsidian materializer loop | not_run | Must prove lifecycle frontmatter and rematerialization |
| Production deployed commit | not_run | Record exact SHA after deployment |

The first Mac mini agent must reconcile every row against actual repository and
external state. If reality differs, append a reconciliation event; do not erase
the prior observation.

## Agent Registry

| Role | Adapter ID | Version | Availability | Last checked |
| --- | --- | --- | --- | --- |
| Project manager | `osstack` | not_run | not_run | not_run |
| Codex implementation/review | unassigned | not_run | not_run | not_run |
| Claude Code implementation/review | unassigned | not_run | not_run | not_run |

## Phase 1: Knowledge-to-Action

Canonical plan: [OSBORN PA Knowledge-to-Action](../../superpowers/plans/2026-07-14-osborn-pa-knowledge-to-action.md)

| Task | Status | Owner | Reviewer | Commit or target | Evidence | Rollback | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1-00 Sync and reconcile feature branch | ready | unassigned | unassigned | `origin/codex/knowledge-to-action` | not_run | no state change | not_started |
| P1-01 Discover host, credentials, deployment, vault, and migration state | not_started | unassigned | unassigned | Mac mini and configured services | not_run | no state change | not_started |
| P1-02 Run focused tests, full tests, governance, and production build | not_started | unassigned | unassigned | reconciled feature commit | not_run | no state change | not_started |
| P1-03 Apply missing migrations with verified database rollback point | not_started | unassigned | unassigned | intended Supabase project | not_run | not_run | not_started |
| P1-04 Import one IMA fixture twice and verify canonical/review idempotency | not_started | unassigned | unassigned | intended PA Cloud environment | not_run | remove test fixture records only if the plan permits | not_started |
| P1-05 Verify actionization, Timeline, Journal, metrics, and authenticated Review UI | not_started | unassigned | unassigned | intended user scope | not_run | revert test decisions or use isolated fixture | not_started |
| P1-06 Run materializer and verify Obsidian provenance/rematerialization | not_started | unassigned | unassigned | intended test vault path | not_run | restore vault snapshot | not_started |
| P1-07 Deploy exact commit and run authenticated production smoke checks | not_started | unassigned | unassigned | Vercel production | not_run | previous healthy deployment | not_started |
| P1-08 Independent release review and phase close | not_started | unassigned | unassigned | deployed commit and proof | not_run | rollback if a mandatory gate fails | not_started |

## Phase 1 Mandatory Evidence

| Gate | State | Sanitized result |
| --- | --- | --- |
| Branch contains `bb4ee22` and `13932d3` or descendants | not_run | not_run |
| Required environment names configured | not_run | not_run |
| Service role remains server-only | not_run | not_run |
| Focused and full tests pass | not_run | not_run |
| Production build passes | not_run | not_run |
| Migration state and backup verified | not_run | not_run |
| First IMA import is saved or queued | not_run | not_run |
| Second IMA import is duplicate with same canonical ID | not_run | not_run |
| Exactly one canonical record and one open Review item before decision | not_run | not_run |
| Action link and captured/actionized events are traceable | not_run | not_run |
| Timeline and Journal show facts without repeating review | not_run | not_run |
| Metrics avoid article body content | not_run | not_run |
| Obsidian frontmatter carries canonical and lifecycle provenance | not_run | not_run |
| Local note removal does not delete PA Cloud canonical record | not_run | not_run |
| Deployed commit and rollback target recorded | not_run | not_run |
| Authenticated production smoke passes | not_run | not_run |

## Phase 2: osstack Private Hub Foundation

Canonical plan: [osstack Private Hub Foundation](../../superpowers/plans/2026-07-14-osstack-private-hub-foundation.md)

Phase 2 remains `not_started` until Phase 1 is `done` and osstack creates a
separate branch, worktree, target home, socket, database, and launchd label.

| Task | Status | Owner | Reviewer | Commit or target | Evidence | Rollback | Disposition |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P2-00 Pin and back up the stable osstack control plane | not_started | unassigned | unassigned | running osstack | not_run | not_run | not_started |
| P2-01 Create isolated target worktree and runtime state | not_started | unassigned | unassigned | separate osstack branch | not_run | delete isolated target only | not_started |
| P2-02 Execute Private Hub foundation plan in bounded tasks | not_started | unassigned | unassigned | isolated candidate | not_run | task-level commits | not_started |
| P2-03 Cross-agent daemon, persistence, routing, migration, and security review | not_started | unassigned | unassigned | candidate commits | not_run | reject candidate | not_started |
| P2-04 Run unit, integration, adapter, migration, and rollback suites | not_started | unassigned | unassigned | isolated candidate state | not_run | restore candidate fixture | not_started |
| P2-05 Run shadow tasks and restart/recovery checks | not_started | unassigned | unassigned | isolated queue and event state | not_run | discard isolated state | not_started |
| P2-06 Restore backup and verify checksums | not_started | unassigned | unassigned | copied control-plane state | not_run | retain stable control plane | not_started |
| P2-07 Start bounded canary and one real task | not_started | unassigned | unassigned | isolated canary daemon | not_run | stop canary | not_started |
| P2-08 Drain, switch, health-check, observe, or automatically restore | not_started | unassigned | unassigned | production osstack | not_run | restore old executable/config/database/launchd | not_started |
| P2-09 Independent release review and phase close | not_started | unassigned | unassigned | promoted or restored version | not_run | stable control plane remains authoritative | not_started |

## Phase 2 Control-Plane Record

| Item | Stable value | Candidate value | Backup or evidence |
| --- | --- | --- | --- |
| Version and commit | not_run | not_run | not_run |
| Executable path | not_run | not_run | not_run |
| OSSTACK_HOME | not_run | not_run | not_run |
| Socket path | not_run | not_run | not_run |
| State database | not_run | not_run | not_run |
| Configuration/profile | not_run | not_run | not_run |
| launchd label/file | not_run | not_run | not_run |
| Adapter inventory | not_run | not_run | not_run |
| Backup checksum | not_run | not_applicable | not_run |
| Restart recovery | not_run | not_run | not_run |
| Canary result | not_applicable | not_run | not_run |
| Rollback rehearsal | not_run | not_run | not_run |

## Append-Only Event Log

Append events in UTC ISO time. Do not include credentials, cookies, private
content, or unsanitized command output.

| Time | Phase/task | Actor | Event | Result | Commit/run/evidence | Correction of |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-07-14T00:00:00Z | package | Codex | Initialized handoff ledger from accepted design and session decisions | ready | design `bb4ee22`, plan `4a164ff` | not_applicable |

## Event Entry Template

```text
| <UTC ISO time> | <phase/task> | <osstack/adapter ID> | <action> | <sanitized result> | <commit, run ID, report path, or checksum> | <prior event time or not_applicable> |
```

Replace angle-bracket fields only when appending an actual event. The template
is documentation, not an active ledger row.
