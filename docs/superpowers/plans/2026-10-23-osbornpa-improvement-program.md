# OSBORN PA 改进工程总方案（2026-10-23）

指挥与调度：Claude Fable 5.1（本文作者，负责方案设计、包切分、派工、合并前复核）。开发：Sonnet 5.5 子代理，每包一个独立 worktree，并行。审计与验证：Codex CLI `gpt-6.1-sol`（`model_reasoning_effort="low"`），每包至少"设计审计 → 实现评审"两轮；涉及数据库的包跑真实 PostgreSQL 17 harness，涉及路由的包跑四层信任边界门。

本文是**执行方案**，不是现网状态；每个包的进度以其 PR 与 `docs/deployments/` 的带日期证据为准。

## 0. 基线（2026-10-23 12:40 UTC）

- 生产：PA main `62a0a558`（#155 费用对账、#156 策略包管理路由、#157 邀请修复），迁移到 `20261023100000`，Vercel 部署 `tidecalendar-qjjq226fg`。Brain main `c57cebc`（P3-c #69、CI #70、账本 #68），**主机尚未升级**（另一会话正在做 P3-c 上线）。
- 第二位用户工程：第 0/1/3 阶段代码全部合并；P2-a/b 合并；P2-c 只在本机 `ima-to-obsidian-p2c`（无远端）；P2-d、P3-g 剩余项见 §4。
- 已知债务：本地 Node 26 下 4 个 jsx 测试文件因 `localStorage` 失败（CI Node 22 正常）；`auth.audit_log_entries` 生产为空（无服务端密码更新证据）；两位同事当初没走完设密码页面，原因未查明。

## 1. 工作方式（每个子代理必须遵守）

1. **独立 worktree**：`git -C /Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA worktree add -b codex/<slug> /Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA-<slug> origin/main`，然后 `npm ci --no-audit --no-fund`（Brain 仓用 `bun install --frozen-lockfile`，**禁止 npm**）。不要碰其他 worktree。
2. **先规格后代码**：`docs/superpowers/specs/2026-10-23-<slug>-design.md`（中文，结构：现状 / 不变量 / 变更 / 测试 / 不做 / 文件所有权 / 审计记录）。规格先过 Codex 设计审计：`codex exec --sandbox read-only -c 'model="gpt-6.1-sol"' -c 'model_reasoning_effort="low"' "<审计提示>" < /dev/null`，直到没有 P1/P2（把每轮结论和吸收情况写进规格）。
3. **TDD**：先写失败的测试，再写实现。单测 vitest；数据库行为用 `apps/web/scripts/test-<slug>-db.mjs`（模板 `test-brain-spend-reconcile-db.mjs` / `test-user-invite-db.mjs`，本地 PG17 `127.0.0.1:55439`，运行时 `LC_ALL=en_US.UTF-8 PGUSER=postgres`），并把它加进 `.github/workflows/knowledge-reader.yml`。
4. **信任边界**：新增路由或 RPC 必须登记（`apps/web/scripts/trust-boundary/{rpc-registry.json,http-cases.mjs}`），然后 `flock /tmp/pa-trust-gate.lock node apps/web/scripts/test-trust-boundary.mjs --update-baseline`（门会启动 PostgREST，多个代理必须串行），差异只能是新增且全部 `pass`。
5. **全量 vitest** `npx vitest run`（apps/web）：允许且仅允许上述 4 个已知 jsx 文件失败。
6. **Codex 评审**：`codex review --base origin/main -c 'model="gpt-6.1-sol"' -c 'model_reasoning_effort="low"' < /dev/null`，修到"无回归"。
7. **提交**：显式 `git add <文件>`（永远不用 `git add -A`；插件可能改动 `AGENTS.md`，若出现 `git checkout AGENTS.md`）；`git commit` 单独一个命令、不要和任何带 `-n` 参数的命令串联；提交尾行 `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`；推送后 `gh pr create --repo osborn-studio/osborn-pa --base main`，PR 正文含验证证据、审计记录，尾行 `🤖 Generated with [Claude Code](https://claude.com/claude-code)`。**不要合并**，由 owner 合并。
8. **红线**：不动生产（数据库、Vercel、主机）；不打印、不提交任何密钥；不发邮件；不改 `AGENTS.md` 的守则；`saved/queued/duplicate` 语义不变；不在剪藏端放 vault 路径逻辑。遇到需要 owner 决定的事，写在 PR 正文"待 owner 决定"里，不要猜。

## 2. 工作包

优先级：P0 = 本周必须；P1 = 第二位用户工程收尾；P2 = 产品方向（AGENTS.md）；P3 = 技术债。

