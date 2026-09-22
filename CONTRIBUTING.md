# Development guide / 开发指南

## Work from this repository / 以本仓库开发

Use a clean branch or worktree from `origin/main`; keep changes scoped and preserve other people's uncommitted files. Read [AGENTS.md](AGENTS.md). The main repository is `osborn-studio/osborn-pa`; existing directories under `archive/` and migration documents are historical references.

从 `origin/main` 创建独立分支或 worktree。不要重置他人的未提交文件。日常开发不需要历史文档中的个人绝对路径，不运行 legacy `sync:*:force` 作为更新手段。

## Setup and verification / 环境与验证

Use Node 22+ and `npm ci` at the repository root. Copy [the environment template](apps/web/.env.example) only if `.env.local` does not already exist; configure a development database through the [account runbook](docs/osborn-pa-cloud/41_ACCOUNT_SYSTEM_RUNBOOK.md). Never commit credentials.

```bash
npm run dev --workspace human-calendar
npm run ci:workspace
npm run test:web
npm run build --workspace human-calendar
```

For capture changes, run the [delivery tests](apps/web/scripts/test-capture-delivery.mjs) and the [real HTTP/PG harness](apps/web/scripts/test-knowledge-capture-entry-http.mjs). See [integration prerequisites](docs/knowledge-implementation/README.md). PostgreSQL fixtures must stay disposable. A successful local test is not owner/mobile/production acceptance.

On macOS, if an old CLI fixture skips its entrypoint under a symlinked temporary path, run it with a canonical temporary directory (for example `TMPDIR=/private/tmp`). Record the failure and rerun scope; do not relabel an incomplete full run as passing.

## Repository hygiene with osstack / 使用 osstack 整理

```bash
osstack neat check --all --repo . --format json > /tmp/osborn-pa-neat.json
osstack neat fix --from /tmp/osborn-pa-neat.json --json
```

The first command audits supported knowledge surfaces; it is not a dead-code detector or a product correctness test. The second previews supported low-risk fixes. Review changes before applying; manual edits followed by a new check are appropriate for `agent_edit` findings. Some installed versions reject their own report envelope; see the [recorded limitation](docs/maintenance/2026-09-22-neat.md). Do not clear locks, prune worktrees, delete history or rewrite memories just to obtain a clean report.

`neat` 检查知识与说明文档的卫生状态，不证明业务正确，也不替代测试。先查看报告与修复预览；需要人工判断的项整理后重新检查。保留历史记录，勿用删除文件或关闭检查来掩盖问题。

## Change and release boundaries / 修改与发布边界

Keep English and Chinese README content equivalent. Check relative links and documented commands. Follow [generated-asset ownership](docs/architecture/GENERATED_ASSETS.md); generation scripts may rewrite bundles. Legacy migration utilities can overwrite active code and are not the default contribution workflow.

Create a reviewable PR with tests and known limitations. Merge only after required checks pass. Deployment is a separate action: compare against the actual live commit, preserve rollout flags, verify migrations explicitly, and record the candidate, aliases, checks and rollback artifact. `main` may be ahead of production; do not deploy every pending feature to publish one narrow fix.
