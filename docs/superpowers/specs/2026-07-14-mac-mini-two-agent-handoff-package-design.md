# Mac mini Two-Agent Handoff Package Design

**Date:** 2026-07-14  
**Status:** Approved for specification  
**Repository:** `osborn-pa`  
**Execution host:** Mac mini

## Purpose

Replace manual cross-device prompt copying with a versioned Markdown handoff
package that Codex, Claude Code, and osstack can all read from the repository.
The package must preserve product context, identify canonical plans, coordinate
two agents, record execution evidence, and support autonomous delivery.

## Canonical Plans

The package references these files without copying their content:

1. `docs/superpowers/plans/2026-07-14-osborn-pa-knowledge-to-action.md`
2. `docs/superpowers/plans/2026-07-14-osstack-private-hub-foundation.md`

The original files remain authoritative. The handoff package may summarize
them, but must never become a competing plan copy.

## Package Structure

Create `docs/agent-handoffs/2026-07-14-mac-mini-two-agent/` with four files:

### `00_START_HERE.md`

The only required operator entrypoint. It contains:

- repository, branch, commit, and clean-worktree checks;
- ordered reading instructions;
- osstack and agent-adapter discovery;
- Phase 1 then Phase 2 execution order;
- commands for starting Codex and Claude Code without copying prompts;
- global authority, secret-handling, stop, rollback, and reporting rules.

### `01_SESSION_MEMORY.md`

A durable summary of decisions from the planning session:

- OSBORN PA's execution and Knowledge-to-Action product loops;
- PA Cloud as canonical authority and Obsidian as local materialization;
- Review Center, Timeline, Journal, metrics, IMA, and llm-wiki boundaries;
- relationship between osstack, Osborn Hub, Osborn Model, and vertical apps;
- current implementation branch, commits, verification, and known residual
  deployment work;
- facts that agents must not rediscover or reinterpret.

It records decisions and current state, not a transcript.

### `02_OSSTACK_TWO_AGENT_PROTOCOL.md`

The coordination contract:

- osstack is the sole project manager and task-state authority;
- Codex owns code implementation, tests, architecture, and security review;
- Claude Code owns Mac mini operations, cron, Obsidian, Supabase, Vercel, and
  production observation;
- one agent owns a file at a time;
- work moves through task, implementation, review, verification, deployment,
  and evidence states;
- each handoff is represented by a commit and ledger update;
- agents may commit, push, migrate, deploy, and roll back without human
  confirmation when the applicable gates pass;
- secrets must never enter Markdown, task payloads, logs, commits, or reports.

### `03_EXECUTION_LEDGER.md`

A mutable, append-oriented execution record containing:

- active phase and task;
- owner agent and reviewer agent;
- branch, worktree, base commit, and resulting commits;
- test, build, migration, deployment, and smoke-test evidence;
- blockers, retries, escalations, rollback events, and final disposition;
- sanitized Mac mini output and links to osstack proof artifacts.

Agents update only their current task block. Completed records are not silently
rewritten; corrections are appended with an explanation.

## Execution Model

```text
Operator opens 00_START_HERE.md
  -> Codex and Claude read shared context
  -> stable osstack creates and assigns tasks
  -> one agent implements or operates
  -> the other agent reviews
  -> osstack runs deterministic gates
  -> osstack deploys or rolls back
  -> agents append evidence to the ledger
  -> osstack advances to the next phase
```

No agent treats conversational memory as authoritative when it conflicts with
the repository package or a newer ledger entry.

## Phase 1 Authority: OSBORN PA Knowledge-to-Action

Phase 1 may run autonomously through production:

- code changes, commits, pushes, and branch creation;
- tests, builds, migrations, IMA double-import verification;
- Review Queue, actionization, Timeline, Journal, and materializer checks;
- Vercel deployment and production smoke tests;
- rollback when an acceptance gate fails.

Before state-changing production operations, osstack must create a rollback
point, verify target identity, confirm required environment variables by name
without printing values, and record the pre-operation state.

