# Monorepo Bootstrap Status

版本：v1  
日期：2026-04-04  
状态：目标工作区已建立

## 已完成

- 创建目标 monorepo 根目录 `osborn-pa/`
- 创建 `apps/ packages/ docs/ archive/ scripts/` 目录骨架
- 创建 root `package.json` workspace 配置
- 创建迁移映射文档
- 创建无破坏性同步脚本
- 已将 legacy `packages/domain` 同步到 `osborn-pa/packages/domain`
- 已将 legacy `packages/sdk` 同步到 `osborn-pa/packages/sdk`
- 已将 legacy `tidecalendar-web` 同步到 `osborn-pa/apps/web` 并通过测试
- 已将 legacy `tidecalendar-bot` 同步到 `osborn-pa/apps/bot-telegram` 并通过测试
- `apps/web` 已切换到 workspace package 依赖：`@osborn-pa/domain`、`@osborn-pa/sdk`
- `packages/prompt-kit` 已正式承载 shared prompt/rules/health assets，并由 `apps/web` 通过 workspace 依赖使用
- root workspace 已具备统一命令入口：`bootstrap:status`、`test:web`、`test:bot`、`sync:*`
- root 已提供 `status:workspace`，用于输出当前工作区的简明健康摘要
- root 已提供 `report:workspace`，用于生成可留档的工作区状态快照
- root 已提供 `check:workspace-report`，用于只读检查状态快照是否与当前工作区一致
- `status:workspace` / `report:workspace` 现在会显式覆盖 GitHub Actions workflow 健康度
- root 已提供 `doctor:workspace`，用于串行执行状态查看、报告生成与工作区校验
- root 已提供 `ci:governance` / `ci:workspace` / `ci:all`，用于 CI 场景下的只读分层校验
- GitHub Actions workflow 已添加到 `.github/workflows/monorepo-health.yml`
- `apps/clipper-chrome` 已使用独立 contract 模块封装 knowledge payload，并纳入 root `test:clipper`
- shared packages 已具备独立验证入口：`test:domain`、`test:sdk`、`test:prompt-kit`、`test:shared`
- `packages/domain/generated/contracts.json` 已成为跨语言共享 contract artifact，并由 `apps/bot-telegram` 直接消费
- `apps/clipper-chrome/generated/domain-contracts.js` 已由 root build 生成，并被 Clipper payload builder 直接消费
- `apps/clipper-safari/.../generated/domain-contracts.js` 已由 root build 生成，并被 Safari extension popup 直接消费
- Chrome / Safari 两端的 `knowledge-contract.js` 也已改为由 root build 统一生成，避免双份手工维护
- Chrome / Safari 两端的 `popup.js` 与 `popup.html` 也已统一进入 generated artifact 流程，仅保留 channel 参数差异
- Chrome / Safari 两端的 `content.js` 与 `manifest.json` 也已统一进入 generated artifact 流程
- `build:contracts` 现在支持 `check` 模式，可在不改写文件的情况下验证 generated artifact 是否已漂移
- root 已提供 `verify:generated` 聚合入口，用于统一校验 generated contract / clipper artifacts
- `bootstrap:status` 现在会同时检查关键 generated artifact 是否存在
- `bootstrap:status` 现在也会检查 workflow 文件、workflow guard 脚本和 CI baseline 文档是否存在
- `bootstrap:status` 现在支持 `--json` 输出，便于其他治理脚本消费结构化结果
- `sync-legacy-into-monorepo.sh` 在 `packages|bot|clipper|all` 模式下会自动刷新 generated artifact
- `sync:packages` / `sync:web` / `sync:bot` / `sync:clipper` / `sync:all` 现在默认受保护，避免覆盖 target-only monorepo 适配层
- root 已提供 `sync:safe` 与 `refresh:workspace`，形成推荐的安全刷新工作流
- root 已提供 `test:sync-policy`，用于回归验证 sync 保护策略没有被放松
- root 已提供 `test:workspace-tools`，用于回归验证状态/报告脚本没有漂移
- root 已提供 `test:workflow-integrity`，用于回归验证 GitHub Actions workflow 没有偏离实际 `ci:*` 入口
- root 已提供 `test:bootstrap-status`，用于回归验证 bootstrap 基础设施清单没有漂移
- root 已提供 `test:doctor-workspace`，用于回归验证一键体检入口没有漂移
- root 已提供 `test:workspace-readonly`，用于回归验证只读状态链没有漂移
- root 已提供 `test:script-integrity`，用于回归验证 root 脚本拓扑没有漂移
- root 已提供 `test:governance`，用于聚合运行治理层相关回归测试
- root 已提供 `build:contracts`，且 `test:bot` 会在测试前自动刷新 shared artifact
- `scripts/test-bot.sh` 现在支持 `apps/bot-telegram/.venv`、legacy `.venv` 和 `python3` 三层 Python 解析

