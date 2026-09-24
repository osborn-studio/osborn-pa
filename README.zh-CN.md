# OSBORN PA

[English](README.md) | [简体中文](README.zh-CN.md)

OSBORN PA 是连接知识采集、阅读、日历、目标管理和研究交接的个人助理 monorepo。仓库包含 Web 应用、采集客户端、知识 MCP 服务及共享契约。

## 架构

**PA Cloud 是规范知识记录的权威来源；Obsidian 是持久化的本地知识界面。**

- 采集客户端负责采集内容，展示保存、排队和重复状态。
- PA Cloud 负责规范 ID、去重、内容增强、历史记录和同步契约；`/api/knowledge-save` 保持为规范采集入口。
- 本地物化层通过 Markdown 和 frontmatter 保留规范 ID 与来源信息。
- PA Reader 展示 Brain 成果、记录阅读反馈并导出研究候选。S3 交接中的验证基于本地合成样例，不代表生产部署或 Alpha 集成已经完成。

## 仓库结构

| 路径 | 用途 |
| --- | --- |
| `apps/web/` | Next.js 应用：工作台、知识阅读器、日历、目标与 API |
| `apps/bot-telegram/` | Python Telegram 采集客户端 |
| `apps/clipper-chrome/` | Chrome 采集扩展 |
| `apps/clipper-safari/` | Safari 采集扩展与打包 |
| `apps/knowledge-mcp/` | 知识 API 的 MCP 接口 |
| `packages/domain/` | 共享领域契约与生成产物 |
| `packages/sdk/` | 共享 SDK |
| `packages/prompt-kit/` | 共享提示词工具 |
| `packages/life-horizon/` | Life Horizon 领域模块 |
| `docs/` | 产品、架构、运维、迁移与交接文档 |
| `archive/` | 历史原型与镜像 |

## 本地开发

需要 **Node.js 22 或更新版本**及 npm。Telegram 开发还需要 Python 和对应依赖；Safari 打包有独立的平台要求。

```bash
git clone https://github.com/osborn-studio/osborn-pa.git
cd osborn-pa
npm ci
cp apps/web/.env.example apps/web/.env.local
```

如果已有 `.env.local`，跳过复制。使用登录和数据功能前，先配置开发用 Supabase 项目：

- `NEXT_PUBLIC_SUPABASE_URL`、`NEXT_PUBLIC_SUPABASE_ANON_KEY`：浏览器登录配置，需补充到复制后的模板中。
- `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`：服务端数据访问；service-role 密钥只能保留在服务端。
- 其他集成凭据按所启用功能配置。数据库准备和上线前提见[运维手册](docs/osborn-pa-cloud/13_RUNBOOK.md)与[认证设计](docs/osborn-pa-cloud/37_MULTI_TENANT_AUTH.md)。

不要提交 `.env.local` 或凭据。仅复制环境模板并不等于完成数据库配置。

```bash
npm run dev --workspace human-calendar
```

访问 `http://localhost:3000`。Web 应用在 package manifest 中的 workspace 名称是 `human-calendar`。

## 验证命令

在仓库根目录执行：

| 命令 | 用途 |
| --- | --- |
| `npm run test:shared` | 领域契约、SDK 和提示词工具测试 |
| `npm run test:web` | Web 单元与集成测试 |
| `npm run build --workspace human-calendar` | Web 生产构建 |
| `npm run check:contracts` | 只检查生成契约，不重写文件 |
| `npm run build:contracts` | 修改契约源文件后重新生成产物 |
| `npm run ci:all` | 包含采集客户端和治理检查的完整 CI |
| `osstack neat --all --format json` | 文档与指令卫生审计；需要另行安装 osstack CLI |

部分迁移治理检查会读取旧工作区状态。执行旧版同步命令前请阅读[开发工作流](docs/migration/DEVELOPER_WORKFLOW.md)。`sync:*:force` 会覆盖 monorepo 适配，不属于安装步骤。

## 文档入口

从[文档索引](docs/README.md)开始：

- [产品与架构](docs/osborn-pa-cloud/README.md)
- [运维手册](docs/osborn-pa-cloud/13_RUNBOOK.md)
- [知识流水线工程说明](apps/web/docs/knowledge-pipeline/ENGINEERING.md)
- [PA → Brain 第一站交接](docs/handoffs/pa-brain-s1/README.md)
- [PA Reader / Brain 第三站交接](docs/handoffs/pa-brain-s3/README.md)
- [第四站开工条件与待办](docs/handoffs/pa-brain-s3/HANDOFF-S4.md)
- [知识 MCP 配置](apps/knowledge-mcp/README.md)
- [Chrome](apps/clipper-chrome/README.md)与[Safari](apps/clipper-safari/README.md)配置

有日期的计划与审计只描述记录时的版本，不自动代表当前部署状态。贡献规则见 [AGENTS.md](AGENTS.md)。[原始 bootstrap README](docs/migration/BOOTSTRAP_README.md)已保留为历史资料。