| 包 | 仓库 | 内容 | 优先 | 依赖 | 规模 |
|---|---|---|---|---|---|
| W1 管理员临时密码 + 首次登录强制改密 | PA | 见 §3.1 | P0 | 无 | M |
| W2 邀请设密码页面失败诊断与加固 | PA | 见 §3.2 | P0 | 无 | M |
| W3 费用对账"未知预留"告警 | PA | 见 §3.3 | P1 | 无（#155 已合并） | S |
| W4 翻译流/嵌入预留对账 | PA | 见 §3.4 | P1 | W5-D 先行 | M |
| W5 LLM 设置：两级测试、流式即时结算、错误动作文案 | PA | 规格已存在 `2026-10-18-llm-provider-learnings-design.md` §4–§6（C/D/E） | P1 | 无 | M |
| W6 本地测试环境：Node 26 `localStorage` | PA | 见 §3.5 | P3 | 无 | S |
| W7 文档：本周部署证据 + README 对齐 + CATALOG | PA | 见 §3.6 | P1 | 无 | S |
| W8 Brain CLI 打包发布测试 | Brain | 见 §3.7 | P1 | 无 | M |
| W9 P3-c↔P3-d 账本真实集成测试 | Brain | 见 §3.8 | P1 | 无 | M |
| W10 P2-c IMA profiles 发布 | ima-to-obsidian | 本地分支 `codex/ima-profiles` 推到远端并验收 | P1 | **owner 决定远端仓库** | S |
| W11 `/api/knowledge-save` 响应增强（规范 id / 规范路径 / 深链 / 物化状态） | PA | AGENTS.md 优先级 2 | P2 | 规格先行 | L |
| W12 Markdown/frontmatter 统一（save / queue sync / import） | PA | AGENTS.md 优先级 3 | P2 | W11 规格 | L |
| W13 公共剪藏包发布可靠性 | PA | AGENTS.md 优先级 4 | P2 | 无 | M |
| W14 本地物化器 + llm-wiki 兼容 | PA | AGENTS.md 优先级 5 | P2 | W11、W12 | L |
| W15 四仓知识循环 12 包 | 多仓 | `docs/plans/2026-10-04-knowledge-cycle-execution/` | P2 | 05 排程 | XL |
| W16 知识后端任务清单 P01–P42 | PA | `docs/knowledge-implementation/backlog.md` | P2 | 逐票拆分 | XL |

第一波（立即并行）：W1、W2、W3、W5、W6、W7、W8、W9。第二波：W4（W5-D 合并后）、W11/W12/W13（规格先出，Fable 审后派工）。W10、W15、W16 等 owner 决定或规格。

## 3. 包规格摘要（子代理据此写完整规格）

### 3.1 W1 管理员临时密码 + 首次登录强制改密
- 事故背景：2026-10-22 两位受邀用户登不进去，管理员最后只能直接写库设临时密码；产品没有"登录后必须改密"。
- 变更：
  - `POST /api/admin/invite {action:'temporary_password', id}`（或独立路由 `/api/admin/users/temporary-password`）：admin 会话、同源；服务端生成 14 位随机密码，`auth.admin.updateUserById(user, {password, app_metadata:{password_change_required:true}})`，审计 `invite.temporary_password`（不记密码）；响应**一次性**返回明文密码给管理员页面展示（不入库、不进日志）；邀请状态置 `accepted`（已有密码即可登录）。
  - 标记放在 `app_metadata`（JWT 携带，中间件读会话 claims，不查库）。`middleware.js`：claim 为 true 时，除 `/settings/account`、`/auth/*`、`/api/account/password`、静态资源外一律重定向到 `/settings/account?reason=password_change_required`。
  - `/settings/account` 改密成功后调用 `POST /api/account/password-changed`（会话、同源）：服务端 `updateUserById(user, {app_metadata:{password_change_required:false}})` 并让客户端 `refreshSession()`。
  - `/settings/users` 列表加"设临时密码"按钮与一次性展示弹层。
- 测试：路由单测（权限、同源、一次性返回、审计不含密码）、中间件单测（claim 真/假/缺失、豁免路径）、页面 jsdom 测试、信任边界门。
- 不做：不改 Supabase 模板；不发邮件；不替代邀请流程。

### 3.2 W2 邀请设密码页面失败诊断与加固
- 事实：两位用户 `verifyOtp` 成功（有会话行）但 `updated_at = email_confirmed_at`，即从未 `updateUser`。
- 任务：按代码追踪 `/auth/callback`（`createServerClient` 写 cookie）→ 302 `/auth/set-password` → 页面 `getBrowserSupabase().auth.getSession()`；找出会话在浏览器端不可见的可能（cookie 名/域/`SameSite`、`@supabase/ssr` 版本、中间件是否在该路径刷新会话、重定向是否丢 `Set-Cookie`）。用 vitest + jsdom 做可复现实验：模拟回调响应的 `Set-Cookie`，再用浏览器客户端读会话。
- 加固（不论根因）：`/auth/set-password` 在 `getSession()` 为空时先调用服务端 `GET /api/auth/session`（服务端 `getUser()`）再判定；"链接无效"提示里加"用忘记密码"入口；回调对 `type=invite` 成功时追加 `?from=invite` 便于埋点；在 `audit_log` 记 `invite.link_verified`（服务端，含 user_id，不含令牌）以便下次事故有证据。
- 产出：诊断结论写进 `docs/operations/2026-10-20-second-user-invite.md` 事故段；修复 PR。

