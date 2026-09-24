# Developer Workflow

> Historical bootstrap workflow. For current development, use [CONTRIBUTING.md](../../CONTRIBUTING.md). Absolute paths and source-sync examples below describe the original migration environment, not today's required setup.

版本：v1  
日期：2026-04-04

## Root Workspace

当前开发从你克隆的仓库根目录执行，启动步骤见 [English README](../../README.md) / [中文 README](../../README.zh-CN.md)。

本文件保留迁移期同步工具和历史验证记录；下方历史机器路径不是新环境的安装前提。

## 常用命令

### 查看 bootstrap 状态

```bash
npm run bootstrap:status
npm run status:workspace
npm run report:workspace
npm run check:workspace-report
npm run doctor:workspace
npm run ci:governance
npm run ci:workspace
npm run ci:all
```

### 同步 legacy 源到目标工作区

```bash
npm run sync:packages
npm run sync:packages:force
npm run sync:web
npm run sync:bot
npm run sync:clipper
npm run sync:archive
npm run sync:all
npm run sync:safe
```

危险覆盖模式：

```bash
npm run sync:web:force
npm run sync:bot:force
npm run sync:clipper:force
npm run sync:all:force
```

### 跑测试

```bash
npm run build:contracts
npm run check:contracts
npm run verify:generated
npm run verify:workspace
npm run refresh:workspace
npm run test:bootstrap-status
npm run test:doctor-workspace
npm run test:script-integrity
npm run test:sync-policy
npm run test:workspace-readonly
npm run test:workspace-tools
npm run test:workflow-integrity
npm run test:governance
npm run test:shared
npm run test:web
npm run test:bot
npm run test:clipper
npm run test:safari-clipper
npm run test:artifact-integrity
npm run test:clipper-integrity
npm run test:all
```

## 当前约束

- `apps/web` 已经通过 workspace 包依赖运行
- `apps/bot-telegram` 测试入口现在优先使用 `apps/bot-telegram/.venv`，其次是 legacy `.venv`，最后回退到 `python3`
- Python Bot 当前通过读取 `packages/domain/generated/contracts.json` 共享核心 contract 常量
- Chrome Clipper 当前通过读取 `apps/clipper-chrome/generated/domain-contracts.js` 共享 knowledge contract 常量
- Safari Clipper 当前通过读取 `apps/clipper-safari/.../generated/domain-contracts.js` 共享 knowledge contract 常量
- Chrome / Safari 的 `knowledge-contract.js` 文件属于 generated artifact，修改 shared contract 后应通过 `npm run build:contracts` 刷新
- Chrome / Safari 的 `popup.js` 与 `popup.html` 也属于 generated artifact，不建议直接手工分叉修改
- Chrome / Safari 的 `content.js` 与 `manifest.json` 也属于 generated artifact，不建议直接手工分叉修改
- `npm run check:contracts` 会校验 generated artifact 当前是否与 source of truth 保持一致，但不会改写文件
- `npm run verify:generated` 会串行执行 generated artifact 的 check 与 integrity tests，适合作为提交前快速守卫
- `npm run verify:workspace` 会先确认 bootstrap/generate 基础资源齐全，再跑 generated guard
- `npm run bootstrap:status` 现在会把 workflow 文件、workflow guard 脚本和 CI baseline 文档一起视为基础设施的一部分
- `scripts/bootstrap-status.mjs` 现在支持 `--json`，可作为其他治理脚本的结构化输入
- `npm run status:workspace` 会输出 apps/packages/generated/docs 的存在状态，以及 bootstrap/contracts/sync-policy 摘要
- `npm run status:workspace` 现在也会输出 workflow 健康度，并检查 `.github/workflows/monorepo-health.yml` 是否存在
- `npm run report:workspace` 会生成 `docs/migration/WORKSPACE_STATUS.md`，适合作为当前状态快照
- `npm run report:workspace` 同时会生成 `docs/migration/WORKSPACE_STATUS.json`，适合作为机器可读快照
- `npm run report:workspace` 现在会把 CI workflow 入口与本地 workflow guard 一起写进状态快照
- `npm run check:workspace-report` 会只检查状态快照文件是否已和当前工作区状态一致，不会改写文件
- `npm run doctor:workspace` 会把状态查看、报告生成、工作区校验串起来
- `npm run ci:governance` / `npm run ci:workspace` / `npm run ci:all` 是面向自动化与 CI 的只读分层入口
- GitHub Actions workflow 位于 `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/.github/workflows/monorepo-health.yml`
- 远端 CI 会安装 `apps/bot-telegram/requirements.txt` 与 `pytest`，然后运行 `ci:governance` / `ci:workspace` / `ci:all`
- `npm run sync:safe` 当前只同步 `archive`
- `npm run refresh:workspace` 会执行 `sync:safe`，然后跑 `verify:workspace`
- `npm run test:bootstrap-status` 会验证 `bootstrap:status` 当前仍能成功覆盖 apps/packages/generated/automation 这些基础资产
- `npm run test:doctor-workspace` 会验证 `doctor:workspace` 这条一键体检命令仍然串得通
- `npm run test:script-integrity` 会验证 root `package.json` 的关键脚本组合关系仍然符合当前治理分层
- `npm run test:sync-policy` 会验证受保护的 sync 模式仍然默认拒绝执行
- `npm run test:workspace-readonly` 会只走 `status:workspace` 与 `check:workspace-report` 这条只读状态链
- `npm run test:workflow-integrity` 会验证 GitHub Actions workflow 仍然指向当前的 `ci:*` 命令链和运行时版本
- `npm run test:governance` 会聚合运行 artifact/sync/status/report 相关治理回归测试
- `sync:packages` / `sync:web` / `sync:bot` / `sync:clipper` / `sync:all` 现在默认有保护，防止 legacy 直接覆盖 target-only 适配层
- 需要整仓覆盖同步时，必须显式使用 `:force` 入口
- 目标工作区默认不继承 legacy `.env*`

