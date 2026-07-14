# Mac mini Two-Agent Handoff Package Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create a repository-native Markdown package that lets Mac mini Codex, Claude Code, and osstack execute the two approved plans without copied conversation prompts.

**Architecture:** Keep both existing implementation plans canonical and add a four-file handoff package that references them. One immutable context file and one coordination protocol guide execution; a single entrypoint bootstraps the agents; an append-oriented ledger carries state across sessions and machines.

**Tech Stack:** Markdown, Git, shell validation, Codex CLI, Claude Code CLI, osstack CLI

---

### Task 1: Create the Mac mini entrypoint

**Files:**
- Create: `docs/agent-handoffs/2026-07-14-mac-mini-two-agent/00_START_HERE.md`

- [ ] **Step 1: Write the entrypoint**

The file must identify `origin/codex/knowledge-to-action`, require commit
`bb4ee22` or a descendant, and instruct the operator to read these files in
order:

```text
00_START_HERE.md
01_SESSION_MEMORY.md
02_OSSTACK_TWO_AGENT_PROTOCOL.md
03_EXECUTION_LEDGER.md
../../superpowers/plans/2026-07-14-osborn-pa-knowledge-to-action.md
../../superpowers/plans/2026-07-14-osstack-private-hub-foundation.md
```

It must provide copy-free startup commands whose prompts reference the files by
path instead of embedding their content:

```bash
codex exec "Read docs/agent-handoffs/2026-07-14-mac-mini-two-agent/00_START_HERE.md and execute its bootstrap protocol."
claude "Read docs/agent-handoffs/2026-07-14-mac-mini-two-agent/00_START_HERE.md, then start osstack as the project manager described there."
```

It must stop on wrong repository, missing canonical plans, unresolved tracked
changes, missing agent adapters, or missing production rollback prerequisites.

- [ ] **Step 2: Verify the entrypoint paths**

Run:

```bash
test -f docs/superpowers/plans/2026-07-14-osborn-pa-knowledge-to-action.md
test -f docs/superpowers/plans/2026-07-14-osstack-private-hub-foundation.md
rg -n "codex exec|claude|osstack|bb4ee22" docs/agent-handoffs/2026-07-14-mac-mini-two-agent/00_START_HERE.md
```

Expected: both `test` commands return zero and `rg` finds all four bootstrap
markers.

### Task 2: Preserve session memory without duplicating plans

**Files:**
- Create: `docs/agent-handoffs/2026-07-14-mac-mini-two-agent/01_SESSION_MEMORY.md`

- [ ] **Step 1: Write the durable context**

Record the decisions agents must inherit:

```text
PA Cloud is canonical; Obsidian is durable local materialization.
Execution line: Workspace / Goal / Calendar / Priority Matrix.
Cognition line: Knowledge / llm-wiki / Strategic Radar.
One Review Center, two visually and behaviorally separate review lanes.
osstack is an upstream software factory, not an OSBORN PA primary module.
Hub registers and distributes reusable capabilities; Model exposes and runs them.
```

Include the implementation commit sequence through `13932d3`, the handoff
design commit `bb4ee22`, completed local verification, the Mac mini general
runbook result, and the still-required real IMA/migration/materializer evidence.

Explicitly state that the file is a decision summary, not an instruction to
replay the conversation or reinterpret accepted product boundaries.

- [ ] **Step 2: Check canonical wording and secret hygiene**

Run:

```bash
rg -n "PA Cloud|Obsidian|Execution|Cognition|Review|osstack|Hub|Model|13932d3" docs/agent-handoffs/2026-07-14-mac-mini-two-agent/01_SESSION_MEMORY.md
! rg -n "(sk-|Bearer [A-Za-z0-9._-]{16,}|service_role.*[=:].+|INBOX_TOKEN=[^.<])" docs/agent-handoffs/2026-07-14-mac-mini-two-agent/01_SESSION_MEMORY.md
```

Expected: all decision markers are present and the secret scan returns no
matches.