## 当前原则

- 不直接在这一步移动 legacy 目录
- 先建立目标结构，再按模块做受控同步
- Web 与共享包优先，其次是 Bot，再其次是 Clipper 与 Safari shell

## 下一步顺序

1. 将 `packages/domain` 从 legacy 位置同步到 `osborn-pa/packages/domain`
2. 将 `packages/sdk` 从 legacy 位置同步到 `osborn-pa/packages/sdk`
3. 将 Clipper / Safari / archive 资产按映射表同步
4. 继续减少 Bot / Clipper 中的本地 contract 镜像，优先消费 generated artifact
5. 将 `apps/bot-telegram` 与 Clipper 逐步切到正式 workspace package 依赖
6. 决定何时将 `osborn-pa/` 升级为主开发根目录

## 风险控制

- 所有同步先走 `rsync --delete` 到目标壳，不修改 legacy 源
- 在目标壳内完成后续 import/path/workspace 适配
- 验证通过后，再决定是否切换主开发根目录
- 目标工作区默认不保留 legacy `.env*` 文件，只保留 `.env.example`

## 当前验证结果

### apps/web

- 工作区：`/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/web`
- 命令：`npm test`
- 结果：`21 files / 167 tests passed`
- 备注：当前已通过 workspace 包 `@osborn-pa/domain`、`@osborn-pa/sdk`、`@osborn-pa/prompt-kit`

### apps/bot-telegram

- 工作区：`/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/bot-telegram`
- 命令：`npm run test:bot`
- 结果：`21 passed`
- 备注：测试前会自动生成并刷新 `packages/domain/generated/contracts.json`

### root commands

- `npm run bootstrap:status`：通过
- `npm run status:workspace`：通过
- `npm run report:workspace`：通过
- `npm run check:workspace-report`：通过
- `npm run doctor:workspace`：通过
- `npm run ci:governance`：通过
- `npm run ci:workspace`：通过
- `npm run ci:all`：通过
- `npm run test:shared`：通过
- `npm run test:web`：通过
- `npm run test:bot`：通过
- `npm run test:clipper`：通过
- `npm run test:safari-clipper`：通过
- `npm run test:artifact-integrity`：通过
- `npm run test:clipper-integrity`：通过
- `npm run check:contracts`：通过
- `npm run verify:generated`：通过
- `npm run verify:workspace`：通过
- `npm run sync:safe`：通过
- `npm run refresh:workspace`：通过
- `npm run test:sync-policy`：通过
- `npm run test:workspace-tools`：通过
- `npm run test:workflow-integrity`：通过
- `npm run test:bootstrap-status`：通过
- `npm run test:doctor-workspace`：通过
- `npm run test:workspace-readonly`：通过
- `npm run test:script-integrity`：通过
- `npm run test:governance`：通过
- `npm run test:all`：通过
- GitHub Actions workflow 文件：已创建
