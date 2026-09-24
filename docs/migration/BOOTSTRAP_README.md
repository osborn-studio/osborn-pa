> Historical bootstrap README, retained for migration context. Local paths and status below are historical. For current setup see [English](../../README.md) / [中文](../../README.zh-CN.md).

# OSBORN PA Monorepo Bootstrap

This directory is the target monorepo shell for the OSBORN Personal Assistant refactor.

Current state:

- legacy source of truth still lives in sibling directories under `/Users/osborn/Developer/ClaudeCode/01_active`
- this workspace is intentionally bootstrapped as a non-destructive target structure
- migration should proceed by syncing code into this structure in bounded steps rather than moving every folder at once

Planned layout:

```text
osborn-pa/
  apps/
    web/
    bot-telegram/
    clipper-chrome/
    clipper-safari/
  packages/
    domain/
    sdk/
    prompt-kit/
  docs/
    product/
    architecture/
    migration/
  archive/
    skill-prototype/
    github-mirrors/
```

See:

- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/docs/migration/BOOTSTRAP_STATUS.md`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/docs/migration/MIGRATION_MAP.md`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/docs/migration/DEVELOPER_WORKFLOW.md`
- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/docs/architecture/GENERATED_ASSETS.md`

Useful commands:

- `npm run bootstrap:status`
- `npm run status:workspace`
- `npm run report:workspace`
- `npm run check:workspace-report`
- `npm run doctor:workspace`
- `npm run sync:safe`
- `npm run sync:packages:force`
- `npm run verify:generated`
- `npm run verify:workspace`
- `npm run ci:workspace`
- `npm run ci:all`
- `npm run refresh:workspace`
- `npm run test:sync-policy`
- `npm run test:bootstrap-status`
- `npm run test:doctor-workspace`
- `npm run test:script-integrity`
- `npm run test:workspace-readonly`
- `npm run test:workflow-integrity`
- `npm run test:governance`
- `npm run sync:packages`
- `npm run sync:archive`

Important:

- `sync:packages` / `sync:web` / `sync:bot` / `sync:clipper` / `sync:all` are now protected because they can overwrite target-only monorepo adaptations
- `sync:safe` currently syncs only `archive`, so it is safe to use as a daily refresh building block
- use the `:force` variants only when you intentionally want a destructive legacy overwrite sync
- `refresh:workspace` is the recommended day-to-day entrypoint when you want to pull safe legacy updates into `osborn-pa`
- `doctor:workspace` is the recommended read-only health pass when you want status, report, and verification in one run
- GitHub Actions workflow at `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/.github/workflows/monorepo-health.yml` runs `ci:governance`, `ci:workspace`, and `ci:all` on push, pull request, and manual dispatch
- `test:workflow-integrity` protects that workflow from drifting away from the actual `ci:*` command chain
- `status:workspace` and `report:workspace` now also surface workflow health, so local status snapshots include remote CI readiness
- `bootstrap:status` now also checks that the workflow file, CI baseline doc, and workflow guard script are present
- `test:bootstrap-status` keeps that bootstrap contract under regression test
- `check:workspace-report` is the read-only drift guard for `WORKSPACE_STATUS.md` and `WORKSPACE_STATUS.json`
- `bootstrap:status` now also supports `--json`, and `status:workspace` consumes that structured result instead of relying on plain-text parsing
- `test:doctor-workspace` keeps the one-shot health entrypoint under regression test too
- `ci:governance` now uses `test:workspace-readonly`, so the CI governance lane stays genuinely read-only
- `test:script-integrity` locks down the intended root script topology, including the CI read-only boundary
