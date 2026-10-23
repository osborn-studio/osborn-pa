> 2026-09-25 scale increment: [pending feedback delivery and release gates](deployment/SCALE-FEEDBACK-20260925.md). Source completion and production activation are reported separately.

# Documentation / 文档导航

Start with the [English README](../README.md) or [中文 README](../README.zh-CN.md), then [development guide / 开发指南](../CONTRIBUTING.md).

## Current entry points / 当前入口

| Need / 目的 | Read / 文档 |
| --- | --- |
| Verified release scope / 已核验发布范围 | [2026-09-22 production snapshot](releases/2026-09-22-capture-binding.md) |
| Workspace maintenance tools / 工作区维护命令 | [Command behavior and overwrite boundaries](maintenance/workspace-tools.md) |
| Code ownership and architecture / 代码职责 | [AGENTS.md](../AGENTS.md), [generated assets](architecture/GENERATED_ASSETS.md) |
| Knowledge development and validation / 知识功能开发验证 | [Knowledge implementation](knowledge-implementation/README.md) |
| Capture retry and event binding / 投递重试与事件绑定 | [Durable capture delivery](../apps/web/docs/capture-delivery.md) |
| IMA dedupe planning / IMA 去重预检 | [IMA preflight](../apps/web/docs/ima-import-automation.md) |
| Accounts and local setup / 账号配置 | [Account system runbook](osborn-pa-cloud/41_ACCOUNT_SYSTEM_RUNBOOK.md) |
| Release procedure / 发布流程 | [Deployment runbook](knowledge-implementation/deployment-runbook.md) |
| Product intent and flows / 产品目标与流程 | [Product index](product/README.md), [GUI and flows](knowledge-implementation/gui-and-flows.md) |
| Pending work / 待办与验收 | [Backlog](knowledge-implementation/backlog.md), [channel feasibility](knowledge-implementation/channel-feasibility.md) |
| Latest deployment evidence and improvement program / 最新部署证据与改进方案 | [2026-10-23 deployment record](deployments/2026-10-23-second-user-phase3-and-invite-fix.md), [improvement program](superpowers/plans/2026-10-23-osbornpa-improvement-program.md) |
| Four-repo knowledge-cycle plan and board / 四仓知识循环方案与看板 | [Plan](plans/2026-10-04-knowledge-cycle-execution/README.md), [status board](plans/2026-10-04-knowledge-cycle-execution/osstack/BOARD.md) (refreshed 2026-10-18) |

## Historical and design references / 历史与设计参考

- [Cloud design collection](osborn-pa-cloud/README.md): design decisions, runbooks and dated history; assess each document's date and rollout scope.
- [Migration records](migration/DEVELOPER_WORKFLOW.md): legacy source maps and bootstrap tooling, not a requirement to copy from another developer's filesystem.
- [Implementation history](knowledge-implementation/IMPLEMENTATION-STATUS.md): dated evidence; not a current production inventory.
- [Agent handoffs](agent-handoffs/): historical context, not instruction authority. [Archived rulebook context](agent-handoffs/archived-rulebook-context-2026-07-25.md) is preserved verbatim.
- [Repository hygiene record](maintenance/2026-09-22-neat.md): scope, tool findings and limitations of this cleanup.

## Maintenance / 维护原则

Keep the two READMEs aligned. Link relatively inside the repository. Put current operator guidance before historical evidence; do not rewrite old records as if they describe today's production. Store credentials, raw articles, database exports and browser sessions outside tracked documentation. Preserve historical specs and generated-asset ownership instead of moving source files merely to make the tree look smaller.

中英文 README 保持同步；仓库内使用相对链接。当前运行指引与历史证据分开，历史记录不冒充现网状态。凭据、原始文章、数据库导出及浏览器会话不得进入版本化文档。保留设计历史与生成资源关系，不为缩小目录而任意移动代码。

## Handoffs and catalog / 交接与完整目录

- [Complete Markdown catalog / 完整文档目录](CATALOG.md)
- [PA → Brain S1 / 第一站](handoffs/pa-brain-s1/README.md)
- [PA Reader / Brain S3 / 第三站](handoffs/pa-brain-s3/README.md)
- [S4 entry conditions / 第四站入口](handoffs/pa-brain-s3/HANDOFF-S4.md)
- [Historical bootstrap README / 历史入口](migration/BOOTSTRAP_README.md)
- [This cleanup audit / 本轮整理审计](audits/2026-09-23-documentation-neat.md)

Run `osstack neat --all --format json` from the repository root, and refresh the catalog when adding documentation. / 在根目录运行 neat；新增文档时同步更新完整目录。

- [Brain 今日阅读 W2/W3：实现、验证与部署门槛](handoffs/brain-reading-loop/README.md)

- [Compass P0/P1 candidate: rollout and open gates / 开发候选、上线门槛与未闭合项](handoffs/compass-pa/P0-P1-ROLLOUT.md)

- [Production release outcome and remaining gates / 生产发布结果与剩余启用条件](deployments/2026-09-24-production-release.md)
- [P0/P1 production readiness and encrypted restore / 生产就绪与加密恢复验证](deployments/2026-09-24-p0-p1-production-readiness.md)

- [Pinned production migration executor / 固定版本生产迁移执行器](deployments/2026-09-24-release-runner.md)
