# Documentation / 文档索引

[English project README](../README.md) · [中文项目说明](../README.zh-CN.md) · [Complete catalog / 完整目录](CATALOG.md)

## Start here / 阅读入口

| Goal / 目的 | Entry / 入口 |
| --- | --- |
| Run locally / 本地启动 | [English](../README.md#local-development) / [中文](../README.zh-CN.md#本地开发) |
| Understand the product / 理解产品 | [Product and architecture / 产品与架构](osborn-pa-cloud/README.md) |
| Operate the service / 运维 | [Runbook / 运维手册](osborn-pa-cloud/13_RUNBOOK.md) |
| Authentication / 认证 | [Multi-tenant auth / 多租户认证](osborn-pa-cloud/37_MULTI_TENANT_AUTH.md) |
| Knowledge pipeline / 知识流水线 | [Engineering / 工程说明](../apps/web/docs/knowledge-pipeline/ENGINEERING.md) |
| Generated contracts / 生成契约 | [Generated assets / 产物规则](architecture/GENERATED_ASSETS.md) |
| PA → Brain ingestion / 采集交接 | [S1 handoff / 第一站](handoffs/pa-brain-s1/README.md) |
| Reader and feedback / 阅读与反馈 | [S3 handoff / 第三站](handoffs/pa-brain-s3/README.md) |
| Next Alpha step / 下一站 Alpha | [S4 handoff / 第四站入口](handoffs/pa-brain-s3/HANDOFF-S4.md) |
| Repository workflow / 仓库工作流 | [Developer workflow / 开发工作流](migration/DEVELOPER_WORKFLOW.md) |
| osstack runtime / 迭代运行时 | [Loop guide / 循环指南](LOOP.md) |

## Document roles / 文档职责

- `osborn-pa-cloud/`: product specifications, architecture decisions and runbooks / 产品规格、架构决策与运维手册。Read individual status and dates; a design is not proof of deployment / 以各文档状态和日期为准，设计不等于已经上线。
- `handoffs/`: stage-specific contracts and verification evidence / 分站契约与验收证据。S3 local synthetic verification does not imply a completed Alpha production integration / S3 本地合成验证不代表 Alpha 生产集成完成。
- `architecture/`: generated artifact rules / 生成产物规则。
- `design/`: design inputs and UI verification / 设计输入与界面验证。
- `migration/`: migration history and governance tooling / 迁移历史与治理工具。Historical machine paths are context, not portable setup commands / 历史机器路径不应作为当前安装命令。
- `superpowers/`, `agent-handoffs/`, `audits/`, `reviews/`: dated plans, session handoffs and review records / 带日期的计划、会话交接与审计记录。Retain as evidence; check against current source / 保留为证据，实施前对照当前源码。

## Maintenance / 维护约定

Keep root English and Chinese READMEs aligned. Use repository-relative links in maintained entrypoints. Add new documents to the appropriate directory and refresh [the catalog](CATALOG.md). Preserve dated evidence and avoid moving files with downstream consumers without updating their references.

根目录中英文 README 应同步更新；维护中的入口使用仓库相对链接。新增文档放入对应目录并更新[完整目录](CATALOG.md)。保留历史证据；移动交接文件前需同步更新下游引用。

Run `osstack neat --all --format json` from the repository root. It checks recognized knowledge surfaces, not feature correctness or every Markdown link. See [this cleanup report](audits/2026-09-23-documentation-neat.md) for scope and remaining warnings.

在根目录运行上述命令。neat 检查其识别的知识载体，并不证明业务功能正确，也不替代 Markdown 链接检查。本轮范围及遗留项见[整理报告](audits/2026-09-23-documentation-neat.md)。