## 推荐日常节奏

1. 先在 root 运行 `npm run bootstrap:status`
2. 想快速看当前工作区是否完整时跑 `npm run status:workspace`
3. 需要留档一个当前状态快照时跑 `npm run report:workspace`
4. 需要只读确认状态快照没有漂移时跑 `npm run check:workspace-report`
5. 想一次完成状态查看、报告生成、工作区校验时跑 `npm run doctor:workspace`
6. 如果是自动化或 CI 场景，优先使用 `npm run ci:governance` / `npm run ci:workspace` / `npm run ci:all`
7. 修改前若 legacy 有更新，优先运行 `npm run refresh:workspace`
8. 改了 `packages/domain` 里的枚举或 schema 后，先跑 `npm run build:contracts`
9. 需要确认 generated 文件是否干净时跑 `npm run check:contracts`
10. 需要快速验证 generated 链整体状态时跑 `npm run verify:generated`
11. 需要做更完整的工作区基础检查时跑 `npm run verify:workspace`
12. 共享包改动后跑 `npm run test:shared`
13. Web 改动后跑 `npm run test:web`
14. Bot 改动后跑 `npm run test:bot`
15. Clipper contract 改动后跑 `npm run test:clipper`
16. Safari Clipper contract 改动后跑 `npm run test:safari-clipper`
17. 修改 domain 枚举、artifact 生成逻辑或 generated contract 时跑 `npm run test:artifact-integrity`
18. 修改 clipper generated 资产或生成脚本后跑 `npm run test:clipper-integrity`
19. 修改 bootstrap 资产清单或 bootstrap 检查逻辑后跑 `npm run test:bootstrap-status`
20. 修改 `doctor:workspace` 组合逻辑后跑 `npm run test:doctor-workspace`
21. 修改 root 脚本编排关系后跑 `npm run test:script-integrity`
22. 修改 sync 策略或工作区治理脚本后跑 `npm run test:sync-policy`
23. 想只验证状态快照的只读链路时跑 `npm run test:workspace-readonly`
24. 修改状态/报告脚本后跑 `npm run test:workspace-tools`
25. 修改 GitHub Actions workflow 或 `ci:*` 入口后跑 `npm run test:workflow-integrity`
26. 想只验证治理层时跑 `npm run test:governance`
27. 需要整体 sanity check 时跑 `npm run test:all`
28. 需要验证远端 CI 入口与本地命令保持一致时，参考 `.github/workflows/monorepo-health.yml`

## Sync Policy

- `sync:archive` 默认可直接使用
- `sync:safe` 是推荐的默认同步入口
- `sync:packages` / `sync:web` / `sync:bot` / `sync:clipper` / `sync:all` 默认会拒绝执行
- 如确认需要用 legacy 完整覆盖目标工作区，再使用对应 `:force` 入口