### 3.3 W3 费用对账"未知预留"告警
- `brain-machine-health` cron 第三段：对每个有 `brain_machine` 授权的用户调用 `brain_spend_reconcile_users` 列表中的用户 `brain_spend_reconcile`，若 `unknown > 0 && unknown_oldest_hours ≥ 48` 则向该用户自己的 Telegram 绑定发一条"有 N 笔 Brain 分析费用预留超过 48 小时未结清"的提示（owner 绑定回退规则同现有），日志只含计数。不改对账语义。
- 测试：路由单测扩展；`assessSpend` 纯函数单测。

### 3.4 W4 翻译流 / 嵌入预留对账
- 现状：`docs/operations/2026-10-11-spend-admission-rollout.md`："Streams keep their reservation until a reconciliation pass settles them"，此 pass 不存在。
- 变更：`public.llm_spend_reconcile(p_user)`（删除保持包装）：`llm_private.usage` 有记录 → 按实际结清；流在 `llm_private` 中有"已完成但无 usage"标记 → 保留并计数；超过 7 天无任何记录的 `reserved` → 释放（与 Brain 不同：翻译流没有"未知即花了钱"的语义，需在规格里论证）。cron `/api/llm-spend-reconcile` 每日。
- 依赖：W5-D（流式 usage 当场结算）合并后再定范围。

### 3.5 W6 本地测试环境
- `apps/web/__tests__/setup/llm-config.js` 或新 setup：在 jsdom 环境下若 `globalThis.localStorage` 缺少 `getItem` 则安装内存实现；验证 4 个文件在 Node 26 本地通过，CI 不变。

### 3.6 W7 文档
- `docs/deployments/2026-10-23-second-user-phase3-and-invite-fix.md`：迁移 130000–160000、20261023100000 应用记录，Vercel 部署 id，P3-g 已做项与未做项，事故记录链接；`README.md` / `README.zh-CN.md` 对齐（第二位用户能力、Brain 多租户）；`docs/CATALOG.md` 刷新（`osstack neat --all` 若可用）。

### 3.7 W8 Brain CLI 打包发布测试（Brain 仓）
- `ops/local-console` 的 release 构建产物里，新 CLI（`brain-seal-migrate`、`brain-erase`、`brain-keys`、`brain-watermark`、`brain-policy-console`）能从打包目录运行 `--help` 与一个无副作用子命令；`tests/ops/local-console-install.test.ts` 的依赖哈希钉住保持通过（**只能 bun**）。

### 3.8 W9 P3-c↔P3-d 账本真实集成测试（Brain 仓）
- 用本地 PG17 跑 `ops/deletion-ledger/schema.sql + upgrade-*.sql`，起账本 HTTP 服务（`container-entry.js` 的源码入口），让 `brain-erase` 步骤 3 的 `tombstone_append` / `tombstone_head` 走真实 HTTP + 真实 PG：连续两次擦除、追加成功但响应丢失的重放、`brain-watermark verify`。替换 PR #69 里的"contract + fakes only"。

## 4. 需要 owner 做或决定的事（不派工）

1. Supabase → Authentication → Emails → Templates → **Reset password** 改成 `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery`（邀请重发的找回密码邮件依赖它）。
2. W10：`ima-to-obsidian` 的远端仓库放哪里（GitHub 私有仓名）。
3. P2-d：两位同事的 IMA profile、凭据、台账、launchd（需要在 Mac 上操作，且需要他们的 IMA 凭据）。
4. Brain 主机 P3-c 上线中的两处不可逆确认：`brain-seal-migrate switch/destroy`、删除 `BRAIN_MACHINE_WORKER_TOKEN`。
5. 账本数据库 `postgres-nujo9j7v` 2026-11-25 到期，不自动续费。
6. Chrome Web Store 审核进度（只能在控制台看）。

## 5. 合并与发布节奏

- 每个 PR 独立可合并；Fable 在合并前复核 PR 正文里的证据（harness 计数、门结果、Codex 记录）并跑一次 `gh pr checks`。
- 含迁移的 PR 合并后，按 `pa-prod-migration-apply` 记忆里的流程单事务应用，再 `vercel deploy --prod --yes --scope team_B2Z3dd7qoz7rJQGfLHpR0E8W`；只在 owner 说"部署"后做。
- 证据写进 `docs/deployments/<date>-*.md`，不改旧记录。
