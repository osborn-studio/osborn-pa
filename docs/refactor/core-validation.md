# R39.01 — integrated core continuous validation

## Configured coverage

`knowledge-reader.yml` configures independent Node 22 and Node 24 jobs (24 matches
the actual Vercel runtime supplied for this task), each with disposable PostgreSQL
17 at `127.0.0.1:55439`. Matrix fail-fast is disabled so either Node job can finish
and upload its evidence; individual commands and the local gate still fail fast.
Permissions remain `contents: read`. No secrets, production endpoints, deployment,
package versions, or other workflows are introduced or changed. Both push and PR
path filters include `scripts/**`; push remains restricted to `main`.

Both jobs retain the web unit/contract suite, four existing PostgreSQL harnesses,
reader browser regressions, reader-enabled production build, and always-attempted
browser artifact upload. Artifact names are
`knowledge-reader-browser-evidence-node-22` and
`knowledge-reader-browser-evidence-node-24`, with the existing 14-day retention.
The added commands are the existing R42 completion database harness and R43 legacy
GUI jsdom harness. The unit suite covers integrated completion API, R04 routes,
and R14 queue compatibility. Legacy jsdom scenarios exercise real React handlers
with synthetic DOM, parent callbacks, clock, and HTTP; they are not browser/layout
or production E2E evidence.

The standalone final ResizableShell is still separate and has not been integrated.
This gate adds no Shell-specific commands or references to absent files, and does
not establish Shell integration acceptance.

## Local full gate — parent execution pending

`scripts/verify-knowledge-foundation.mjs` accepts only Node major 22 or 24 and records
the actual `process.version` as `node_version` in `validation.json`. Put the chosen
Node runtime first on `PATH` so child `node` and `npm` commands use it too. The gate
retains all existing commands and adds only the two requested checks, in this order:

```sh
npm run ci:all
node apps/web/scripts/test-knowledge-db.mjs
node apps/web/scripts/test-knowledge-score-jobs-db.mjs
node apps/web/scripts/test-knowledge-policy-db.mjs
node apps/web/scripts/test-knowledge-capture-db.mjs
node apps/web/scripts/test-life-completion-db.mjs
node apps/web/scripts/test-legacy-gui-ui.mjs
node apps/web/scripts/test-knowledge-reader-ui.mjs
npm run build --workspace human-calendar
```

The parent runs `node scripts/verify-knowledge-foundation.mjs` on its isolated
checkout with disposable PG17 at `127.0.0.1:55439` and the local test role (`PGUSER`
or the OS username). The runner supplies `KNOWLEDGE_READER_V2=owner` and a local
browser evidence directory. Reports and command logs go under
`docs/knowledge-implementation/evidence/foundation-validation/<timestamp>/`.
The first failure stops later checks; unexecuted checks are never recorded as
passed. Child close is the single completion event, launch/stream errors mark the
check failed, log closure is awaited, and error/signal listeners are cleaned up.

## Executed local validation