### Task 3: Define osstack coordination and initialize the ledger

**Files:**
- Create: `docs/agent-handoffs/2026-07-14-mac-mini-two-agent/02_OSSTACK_TWO_AGENT_PROTOCOL.md`
- Create: `docs/agent-handoffs/2026-07-14-mac-mini-two-agent/03_EXECUTION_LEDGER.md`

- [ ] **Step 1: Write the coordination protocol**

Define osstack as task authority, Codex as code/security owner, and Claude Code
as Mac mini/production owner. Require one writer per file and a different
reviewer for daemon, persistence, routing, migration, and release changes.

Define the lifecycle exactly:

```text
triage -> ready -> running -> review -> verify -> deploy -> done
                                      \-> rollback -> blocked
```

Phase 1 may commit, push, migrate, deploy, and roll back automatically. Phase 2
must pin the running control plane, develop in an isolated target worktree, use
temporary socket/config/database state, shadow test, restore-test, canary, back
up, and only then switch the daemon. The candidate may never overwrite the
running osstack to test itself.

- [ ] **Step 2: Initialize the execution ledger**

Create metadata for:

```yaml
package_status: ready
active_phase: phase_1
active_plan: docs/superpowers/plans/2026-07-14-osborn-pa-knowledge-to-action.md
branch: codex/knowledge-to-action
minimum_commit: bb4ee22
project_manager: osstack
implementation_agent: unassigned
review_agent: unassigned
```

Add separate Phase 1 and Phase 2 tables with task, owner, reviewer, commit,
evidence, deployment, rollback, and disposition columns. Record that the Mac
mini general runbook passed but task-specific migrations and IMA double import
were skipped. Leave no `TBD` or `TODO`; use explicit `not_started`, `not_run`,
or `not_applicable` states.

- [ ] **Step 3: Validate protocol and ledger invariants**

Run:

```bash
rg -n "control plane|target plane|shadow|canary|rollback|one writer|service role" docs/agent-handoffs/2026-07-14-mac-mini-two-agent/02_OSSTACK_TWO_AGENT_PROTOCOL.md
rg -n "package_status: ready|active_phase: phase_1|minimum_commit: bb4ee22|not_run" docs/agent-handoffs/2026-07-14-mac-mini-two-agent/03_EXECUTION_LEDGER.md
! rg -n "TBD|TODO|PLACEHOLDER" docs/agent-handoffs/2026-07-14-mac-mini-two-agent
```

Expected: protocol gates and initial state are present; placeholder scan is
empty.

### Task 4: Verify, commit, and publish the package

**Files:**
- Verify: `docs/agent-handoffs/2026-07-14-mac-mini-two-agent/*.md`

- [ ] **Step 1: Validate Markdown links and repository state**

Run a Node script that extracts local Markdown links from all four files,
resolves each path relative to its source file, and fails for a missing target.
Then run:

```bash
git diff --check
git status --porcelain=v1 --untracked-files=no
```

Expected: every local link resolves, the diff has no whitespace errors, and
the only tracked changes are the implementation plan and four package files.

- [ ] **Step 2: Run the startup preflight without state changes**

Run:

```bash
git rev-parse --is-inside-work-tree
git merge-base --is-ancestor bb4ee22 HEAD
command -v codex
command -v claude
command -v osstack
osstack --version
```

Expected: repository and commit checks pass, all three commands resolve, and
osstack reports its installed version. Missing MacBook adapters are documented
as host-specific and do not authorize changing the package contract.

- [ ] **Step 3: Commit and push**

Run:

```bash
git add docs/superpowers/plans/2026-07-14-mac-mini-two-agent-handoff-package.md \
  docs/agent-handoffs/2026-07-14-mac-mini-two-agent
git commit -m "docs: add Mac mini two-agent execution package"
git push origin codex/knowledge-to-action
```

Expected: remote branch contains the package commit and Mac mini can bootstrap
by reading `00_START_HERE.md` after `git pull --ff-only`.
