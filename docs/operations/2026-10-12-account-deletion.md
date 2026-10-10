# 账号删除运维手册（P6-a，PA 部分）

依据：设计 `docs/superpowers/specs/2026-10-09-second-user-design.md` §8 / I7；计划 `docs/superpowers/plans/2026-10-10-second-user-p6a.md`（16 轮 Codex 计划审计）；迁移 `supabase/migrations/20261012100000_account_deletion.sql`。

本手册只覆盖 PA。曾进入 Brain 的账号（有 Brain 作业、阅读账户、bridge 授权，或审计里曾被授予 `brain_*`）会停在 `BRAIN_ERASE_REQUIRED`，等 P6-b（Brain 的 `hold`/`erase`、双份 tombstone）落地后再继续；在那之前该账号保持围栏状态，内容数据一行不删。

## 1. 部署前（生产，只读）

1. `auth.users.banned_until` 为 `timestamptz`、`auth.sessions.user_id` 为 `uuid`、`auth.refresh_tokens.user_id` 为 `character varying`（迁移里的比较与之对应）。
2. `authenticator` 角色当前没有 `pgrst.db_pre_request`（2026-10-10 核对：没有）。若已有，先合并成一个函数再应用迁移。
3. `authenticated` 可写的表全部开启了 RLS（迁移遇到例外会整体回滚并报 `P6A_AUTHENTICATED_WRITABLE_WITHOUT_RLS`）。
4. 应用迁移（单事务，同其他迁移的流程），随后 `NOTIFY pgrst, 'reload config'` 已在迁移内发出；部署应用。
5. 部署后只读确认：`select rolconfig from pg_roles where rolname='authenticator'` 含 `pgrst.db_pre_request=public.account_deletion_request_guard`；`select count(*) from account_erase_private.wrapped` 与本地一致；`public.user_deletion` 为空；A 的功能照常（Reader、剪藏、Telegram、搜索）。

## 2. 执行一次删除

只能删除非 admin 账号；admin（A）不能删除自己，任何 admin 账号都不能被删除。

```bash
node apps/web/scripts/account-erase.mjs --user <uuid> --begin --actor <A 的 uuid>
```

- 需要的环境变量：`SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`、`BRAIN_READING_LEDGER_*`（与生产一致，脚本不打印任何值）。
- `--begin` 只做一次：写 `user_deletion`、撤销全部凭据与授权、删除渠道绑定、吊销设备授权、撤销 JEV 授权、封禁 auth 账号并删除会话、作废作业租约。之后该账号的每条路径都被挡住：直连 PostgREST 得到 410，Next 路由得到 401，service 函数得到 `ACCOUNT_DELETION_PENDING`。
- 之后脚本按顺序推进 `drained → brain_cleared → pa_erased → auth_erased → ledger_tombstoned → completed`。任何一步中断，**重跑同一条命令（不带 `--begin`）** 即从记录的步骤继续。
- `drained` 至少等待 15 分钟（`account_erase_private.settings.drain_floor`），覆盖在 begin 之前已被接纳的请求与模型调用。

### 停止代码

| 代码 | 含义 | 处理 |
|---|---|---|
| `DRAIN_TIMEOUT` | 30 分钟内仍有持租约的作业 | 查 worker 是否卡住，稍后重跑 |
| `BRAIN_ERASE_REQUIRED` | 账号曾进入 Brain | 等 P6-b；账号保持围栏 |
| `LEDGER_UNAVAILABLE` | 删除账本不可达 | 停在 `auth_erased`，账本恢复后重跑（同一 epoch 与 operation_id 重放） |
| `ACCOUNT_ERASE_WORKSPACE_UNSUPPORTED` | 账号有工作区关系 | 本包不处理工作区；先人工解除 |
| `ACCOUNT_ERASE_INCOMPLETE` | 清扫后仍有残留 | 事务已回滚，查 `detail` 中的表名后重跑 |

## 3. Mac 侧（A 手工）

删除该用户的 IMA 暂存目录、连接器状态与评分状态（第 2 阶段接入 IMA 后才存在；路径随第 2 阶段手册给出）。

## 4. 保留什么

`public.user_deletion` 行永久保留：用户 uuid、步骤、时间、账本 epoch、每张表删除的行数，不含任何内容。admin 名下的 `account.erase_begun` 审计行保留 uuid。其他 admin 审计行中指向该用户的标识字段已替换为 `"erased"`，服务主体范围已移除该用户。

## 5. 回滚

`supabase/rollbacks/20261012100000_account_deletion.sql`。只要 `user_deletion` 有任何行就拒绝执行（回滚不能让系统忘记某个账号已被删除或正在删除）。