The following commands were executed from the task worktree. Node 22 was
`v22.22.1`; all commands in this block passed:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH node --version
PATH=/opt/homebrew/opt/node@22/bin:$PATH node --check scripts/verify-knowledge-foundation.mjs
PATH=/opt/homebrew/opt/node@22/bin:$PATH node --check scripts/osstack-coding-task.mjs
PATH=/opt/homebrew/opt/node@22/bin:$PATH node -e 'const fs = require("node:fs"); const yaml = require("js-yaml"); yaml.safeLoad(fs.readFileSync(".github/workflows/knowledge-reader.yml", "utf8")); console.log("knowledge-reader YAML parse passed");'
PATH=/opt/homebrew/opt/node@22/bin:$PATH node scripts/workflow-integrity.test.mjs
PATH=/opt/homebrew/opt/node@22/bin:$PATH npm test --workspace human-calendar
PATH=/opt/homebrew/opt/node@22/bin:$PATH node apps/web/scripts/test-legacy-gui-ui.mjs
PATH=/opt/homebrew/opt/node@22/bin:$PATH node /tmp/r3901-runner-smoke.mjs
git diff --check
```

Results: 154 web test files / 2,197 tests passed; all 7 legacy jsdom scenarios
passed. Web tests emitted existing `punycode` deprecation warnings. The installed
`js-yaml` parsed the edited workflow. The existing workflow integrity test passed
but specifically checks `monorepo-health.yml`, not the new Node matrix.

The temporary smoke harness (not a repository test or full-gate execution) copied
the runner into disposable fixtures and stubbed child commands. It verified success,
exit-code-7 fail-fast, spawn ENOENT, and log EISDIR: correct actual Node version,
one terminal failure record, and clean termination without unhandled errors or
listener warnings. An initial log-failure fixture had an invalid shell glob; after
correcting the fixture, all four scenarios passed. These stubs do not establish
database, browser, or build success.

`node scripts/verify-knowledge-foundation.mjs` with the default `v26.5.0` was also
executed: it correctly exited 1 with “Use Node.js 22 or 24 to match CI” before
running checks or creating evidence. No local full build, PostgreSQL harness,
reader browser suite, or Node 24 runtime execution was performed for this edit.
The actual local full gate remains for the parent isolated checkout.

## Configured CI is not a remote run

No push or real GitHub Actions run occurred in this task. Parent integration and
push are still required to execute the configured CI (matching PR changes or a
push to `main`; manual dispatch is also configured). A remote success claim requires
the resulting run URL, commit SHA, and both Node matrix job results. Local checks
and YAML parsing are not substitutes for that evidence. No deployment was attempted.

## Executor scope and parent integration audit

`osstack-coding-task.mjs` now appends `context.artifact_paths` to the child Codex
prompt under `EXACT ALLOWED ARTIFACT PATHS`. Existing path validation, recovery,
artifact backup, workspace-write permissions, authorization, model settings, and
agent defaults remain unchanged.

`osstack --target-path` is an **ANY-hit** check: a matching changed path can satisfy
it even when additional paths changed. It is not a strict allowlist gate. The prompt
list is an instruction, and scoped backup does not enforce the complete diff.
Before integration, the parent must audit the complete changed-path list, including
committed, staged, unstaged, untracked, and both sides of renamed paths, against:

```text
.github/workflows/knowledge-reader.yml
scripts/verify-knowledge-foundation.mjs
scripts/osstack-coding-task.mjs
docs/refactor/core-validation.md
```

With `BASE` set to the actual parent integration base, inspect
`git diff --name-status "$BASE"...HEAD`, `git diff --name-status HEAD`, and
`git ls-files --others --exclude-standard`. Resolve every out-of-scope path before
integration. This is a required parent audit, not a claim that an automated strict
gate already exists. The parent osstack process handles commits for this worktree.


Fable 5.1 review follow-up: the local runner now invokes node children with
process.execPath and prepends that executable directory to npm child PATH.
Recorded node_executable and node_version therefore identify the actual runtime
used by nested harnesses/builds, even when launched by absolute path under a
different default shell Node. Interrupts between commands prevent the next spawn.
Before this fix, the complete Node 24.21.0 gate passed all nine steps at
2026-09-14T06-32-18.946Z with PATH explicitly aligned (including actual completion
PostgreSQL tests); that result does not attest a later revision. Re-run the final
merged revision before release. No remote CI/deployment success is claimed.


Sidebar browser gate: local runner and both CI matrix jobs now run
apps/web/scripts/test-sidebar-ui.mjs in headed Chromium, retaining the trusted
native browser blur requirement. Linux uses xvfb-run -a; install xvfb and the
Playwright Chromium dependencies before the local gate. macOS uses the existing
window server. No headless relaxation or synthetic replacement of native blur.
Screenshots are stored below the existing browser artifact directory in sidebar/.
The complete runner now has ten steps. The nine sidebar groups cover component
geometry/interaction only; actual AppShell pages and physical devices are separate.
