---
package_id: osborn-pa-mac-mini-two-agent-2026-07-14
package_version: 1
package_status: ready
project_manager: osstack
repository: gilosbornhello/osborn-pa
branch: codex/knowledge-to-action
minimum_commit: bb4ee22
---

# Mac mini Two-Agent Execution Entry

This is the only operator entrypoint for the OSBORN PA Knowledge-to-Action and
osstack Private Hub work. Codex, Claude Code, and osstack must read repository
files by path. Do not paste the planning conversation into either agent.

## 1. Sync the Correct Branch

Run in the Mac mini repository:

```bash
cd /path/to/osborn-pa
git fetch origin
git status --short --branch
git switch codex/knowledge-to-action
git pull --ff-only origin codex/knowledge-to-action
git merge-base --is-ancestor bb4ee22 HEAD
git log -1 --oneline
```

Stop if this is not `gilosbornhello/osborn-pa`, the tracked worktree is dirty,
the branch cannot fast-forward, or `bb4ee22` is not an ancestor of `HEAD`. Do
not merge into a dirty or diverged local `main` to get around the check.

Untracked osstack proof directories are allowed only after confirming they do
not contain source changes or secrets.

## 2. Read in This Order

Every participating agent reads all four package files, then the active plan:

1. [Start Here](./00_START_HERE.md)
2. [Session Memory](./01_SESSION_MEMORY.md)
3. [Two-Agent Protocol](./02_OSSTACK_TWO_AGENT_PROTOCOL.md)
4. [Execution Ledger](./03_EXECUTION_LEDGER.md)
5. [Phase 1: OSBORN PA Knowledge-to-Action](../../superpowers/plans/2026-07-14-osborn-pa-knowledge-to-action.md)
6. [Phase 2: osstack Private Hub Foundation](../../superpowers/plans/2026-07-14-osstack-private-hub-foundation.md)

The ledger determines the active phase. Phase 2 must not start merely because
its plan was read.

## 3. Host and Agent Preflight

Run read-only discovery before creating tasks:

```bash
node --version
codex --version
claude --version
osstack --version
osstack config doctor
osstack loop doctor --workspace "$PWD" --json
osstack status || true
```

If the daemon is intentionally enabled, also run:

```bash
osstack health
osstack agent list
```

The agent list must contain one usable Codex adapter and one usable Claude Code
adapter. Record their exact IDs in the ledger; never guess adapter IDs from old
documentation. Stop if only one agent is available.

Check environment presence without printing values:

```bash
node - <<'NODE'
const names = [
  "OSBORN_PA_URL", "INBOX_TOKEN", "OWNER_USER_ID", "SUPABASE_URL",
  "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL",
  "OBSIDIAN_VAULT_PATH",
];
for (const name of names) console.log(`${name}: ${process.env[name] ? "configured" : "missing"}`);
NODE
```

Never echo, persist, commit, or place secret values in osstack task prompts,
Markdown, reports, proof packs, screenshots, or chat messages.

## 4. Start Without Copying Prompts

From a terminal, start Codex with a path-only instruction:

```bash
codex exec "Read docs/agent-handoffs/2026-07-14-mac-mini-two-agent/00_START_HERE.md and execute its bootstrap protocol. Do not begin a state-changing task until osstack assigns it."
```

From Claude Code, open this repository and enter:

```text
Read docs/agent-handoffs/2026-07-14-mac-mini-two-agent/00_START_HERE.md, then operate osstack as the project manager defined by the package. Do not paste or reconstruct earlier conversation context.
```

For non-interactive Claude Code, the equivalent is:

```bash
claude -p "Read docs/agent-handoffs/2026-07-14-mac-mini-two-agent/00_START_HERE.md, then operate osstack as the project manager defined by the package."
```

Claude Code may invoke osstack, but osstack remains the task-state authority.
Claude Code must not silently replace osstack's routing or ledger decisions.

## 5. Create the First osstack Work

Use daemon `task submit` for explicit tasks when the daemon is healthy. Assign
the implementation task to one adapter and submit a separate review task to the
other adapter after the implementation commit exists. Follow the exact adapter
IDs returned by `osstack agent list`.

Do not run an unrestricted `osstack loop run --source task_queue` in this
shared repository. It can discover unrelated tracked files under `tasks/` and
incorrectly archive them. A task-queue loop is allowed only in a dedicated
worktree where unrelated queue files are absent and are restored unchanged
after the run.

The first project-manager instruction is:

```text
Read the handoff package and Phase 1 plan. Reconcile the ledger with the actual
branch, environment, database migration state, deployed commit, IMA importer,
Review Queue, and Obsidian materializer. Assign implementation and operations
to one agent and independent review to the other. Execute Phase 1 acceptance
gates, append sanitized evidence to the ledger, and deploy or roll back
autonomously according to the protocol.
```

## 6. Autonomous Authority

Phase 1 permits osstack to create branches and worktrees, edit code, commit,
push, migrate non-production and production databases, deploy Vercel, operate
the Mac mini materializer, and roll back without requesting human approval.

Autonomy does not waive target verification, backups, tests, smoke checks,
secret hygiene, data invariants, or rollback readiness. A failed safety gate
means stop and record `blocked`; it does not mean ask an agent to bypass the
gate.

Phase 2 follows the stricter control-plane isolation rules in the protocol. The
running osstack may not overwrite or upgrade itself as part of candidate
development.

## 7. Completion

Phase 1 is complete only when the ledger contains sanitized evidence for:

- expected branch and deployed commit;
- full tests and production build;
- migration state and rollback point;
- two identical IMA imports producing one canonical record and one open Review
  item before decision;
- actionization, Timeline, Journal, and product metrics;
- Obsidian frontmatter and rematerialization behavior;
- production deployment and authenticated smoke checks.

Then osstack may mark Phase 1 `done` and initialize Phase 2. Phase 2 completion
requires shadow, restart recovery, canary, backup, controlled switch, and
rollback evidence in addition to its canonical plan.
