# 邀请流程："已设密码"信号修正 —— 实施规格

2026-10-23。上位设计：`docs/superpowers/specs/2026-10-09-second-user-design.md` §4.1（accepted 只在 B 设好密码并首次登录时由 `/auth/set-password` 完成后的服务端调用置位）。实现：`supabase/migrations/20261020120000_user_invite.sql`（PR #143–#145，已部署）。

审计：Codex gpt-6-astra medium。r1 → 0 P1 / 4 P2 / 1 P3（找回密码邮件模板契约；找回密码路径不会置 accepted；"重新邀请恢复授权"不成立；未论证服务端密码更新证据；撤销的删除保持没有测试），全部已吸收（标 r1）。r2（规格 + 实现 + 测试）→ 0 P1 / 2 P2 / 2 P3（运维部署顺序未写本迁移且重放旧迁移会装回旧实现；§4 第 2 条仍承诺旧保护；迁移注释仍说重邀可恢复授权；接受未覆盖 NULL/空/非空哈希），全部已吸收：部署顺序第 4 步与只读确认、§4 第 2 条改为自报契约与撤销后果、注释更正、harness 增加重邀被拒与三种哈希状态用例。Codex review（gpt-6.1-sol low）：无回归。

## 0. 事故与现状（2026-10-22，生产）

两位受邀用户点击邀请链接后邮箱已确认、会话已建立，但没有走完 `/auth/set-password`（`auth.users.updated_at = email_confirmed_at`，之后没有任何 `updateUser`）。管理员在 12:49 对两条 `created` 邀请点"重发"：`admin_invite_resend` 发现 `auth.users.encrypted_password <> ''`，把两条邀请**改成 `accepted`** 并返回 `ACCOUNT_ACTIVE`；此后重发被 `INVITE_ACCEPTED` 拒绝，用户用邮箱 + 密码也登不进去（他们从未设过密码）。临时处置：管理员授权后直接写入临时密码。

根因：**GoTrue 给受邀账号（`inviteUserByEmail`）存的是一个随机密码的 bcrypt 哈希**（已用 `crypt('', hash) <> hash` 证实不是空密码），所以"哈希非空"不能区分"设过密码"和"只点过链接"。`20261020120000` 在四处依赖这个错误信号：

| 位置 | 行为 | 后果 |
|---|---|---|
| `admin_invite_resend` `:181-186` | 哈希非空 → 置 `accepted`、`ACCOUNT_ACTIVE` | 点过链接就永远不能重发 |
| `admin_invite_revoke` `:220-225` | 同上 | 不能撤销一个从未设密码的账号的授权 |
| `admin_invite_list` `:249-257` | 列表读取时把 `created/expired` 且哈希非空的行批量改 `accepted` | 打开管理页就把所有点过链接的邀请标成已接受 |
| `invite_mark_accepted` `:281-283` | 哈希为空 → `PASSWORD_NOT_SET` | 永远不会触发（哈希总是非空），是死代码 |

`auth.users` 里没有"用户自己设过密码"的可靠字段（`updated_at` 会被 `verifyOtp` 等一并推进）。

## 1. 不变量

