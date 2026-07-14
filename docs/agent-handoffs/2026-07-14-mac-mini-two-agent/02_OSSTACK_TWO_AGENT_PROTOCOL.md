---
protocol: osstack-two-agent
version: 1
authority: autonomous_with_mandatory_gates
agents:
  - codex
  - claude_code
---

# osstack Two-Agent Protocol

## Authority

osstack is the sole project manager and task-state authority. It selects the
implementation owner, creates a separate review task for the other agent,
enforces deterministic gates, records evidence, and decides whether to advance,
retry, roll back, or block.

Codex and Claude Code may propose work, but they do not independently mark a
phase complete or override a failed osstack gate.

## Roles

| Role | Primary responsibility |
| --- | --- |
| osstack | Task decomposition, routing, state, gates, evidence, deployment decision |
| Codex | Code implementation, tests, architecture, API/data/security review |
| Claude Code | Mac mini environment, cron, Obsidian, Supabase, Vercel, production observation |

Roles may swap for a bounded task, but daemon, persistence, routing, migration,
security, and release changes require a reviewer different from the author.

## One Writer Rule

Every running task records owned files in the ledger. Only one writer may edit
a file at a time. The other agent reviews a commit or diff after ownership is
released. If concurrent edits are detected, both agents stop, preserve their
work in separate commits or patches, and osstack reassigns ownership.

Agents do not amend, reset, force-push, or rewrite another agent's commits.

## Lifecycle

```text
triage -> ready -> running -> review -> verify -> deploy -> done
                                      \-> rollback -> blocked
```

- `triage`: scope and external state are discovered.
- `ready`: owner, reviewer, files, acceptance checks, and rollback exist.
- `running`: exactly one implementation or operations owner is active.
- `review`: the other agent reviews the resulting commit and evidence.
- `verify`: deterministic tests, builds, queries, and smoke checks run.
- `deploy`: approved candidate is migrated, released, or switched.
- `rollback`: a failed deployment restores the recorded rollback point.
- `blocked`: a safety condition prevents reliable autonomous progress.
- `done`: acceptance evidence and deployed commit are recorded in the ledger.

## Adapter Discovery

Use installed reality, not hard-coded names:

```bash
osstack config doctor
osstack health
osstack agent list
```

Record the exact Codex and Claude Code adapter IDs in the ledger. If the daemon
is not intentionally installed, Claude Code may start it according to the local
osstack installation guide, then rerun health and agent discovery. During Phase
2, do not install, upgrade, or replace the control-plane osstack.

## Task Submission

Prefer explicit daemon tasks so unrelated repository queue files cannot be
discovered:

```bash
osstack task submit "<path-based implementation task>" --kind code.write --agent "<implementation-adapter-id>" --repo "$PWD"
osstack task observe "<implementation-run-id>"
osstack task submit "Review commit <sha> against <plan-path> and report blocking findings only." --kind code.review --agent "<review-adapter-id>" --repo "$PWD"
```

Use the exact command options supported by the installed `osstack help`. If an
adapter exposes a different capability name, record that resolved capability in
the ledger rather than changing the task's product meaning.

An unrestricted `osstack loop run --source task_queue` is forbidden in a shared
worktree containing unrelated `tasks/*.json`. If a plan requires loop
engineering, create an isolated worktree, remove unrelated queue files only in
that worktree, record their hashes, restore them unchanged, and use focused
execute and verifier commands.

## Handoff Contract

An implementation handoff contains:

- task and canonical plan path;
- branch, worktree, base commit, resulting commit;
- owned files and changed behavior;
- commands run and concise results;
- external systems touched;
- rollback point;
- known limitations and review questions.

The reviewer reads source and tests, not only the author's summary. Blocking
findings return the task to `running`. Non-blocking observations are recorded
without expanding scope.

## Phase 1: OSBORN PA Authority

Phase 1 permits automatic code edits, commits, pushes, migrations, Vercel
deployments, Mac mini materializer operations, production smoke checks, and
rollback. No human confirmation is required when every gate below passes.

Before a production state change:

1. Verify repository, branch, commit, Supabase project, Vercel project, and
   Obsidian vault identity.
2. Record configured environment names without values.
3. Inspect existing migration and deployment state.
4. Create and verify a database, configuration, or deployment rollback point.
5. Run the plan's focused tests, full tests, and production build.
6. Ensure the reviewer has no blocking finding.

After a production state change:

1. Run database invariants and authenticated smoke checks.
2. Verify IMA idempotency, Review state, action links, Timeline, Journal, and
   materialized Markdown where applicable.
3. Record the deployed commit and sanitized evidence.
4. Roll back automatically if a mandatory invariant fails.

The service role is server-only. Do not expose it through a `NEXT_PUBLIC_`
variable, capture client, task prompt, browser log, or proof archive.

## Phase 2: osstack Control Plane Protection

Phase 2 modifies osstack-related code and therefore uses stricter isolation.

### Pin the Stable Control Plane

Record the running osstack version, source or package commit, executable path,
active profile, adapter IDs, daemon PID, socket path, launchd definition,
configuration paths, and state database path. Create checksummed backups of the
database, configuration, launchd files, and previous executable or package
metadata.

The stable control plane may orchestrate Phase 2 but may not run `osstack
upgrade`, replace its global installation, rewrite its own active state, or
change its launchd service.

### Build an Isolated Target Plane

All source changes occur on a dedicated branch and worktree. The candidate uses
an isolated `OSSTACK_HOME`, socket, configuration, database copy or fixture,
logs, ports, and launchd label. It may not read or mutate the live queue.

The candidate is tested as a target process. It never overwrites the control
plane as a method of testing itself.

### Required Promotion Gates

- unit and integration tests;
- Codex and Claude Code adapter tests;
- migration forward and rollback tests on copied state;
- daemon restart and queued-task recovery;
- event ordering and subscription cursor recovery;
- no duplicate task execution after crash or restart;
- shadow tasks with no production side effects;
- compatibility comparison against the stable control plane;
- backup restoration with checksum verification;
- a bounded canary daemon and one bounded real task;
- independent review by the non-author agent.

Only after all gates pass may automation drain the stable daemon, switch the
candidate, restart, and health-check. Keep the old executable, configuration,
database, and launchd definition intact until the observation window passes.

If health, adapter routing, task recovery, event state, or rollback verification
fails, restore the stable control plane and stop Phase 2 as `blocked`. The new
candidate may not manage the task that repairs its own failed promotion.

## Secrets and Evidence

Evidence records names, IDs safe for operations, counts, statuses, commit SHAs,
checksums, and sanitized error classes. It excludes tokens, keys, cookies,
private article bodies, full database dumps, and personally sensitive paths
unless the path itself is required and approved by the plan.

Before committing or publishing evidence, scan for bearer tokens, known secret
variable assignments, private keys, and provider-key prefixes.

## Stop Conditions

Mark the task `blocked` without requesting permission to bypass the condition
when:

- target identity is ambiguous;
- a secret is missing or exposed;
- a destructive migration lacks a verified backup and rollback;
- tracked work contains unexplained concurrent changes;
- a mandatory test, build, review, invariant, or smoke check fails after its
  bounded retry;
- canonical knowledge, review decisions, goals, calendar entries, or osstack
  tasks duplicate unexpectedly;
- Phase 2 loses state, event cursors, routing history, recovery, or rollback;
- the running osstack would need to overwrite itself to continue.

Resume only after osstack records a concrete resolution and reruns the failed
gate from a known state. Do not convert a safety failure into a blind retry.
