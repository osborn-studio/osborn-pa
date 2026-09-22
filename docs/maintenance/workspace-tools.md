# Workspace tools / 工作区维护工具

These commands remain in [package.json](../../package.json). Legacy source paths in migration documents are historical; do not run source synchronization as a normal pull/update workflow.

| Command | Behavior / 行为 |
| --- | --- |
| `npm run bootstrap:status`, `npm run status:workspace` | Inspect layout and workspace status / 查看结构与状态 |
| `npm run report:workspace` | Generate tracked workspace status reports / 生成工作区状态报告 |
| `npm run check:workspace-report` | Read-only report drift check / 只读检查报告漂移 |
| `npm run doctor:workspace` | Status, report generation, then verification; **can rewrite reports** / 状态、生成报告、验证，会写报告 |
| `npm run refresh:workspace` | `sync:safe` followed by verification; **copies archive data** / 同步归档后验证，会复制文件 |
| `npm run sync:safe`, `npm run sync:archive` | Sync only historical archive sources, not active app/package code / 仅同步历史归档 |
| `npm run sync:packages`, `npm run sync:web`, `npm run sync:bot`, `npm run sync:clipper`, `npm run sync:all` | Guarded legacy-to-monorepo sync; can replace target-only adaptations if explicitly enabled / 有保护的旧源同步，可能覆盖本仓库独有修改 |
| `npm run sync:packages:force`, `npm run sync:web:force`, `npm run sync:bot:force`, `npm run sync:clipper:force`, `npm run sync:all:force` | Set `ALLOW_TARGET_OVERWRITE=1`; deliberate overwrite only / 显式允许覆盖，仅限有意迁移 |
| `npm run build:contracts` | Regenerate client/shared artifacts from canonical sources / 从权威源生成客户端资源 |
| `npm run check:contracts` | Detect generated-resource drift / 检查生成资源漂移 |
| `npm run verify:generated`, `npm run verify:workspace` | Composite checks; some child tests regenerate assets / 组合检查，部分子测试会生成资源 |
| `npm run ci:governance`, `npm run ci:workspace` | Read-only governance lane; workspace adds shared package tests / 只读治理及共享包验证 |
| `npm run ci:all`, `npm run test:all` | Broader Web/bot/clipper validation; inspect generated changes afterward / 扩展验证后检查生成文件差异 |

The guarded sync policy exists because this monorepo has adaptations that are absent from old sibling repositories. A successful sync is not proof that those adaptations survived. Use an isolated checkout, inspect the diff and run relevant checks before merging any migration.

同步保护是为了避免旧仓库覆盖本仓库独有的适配。迁移前使用隔离工作区，迁移后审查差异并验证；不要把 `:force` 当成修复检查失败的捷径。

See [generated-asset ownership](../architecture/GENERATED_ASSETS.md), [historical workflow](../migration/DEVELOPER_WORKFLOW.md), and [current contribution guide](../../CONTRIBUTING.md). The script inventory and behavior are governed by [script integrity tests](../../scripts/script-integrity.test.mjs) and [workflow tests](../../scripts/workflow-integrity.test.mjs).