- **I1 `accepted` 是用户本人的回报**（r1 P2-4 重新定义）：路径是 `/auth/set-password` **或** `/auth/reset?stage=set`（r1 P2-2）在 `updateUser({password})` 成功后调用 `POST /api/invite/accept` → `invite_mark_accepted(p_user)`（会话用户）。它是"自报已设密码"，不是服务端证据：GoTrue 的 `user_updated_password` 审计动作只进 `auth.audit_log_entries`，生产该表为 0 行（2026-10-23 核实，Supabase 托管实例不保留），没有可依赖的服务端信号。一个用带链接会话直接 POST 的受邀者只会把**自己的**邀请标成 accepted（后果：不能再重发，自己承担），不影响他人。服务端不再从 `auth.users` 推断。
- **I2 `created` 永远可重发、可撤销**：管理员对 `created` 邀请的重发/撤销不再被 `ACCOUNT_ACTIVE` 拒绝；撤销沿用原语义（账号保留、清空 `feature_grant`）。误撤销一个已经自设密码但没上报 accept 的账号是管理员决定；恢复授权走 `/settings/users` 的授权管理（`admin_grant_feature`），**不是**重新邀请（r1 P2-3：`admin_invite_create` 对任何已存在的账号返回 `INVITE_EMAIL_EXISTS`，该分支不变）。撤销时对目标账号的删除保持 `account_erase_inner.hold(created_user_id)` 必须保留并由测试覆盖（r1 P3）。
- **I3 重发对已确认邮箱的账号用找回密码链接**：GoTrue 拒绝对已确认邮箱再次 `inviteUserByEmail`。PA 对 `created` 邀请先尝试 `inviteUserByEmail`，失败则 `resetPasswordForEmail(email, {redirectTo: /auth/callback?next=/auth/reset?stage=set})`；响应 `delivery: 'invite' | 'recovery'`。`pending` 邀请只走 `inviteUserByEmail`。**模板契约**（r1 P2-1）：服务端（service role 客户端）发起的找回密码邮件不是 PKCE，默认模板的 `{{ .ConfirmationURL }}` 把令牌放在 URL 片段里，`/auth/callback` 读不到；运维清单新增第 4b 条：**Reset password** 模板链接必须是 `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery`（`verifyOtp` 不依赖 PKCE verifier，浏览器发起的找回密码同样可用）。回调对 `type=recovery` 按 `next` 跳转（`callback/route.js`），`next=/auth/reset?stage=set` 通过 `safeNextPath`。`/auth/reset?stage=set` 设完密码后调用 `/api/invite/accept`（I1）。
- **I4 不删不改历史**：已经被错误"对账"为 `accepted` 的行不回滚（生产两条已由管理员直接设密码处理）；`audit_log` 的 `invite.accepted/reconciled:true` 行保留。
- **I5 接口不变**：`PASSWORD_NOT_SET`、`ACCOUNT_ACTIVE` 两个码从 SQL 消失；路由层保留对它们的映射不会被触发，予以删除，响应形状其余不变。

## 2. 变更

### 2.1 迁移 `supabase/migrations/20261023100000_user_invite_password_signal.sql`（+ rollback）

前置：五个 `account_erase_inner.admin_invite_* / invite_mark_accepted` 都已存在（即 `20261020120000` 已装并包装），否则 `USER_INVITE_WRAPPERS_REQUIRED`。只 `CREATE OR REPLACE` **内层**四个函数（包装器不动，`wrapped_pair_ok` 保持为真）：

- `admin_invite_resend`：删除哈希分支；其余不变（`accepted`→`INVITE_ACCEPTED`，`revoked`→`INVITE_REVOKED`，删除保持，`INVITE_EMAIL_EXISTS`，24 小时续期，审计 `invite.resent`）。返回的 `invite` 对象多一个 `account_exists boolean`（= `created_user_id IS NOT NULL`），供路由选投递方式。
- `admin_invite_revoke`：删除哈希分支（"安全网"）；`hold(created_user_id)` 与清空授权保持不变。
- `admin_invite_list`：删除对账 CTE；过期标记不变。
- `invite_mark_accepted`：删除 `PASSWORD_NOT_SET` 分支。

幂等：重复应用只是再次 `CREATE OR REPLACE`。**注意**：`20261020120000` 再次应用会把旧实现装回去（它的"implementations refreshed"分支）；生产不会重放旧迁移，但 harness 的"重放旧迁移"步骤之后必须再应用本迁移（§3.2）。rollback：把 `20261020120000` 的四个原实现装回 `account_erase_inner`。

### 2.2 路由 `apps/web/app/api/lib/invite/admin-invite.js`

