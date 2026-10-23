# OSBORN PA

[English](README.md) · [文档导航](docs/README.md) · [开发指南](CONTRIBUTING.md) · [访问网站](https://www.osbornpa.com)

OSBORN PA 是连接个人规划、日历、任务看板与知识库的个人智能助理。知识流程围绕内容剪藏、PA Cloud 规范入库、文章质量评分、精读，以及 Obsidian Markdown 持久化展开。

**PA Cloud 是规范记忆的权威层；Obsidian 是持久、可读的本地知识界面。** 剪藏客户端保持轻量，身份、去重和处理合同由云端负责。

## 仓库包含什么

- Web 应用：工作台、日历、要事矩阵、日记，以及 Inbox、今日、明日、本周、下周、本月、下月、今年、终身九个目标看板。
- 知识库：阅读器、文章质量评分、阅读队列、收藏活动和来源策略；具体能力受账号权限与发布开关控制。
- 采集入口：Chrome／Safari 剪藏扩展、Telegram 集成，以及知识 MCP 工作区和共享领域／SDK 包。
- 可靠性基础：规范回执、不可变正文版本、限量任务处理、持久化投递检查点和事件 UUID 校验。

**代码存在不代表生产功能已开启。** 最近核验的[发布快照为 2026-09-22 UTC](docs/releases/2026-09-22-capture-binding.md)，包含 PR #44 的回执整改，但生产 capture-v2 仍关闭。每日 IMA → PA → 评分 → Obsidian 自动化、来源元数据集成、手机渠道完整验收尚未完成。`main` 还包含该生产版本未发布的其他工作。

## 快速开始

需要 Node.js **22+** 和 npm；CI 覆盖 Node 22、24。

```bash
git clone https://github.com/osborn-studio/osborn-pa.git
cd osborn-pa
npm ci
cp -n apps/web/.env.example apps/web/.env.local
# 按下方账号运行手册配置开发用 Supabase 项目。
npm run dev --workspace human-calendar
```

打开 http://localhost:3000。`human-calendar` 是 OSBORN PA Web 应用的 workspace 包名。环境示例只是起点，不是完整生产配置；登录及云端功能需要对应服务、数据库结构与凭据，请按[账号配置手册](docs/osborn-pa-cloud/41_ACCOUNT_SYSTEM_RUNBOOK.md)准备。凭据不得提交 Git；功能开关须通过各自验收后再开启。本地测试不需要生产凭据。

## 多用户状态

当前部署为仅邀请制：owner 加受邀用户，各用户按 user id 完全隔离。

- **仅邀请注册**：由管理员邮件邀请；"已接受"只来自设密码页面的上报，不再由认证表密码哈希推断（见[邀请运维手册](docs/operations/2026-10-20-second-user-invite.md)，含 2026-10-22 事故记录）。
- **按用户的费用上限**：用户没有 `user_spend_limit` 行时，LLM 文本与嵌入调用被拒绝（见[费用准入上线说明](docs/operations/2026-10-11-spend-admission-rollout.md)）。
- **Brain 多租户传输**：机器请求带 `X-PA-Machine-Protocol: 2` 与按主体的租户范围；协议 1 在切换前仅限 owner（见[设计](docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md)）。
- **按用户的阅读循环**：阅读与每日循环对白名单用户运行；Brain 主机完成 P3-c 之前 `BRAIN_MACHINE_ENABLED` 保持 `owner`。

带日期的证据：[2026-10-23 部署记录](docs/deployments/2026-10-23-second-user-phase3-and-invite-fix.md)；执行方案：[改进工程总方案](docs/superpowers/plans/2026-10-23-osbornpa-improvement-program.md)。

## 代码库导航

| 路径 | 职责 |
| --- | --- |
| [apps/web](apps/web) | Next.js 页面、API、本地状态与运维脚本 |
| [apps/clipper-chrome](apps/clipper-chrome/README.md)、[apps/clipper-safari](apps/clipper-safari/README.md) | 浏览器剪藏客户端 |
| [apps/bot-telegram](apps/bot-telegram) | Telegram 集成 |
| [apps/knowledge-mcp](apps/knowledge-mcp/README.md) | 知识 MCP 工作区 |
| [packages](packages) | 领域、Life Horizon、SDK 与 prompt-kit 共享包 |
| [supabase](supabase) | 版本化迁移与数据库合同 |
| [scripts](scripts) | 工作区治理、生成资源及验证工具 |
| [docs](docs/README.md) | 当前文档入口、子系统合同与历史记录 |
| [archive](archive) | 历史原型与镜像，不是默认开发源 |

## 开发验证

```bash
npm run ci:workspace                 # 工作区治理与共享包验证
npm run test:web                     # Web 单元与合同测试
node --test apps/web/scripts/test-ima-import-plan.mjs apps/web/scripts/test-capture-delivery.mjs
npm run build --workspace human-calendar
```

数据库／浏览器集成测试使用 `127.0.0.1:55439` 上的临时 PostgreSQL 17 和 Playwright，参见[知识功能验证入口](docs/knowledge-implementation/README.md)及 [CI 工作流](.github/workflows/knowledge-reader.yml)。不要让测试脚本连接业务数据库。

## 开发约定

先读 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [AGENTS.md](AGENTS.md)。日常开发以本仓库为准；旧源同步命令只供迁移使用，不是日常更新步骤，`:force` 版本可能覆盖当前改动。保留生成资源的来源关系，不覆盖原始 Vault 笔记。方案、测试通过、代码合并与生产发布是不同状态，分别记录。

最新自动化合同见 [IMA 预检](apps/web/docs/ima-import-automation.md)与[持久化投递](apps/web/docs/capture-delivery.md)。后者说明了先部署服务端的顺序、错误分类，以及保留原事件 ID 的旧检查点恢复方法。

## 交接与文档维护

- [PA → Brain 第一站](docs/handoffs/pa-brain-s1/README.md)与 [PA Reader / Brain 第三站](docs/handoffs/pa-brain-s3/README.md)。
- [第四站开工条件](docs/handoffs/pa-brain-s3/HANDOFF-S4.md)：本地合成验证不代表 Alpha 生产集成已经完成。
- [完整文档目录](docs/CATALOG.md)与[历史 bootstrap README](docs/migration/BOOTSTRAP_README.md)。

另行安装 osstack 后，运行 `osstack neat --all --format json` 审计其识别的文档和指令载体。该检查不替代链接检查或业务验证。

阅读推荐 W2/W3 源码交付与上线门槛：[交接](docs/handoffs/brain-reading-loop/README.md)。尚未在生产启用。
