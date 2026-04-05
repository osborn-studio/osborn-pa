# CI Baseline

版本：v1  
日期：2026-04-04

## 目标

这份文档定义 `osborn-pa` 当前推荐的 CI 分层，尽量使用只读校验命令，避免在 CI 中误用会改写 generated artifact 的入口。

GitHub Actions workflow:

- `/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/.github/workflows/monorepo-health.yml`

## 推荐分层

### Governance Layer

```bash
npm run ci:governance
```

包含：

- `npm run bootstrap:status`
- `npm run check:contracts`
- `npm run check:workspace-report`
- `npm run test:sync-policy`
- `npm run test:workspace-readonly`

适用场景：

- 快速确认工作区治理层仍然健康
- 检查 generated artifact 没有漂移
- 检查 sync 保护策略没有被放松
- 检查 GitHub Actions workflow 仍然与本地 `ci:*` 命令链一致

### Workspace Layer

```bash
npm run ci:workspace
```

包含：

- `npm run ci:governance`
- `npm run test:shared`

适用场景：

- 在不触碰 app 级运行测试前，先验证 shared package 与治理层

### Full Layer

```bash
npm run ci:all
```

包含：

- `npm run ci:workspace`
- `npm run test:web`
- `npm run test:bot`
- `npm run test:clipper`
- `npm run test:safari-clipper`

适用场景：

- 完整回归
- 准备把 `osborn-pa` 当成主开发根目录时的主线健康检查

## 与本地命令的区别

- `doctor:workspace` 会生成状态快照文件，更适合本地人工检查
- `ci:*` 命令更偏只读校验，不以生成报告为主要目标
- `build:contracts` 会改写 generated artifact，不建议作为默认 CI 第一步
- `check:contracts` 更适合作为 CI 中的 generated drift guard
- `test:workspace-tools` 会覆盖 report 生成路径，适合本地或全量回归；CI 侧改用 `test:workspace-readonly`

## Bot 测试入口

- `scripts/test-bot.sh` 现在按以下顺序解析 Python：
  - `apps/bot-telegram/.venv/bin/python`
  - legacy `tidecalendar-bot/.venv/bin/python`
  - `python3`
- GitHub Actions 使用标准 Python 3.11 环境，并通过 `python -m pip install pytest -r apps/bot-telegram/requirements.txt` 准备依赖

## Workflow Guard

- `npm run test:workflow-integrity`
- 这项测试会检查 `.github/workflows/monorepo-health.yml` 是否仍然包含：
  - `push` / `pull_request` / `workflow_dispatch`
  - 关键路径监听范围：workflow、package、apps、packages、scripts、docs
  - `actions/checkout@v4`
  - `actions/setup-node@v4`
  - Node 20
  - `actions/setup-python@v5`
  - Python 3.11
  - `npm ci`
  - Bot 依赖安装步骤
  - `ci:governance` / `ci:workspace` / `ci:all`

## 当前建议

- 轻量 CI：`npm run ci:governance`
- 常规 CI：`npm run ci:workspace`
- 完整 CI：`npm run ci:all`