`sendInvite(sb, request, invite)`：`invite.account_exists` 为真时，先 `inviteUserByEmail`，失败再 `resetPasswordForEmail(email, {redirectTo: authCallbackUrl(origin, '/auth/reset?stage=set')})`；两者都失败 → 502 `INVITE_EMAIL_FAILED`。成功响应 `{ok:true, invite, delivery}`，`invite` 不含 `account_exists`、不含任何链接或提供方文本。`REFUSAL_STATUS` 删掉 `ACCOUNT_ACTIVE`。`apps/web/app/api/lib/invite/accept.js` 删掉 `PASSWORD_NOT_SET` 映射与注释。`apps/web/app/auth/reset/page.js`（stage=set）：`updateUser` 成功后 `fetch('/api/invite/accept')`（尽力而为，失败不影响改密结果）。

### 2.3 文档

`docs/operations/2026-10-20-second-user-invite.md`：清单新增第 4b 条（Reset password 模板）；状态表 `created` 行改为"重发：可以（已确认邮箱的账号收到的是找回密码链接）；撤销：可以"；删除 `ACCOUNT_ACTIVE` 的说法；增加事故说明（2026-10-22，根因与修复迁移号）。

## 3. 测试（TDD）

### 3.1 单测
- `apps/web/__tests__/admin-invite.test.js`：`created` 邀请重发 → `inviteUserByEmail` 成功 → `delivery:'invite'`；`inviteUserByEmail` 失败 → `resetPasswordForEmail` 被调且 `redirectTo` 指向 `/auth/callback?next=%2Fauth%2Freset%3Fstage%3Dset` → 200 `delivery:'recovery'`；两者都失败 → 502 不含提供方文本；`pending` 邀请失败不走找回密码；响应不含 `account_exists`。删除 `ACCOUNT_ACTIVE` 用例。
- `apps/web/__tests__/invite-accept.test.js`：`PASSWORD_NOT_SET` 变为未知码 → 503。
- `apps/web/__tests__/auth-reset-accept.test.jsx`：`/auth/reset?stage=set` 改密成功后调用 `/api/invite/accept`（same-origin POST），accept 失败不改变成功提示；改密失败不调用。

### 3.2 DB harness `apps/web/scripts/test-user-invite-db.mjs`
- §1：`created` 邀请在哈希非空时仍可重发、状态仍 `created`、`account_exists:true`；`invite_mark_accepted` 在任何哈希状态下都接受（去掉 `PASSWORD_NOT_SET` 断言）。
- §3："onboarded 安全网"段改写：哈希非空的 `created` 账号可撤销（授权被清空、状态 `revoked`）、可重发（状态仍 `created`、`account_exists:true`）；`admin_invite_list` 不再把它们标成 `accepted`，也不写 `reconciled` 审计行；`invite_mark_accepted` 之后才是 `accepted`。
- 删除保持（r1 P3）：账号在 `user_deletion` 中时，`admin_invite_revoke` 以 `ACCOUNT_DELETION_PENDING` 拒绝，授权与状态不变；在重放旧迁移 + 本迁移、rollback + 再应用之后各断言一次。
- §5：重放 `20261020120000` 后再应用本迁移 → 四个内层实现是新版本（`prosrc` 不含 `ACCOUNT_ACTIVE` / `PASSWORD_NOT_SET`），包装对仍有效；本迁移单独重放幂等；rollback 装回旧实现（`prosrc` 含 `ACCOUNT_ACTIVE`），再应用恢复。
- 信任边界 `node apps/web/scripts/test-trust-boundary.mjs`：无新路由/RPC，期望零 diff。

## 4. 不做

- 不新增"密码已设"列或 `auth.users` 触发器（GoTrue 的 `updateUser` 对 `auth.users` 的 UPDATE 无法与其他更新区分）。
- 不改 `/auth/set-password` 页面；两位用户为何没走完该页面另行用测试邮箱验证（会发真实邮件，需管理员同意）。
- 不回填生产里两条被误标的行。

## 5. 文件所有权

`supabase/migrations/20261023100000_user_invite_password_signal.sql`、`supabase/rollbacks/20261023100000_user_invite_password_signal.sql`、`apps/web/app/api/lib/invite/{admin-invite,accept}.js`、`apps/web/__tests__/{admin-invite,invite-accept}.test.js`、`apps/web/scripts/test-user-invite-db.mjs`、`docs/operations/2026-10-20-second-user-invite.md`。