## Phase 2 Authority: osstack Private Hub Foundation

Phase 2 uses control-plane and target-plane isolation because osstack must not
uncritically modify the orchestrator currently managing the work.

### Stable Control Plane

The running osstack version may schedule tasks and verify outcomes, but it must
not modify its own global installation, daemon files, active socket, production
state database, or launchd definition.

Its version, commit, configuration paths, adapter inventory, and state database
location are recorded before Phase 2 begins.

### Isolated Target Plane

osstack source changes occur in a dedicated worktree and branch. The candidate
uses temporary ports, sockets, configuration, logs, and a copied or synthetic
database. It may not consume or mutate the control plane's live queue.

Codex implements or reviews source changes. Claude Code implements or reviews
host integration. The same agent may not both author and approve a task that
changes the daemon, persistence, routing, migration, or release behavior.

### Candidate Promotion

Promotion is autonomous only after all gates pass:

- unit, integration, adapter, migration, recovery, and rollback tests;
- shadow tasks complete without duplicate execution or lost state;
- restart restores queue and event cursors;
- candidate and control plane produce compatible task results;
- backup integrity is verified;
- a canary daemon passes health and one bounded real task.

Immediately before switching, back up osstack databases, configuration,
launchd files, version metadata, and the previous executable. If post-switch
health or task recovery fails, automation restores the old executable,
configuration, daemon, and database, then stops Phase 2.

The candidate must never overwrite the running control plane as a method of
testing itself.

## Stop Conditions

Automation stops and records a blocked ledger entry when:

- the expected repository, branch, commit, host, Supabase project, Vercel
  project, or Obsidian vault cannot be identified unambiguously;
- a required secret is absent or appears in output;
- a migration is destructive without a verified backup and rollback path;
- tests, build, smoke checks, or data invariants fail after the allowed retry;
- canonical records, review decisions, or osstack tasks duplicate unexpectedly;
- Phase 2 loses task state, routing history, event cursors, or rollback ability;
- either agent detects concurrent edits to the same owned files.

Stopping for these conditions does not require human confirmation. Resuming a
blocked destructive operation requires a newly recorded resolution, not a blind
retry.

## Branch and Commit Protocol

- Phase 1 starts from `codex/knowledge-to-action` and verifies expected commits,
  including security hardening commit `13932d3` or its descendant.
- Phase 2 uses a separate branch and worktree based on its canonical plan.
- Agents do not merge into a dirty or diverged local `main`.
- Every task commit names one behavior and includes its tests.
- osstack-generated reports and proof archives remain untracked unless a plan
  explicitly promotes a sanitized artifact into documentation.
- Pushes target named feature branches. Production deployment records the exact
  deployed commit in the ledger.

## Error Handling and Recovery

Each state-changing command records target, start time, result, and rollback
action. Retriable network failures may retry with bounded backoff. Validation,
authentication, migration, data-integrity, and wrong-target failures do not
retry automatically.

If an agent session ends, the replacement agent resumes from the canonical
plans and ledger. It must inspect repository and external state before assuming
the previous command completed.

## Acceptance Tests for the Package

The package is complete when:

- every referenced file exists and every relative path resolves;
- `00_START_HERE.md` can bootstrap from a fresh Mac mini checkout;
- both agents can identify their role, current phase, owner, reviewer, and next
  command without conversational context;
- Phase 1 instructions cover the real IMA, RLS service-role, Obsidian, and
  production verification gates;
- Phase 2 instructions cannot replace the active osstack before shadow,
  recovery, canary, backup, and rollback gates pass;
- the ledger has an initial state matching the remote feature branch;
- no secret values, machine-specific credentials, or private content are
  embedded in the package;
- Markdown links and shell commands pass a repository-level verification.

## Non-Goals

- Building an osstack dashboard.
- Making OSBORN PA the container for osstack, Hub, or Model.
- Replacing canonical product plans with generated summaries.
- Storing full conversation transcripts or private article content.
- Allowing two agents to edit the same files concurrently.
