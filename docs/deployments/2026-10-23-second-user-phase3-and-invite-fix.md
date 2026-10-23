# 2026-10-23 第二位用户第 3 阶段与邀请修复：部署证据

本文只记录 2026-10-23 已发生的生产操作与核验结果，不含任何密钥。方案与待办见[改进工程总方案](../superpowers/plans/2026-10-23-osbornpa-improvement-program.md)；运维流程见[第二位用户邀请运维手册](../operations/2026-10-20-second-user-invite.md)。不改旧记录。

## 1. 生产数据库迁移（约 2026-10-23 12:10 UTC）

按下列顺序应用，每个迁移各在一个事务中执行，并在同一事务内写入对应的 `supabase_migrations.schema_migrations` 行：

1. `20261022130000_brain_machine_tenancy`
2. `20261022140000_brain_reading_tenancy`
3. `20261022150000_brain_erase_channel`
4. `20261022160000_brain_spend_reconcile`
5. `20261023100000_user_invite_password_signal`

### 应用后核验

- 已包装的函数对（wrapped pairs）正常：`brain_spend_reconcile`、`admin_invite_resend`、`admin_invite_revoke`、`admin_invite_list`、`invite_mark_accepted`、`brain_policy_access`、`brain_learning_access`。`brain_erase_receipt` 按设计不包装。
- 邀请相关函数的内部实现不再引用 `encrypted_password`。
- 新增 RPC 的授权仅限服务角色（service-only grants）。
- 策略表有 3 行。

## 2. Vercel 生产部署

| 顺序 | 部署 | 内容 |
| --- | --- | --- |
| 1 | `tidecalendar-ms18qo2eh` | PA main `62a0a558`，含 PR #155（费用对账）、#156（策略包管理路由）、#157（邀请修复） |
| 2 | `tidecalendar-qjjq226fg` | 环境变量变更后的重新部署（见 §3） |

操作备忘：`vercel deploy --prod` 在本机可能返回 "Not authorized"，需显式带团队范围：`vercel deploy --prod --yes --scope team_B2Z3dd7qoz7rJQGfLHpR0E8W`（团队 id，非密钥）。

## 3. P3-g 当天已完成项

- 注册两个调度服务主体：
  - 标签 `brain policy control bearer 2026-10`，能力 `policy_control`；
  - 标签 `brain learning evaluator 2026-10`，能力 `evaluate`；
  - 二者 `tenant_scope` = owner + 两位受邀用户。
- 两位受邀用户的 `traffic_class` 设为 `personal`。
- Vercel 环境变量：`BRAIN_READING_ENABLED`、`BRAIN_DAILY_LOOP_ENABLED`、`BRAIN_DAILY_AUTOMATION`、`BRAIN_POLICY_CONTROL_ENABLED` 均设为 `allowlist`；已设置 `BRAIN_LEARNING_PRINCIPAL_ID`。
- `BRAIN_MACHINE_ENABLED` 保持 `owner`，直到 Brain 主机完成 P3-c 上线。

## 4. 邀请事故（2026-10-22）与临时处置

两位受邀用户未能登录；根因记录见邀请运维手册中的[事故 2026-10-22 条目](../operations/2026-10-20-second-user-invite.md)（`encrypted_password` 非空被误判为"已设密码"）。修复为迁移 `20261023100000_user_invite_password_signal`（规格：[设计文档](../superpowers/specs/2026-10-23-user-invite-password-signal-design.md)）。临时处置：管理员授权后直接为两人设置临时密码；产品内的临时密码与强制改密流程见方案 W1，尚未交付。

## 5. 仍未完成 / 待 owner 处理

见方案 §4：

1. Supabase Authentication → Emails → Templates → Reset password 改为 `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery`。
2. W10：`ima-to-obsidian` 远端仓库归属待定。
3. P2-d：两位同事的 IMA profile、凭据、台账与 launchd（需在 Mac 上操作）。
4. Brain 主机 P3-c 上线中的两处不可逆确认：`brain-seal-migrate switch/destroy`、删除 `BRAIN_MACHINE_WORKER_TOKEN`。
5. 账本数据库 `postgres-nujo9j7v` 于 2026-11-25 到期，不自动续费。
6. Chrome Web Store 审核进度（仅控制台可见）。
