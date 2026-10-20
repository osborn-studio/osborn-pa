# 第二位用户邀请运维手册（第 1 阶段 §4.1）

依据：设计 `docs/superpowers/specs/2026-10-09-second-user-design.md` §4.1（邀请流程）、§3.1（feature_grant 目录）、§9（owner 决定）；迁移 `supabase/migrations/20261020120000_user_invite.sql`（回滚 `supabase/rollbacks/20261020120000_user_invite.sql`）；数据库门禁 `apps/web/scripts/test-user-invite-db.mjs`。

公开注册保持关闭。账号只能由管理员（`profiles.role = 'admin'`，即 A）发邀请创建。

## 1. 部署前：Supabase 控制台需要 owner 核对的设置

本次改动**没有**修改任何控制台设置。下列各项由 owner 在 OSBORN PA 的 Supabase 项目里逐项核对（先在预览环境走通一次）：

| # | 位置（Dashboard） | 应为 | 为什么 |
|---|---|---|---|
| 1 | Authentication → Sign In / Providers → **Allow new users to sign up** | **关闭**（`disable_signup = true`） | §4.1：注册保持关闭。邀请走 service role 的 Admin API，不依赖公开注册；在预览环境确认"关闭注册时邀请仍能发出"。 |
| 2 | Authentication → Sign In / Providers → **Email** | 开启（邮箱 + 密码登录） | 被邀请人用邮箱和密码登录。 |
| 3 | Authentication → Emails → **SMTP Settings** | 已配置自定义 SMTP（发件人、域名验证、发送频率上限） | 内置 SMTP 只能发给项目成员且限流严格，邀请邮件会发不出去。 |
| 4 | Authentication → Emails → Templates → **Invite user** | 链接必须是 `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=invite` | 服务端邀请不是 PKCE 流程。默认模板的 `{{ .ConfirmationURL }}` 会把令牌放在 URL 片段里，服务端回调读不到。`RedirectTo` 已经是 `https://<站点>/auth/callback?next=%2Fauth%2Fset-password`，所以后面接 `&`。 |
| 5 | Authentication → URL Configuration → **Site URL** | 生产站点 origin | 跳转地址不在允许名单里时，GoTrue 会退回到 Site URL。 |
| 6 | Authentication → URL Configuration → **Redirect URLs** | 包含 `https://<生产域名>/auth/callback**`，以及每个要测试的预览 origin 的同一路径 | 否则 `redirectTo` 会被丢弃，链接会落到站点根路径。 |
| 7 | Authentication → Emails（或 Providers → Email）→ **Email OTP Expiration** | `86400` 秒（24 小时） | 与 `user_invite.expires_at` 的 24 小时一致；链接在两边同时过期。 |
| 8 | Authentication → Sign In / Providers → **Minimum password length** | ≥ 8 | `/auth/set-password` 在本地也要求 8 位。 |
| 9 | 第三方 OAuth Providers | 不需要改动 | 应用只在 `OAUTH_PROVIDERS_ENABLED=true` 时显示 OAuth 按钮（见 §5）。 |

Vercel 环境变量（只核对，不打印值）：`SIGNUPS_ENABLED` 不设或为 `false`；`OAUTH_PROVIDERS_ENABLED` 不设；`SUPABASE_SERVICE_ROLE_KEY`、`OWNER_USER_ID` 已存在。

## 2. 部署顺序

1. 应用迁移 `20261020120000_user_invite.sql`（单事务，流程同其他迁移）。前置条件是 P0-a（`access_model`、`user_spend`）和 P6-a（`account_deletion`）都已应用，否则迁移报 `USER_INVITE_PREREQUISITES_MISSING` 并回滚。
2. 只读确认：`select count(*) from account_erase_private.wrapped where public_fn::text like '%invite%'` 为 5；`auth.users` 上有 `on_auth_user_profile_invite` 与 `on_auth_user_invite_erased` 两个新触发器，`on_auth_user_profile_created` 不变；`public.user_invite` 为空。
3. 部署应用。

## 3. 发邀请

1. A 登录后打开 **设置 → 账号与安全 → 邀请与账号**（`/settings/users`，只有 owner 能看到）。
2. 填被邀请人邮箱。功能勾选默认是 §9 的第 1 阶段集合：`knowledge_reader`、`knowledge_capture`、`semantic_search`、`article_quality`。不要勾选翻译、摘要、Brain、IMA（§9 不开通）。
3. 点"发送邀请"。服务端依次：
   - `admin_invite_create`：写 `user_invite(pending)`，24 小时过期。同一邮箱已有有效邀请（`INVITE_EXISTS`）或已有账号（`INVITE_EMAIL_EXISTS`）时拒绝。
   - Supabase Admin `inviteUserByEmail(email, { redirectTo: <origin>/auth/callback?next=/auth/set-password })`。GoTrue 立即插入 `auth.users`，触发器随即写入 `feature_grant`（`granted_by` 为 A）和 §9 限额（`llm_text` 每日 2 元、`embedding` 每日 1 元、`brain_analysis` 累计 50 元），邀请状态变为 `created`。授权写入失败时触发器报错，账号不会创建，邀请保持 `pending`。
4. 如果页面提示"邀请已记录，但邀请邮件发送失败"：邀请仍是 `pending`。先按 §1 第 3、4 项检查 SMTP 和模板，再点"重发"。

接口：`GET /api/admin/invite`（列表）；`POST /api/admin/invite {email, grants?}`；`POST {action:'resend'|'revoke', id}`。只接受 admin 的浏览器会话和同源请求，返回内容只有邀请行，不含链接或供应商错误原文。

## 4. 被邀请人看到什么

1. 收到邮件，点链接 → `/auth/callback?…&token_hash=…&type=invite` → `verifyOtp` 建立会话 → `/auth/set-password`。
2. 设置密码（至少 8 位，两次一致）。成功后页面调用 `POST /api/invite/accept`，邀请状态变为 `accepted`（幂等；只有设密成功后才调用），然后进入应用。服务端以 `auth.users.encrypted_password` 为准：还没有密码时 RPC 返回 `PASSWORD_NOT_SET`（接口 409），状态保持 `created`，仍可重发或撤销。确认失败时页面显示可重试的错误、不跳转，按钮只重发确认（密码已设）。确认也不依赖浏览器：`admin_invite_list`、重发、撤销都会把"账号已有密码"的已建邀请对账为 `accepted`；对这种邀请，重发和撤销返回 `ACCOUNT_ACTIVE`（接口 409），撤销永远不会删掉已在使用的账号的授权。
3. 链接无效或已过期：回调跳到 `/login?error=auth_failed`；直接打开 `/auth/set-password` 但没有会话时，页面提示"邀请链接无效或已过期，请联系管理员重新发送"。
4. 之后用邮箱和密码在 `/login` 登录。`/register` 只显示"仅限邀请注册"，不提供注册表单（`SIGNUPS_ENABLED` 未设为 `true` 时中间件放行 `/register` 本身以显示该提示，`/register/*` 子路径仍跳转 `/login`）。

## 5. 重发、撤销、过期

| 状态 | 含义 | 重发 | 撤销 |
|---|---|---|---|
| `pending` | 已记录，账号还没建（通常是邮件没发出去） | 可以：新的 24 小时 | 可以 |
| `created` | 账号已建，还没设密码 | 可以：再次调用 `inviteUserByEmail`；账号已有密码时拒绝（`ACCOUNT_ACTIVE`，并记为 `accepted`） | 可以：同时删除该账号的全部 `feature_grant`；账号已有密码时拒绝（`ACCOUNT_ACTIVE`） |
| `expired` | 过期（列表读取时标记） | 可以：恢复为 `pending` 或 `created` | 可以 |
| `accepted` | 已设密码并登录 | 拒绝（`INVITE_ACCEPTED`） | 拒绝：移除已接受的账号走账号删除流程 |
| `revoked` | 已撤销 | 拒绝 | 已撤销 |

- **已验证链接但没设密码、且已过期**：GoTrue 对已确认邮箱的用户拒绝再次邀请，重发会提示邮件发送失败。这时让对方在 `/auth/reset` 用"忘记密码"设置密码。
- **撤销已建的账号**：账号本身还在，但没有任何功能授权，接受邀请会被拒绝（`INVITE_REVOKED`）。要彻底移除，按 `docs/operations/2026-10-12-account-deletion.md` 删除该账号。
- **账号删除**：`auth_erased` 步骤删除 `auth.users` 时，触发器 `on_auth_user_invite_erased` 删除发往该邮箱的全部邀请行，以及账号创建时关联到它的全部邀请行（`linked_user_id`：创建时给该邮箱的每一行都打上，包括已过期、已撤销的旧邀请），所以用户改过邮箱后删除账号也不会留下旧地址的邀请。删除完成后可以重新邀请同一邮箱（§4.3 的演练）。
- 账号正在删除时，重发和接受都返回 `ACCOUNT_DELETION_PENDING`。

## 6. 验证

- 本地：`node apps/web/scripts/test-user-invite-db.mjs`（本地一次性 PG 17，127.0.0.1:55439）；`cd apps/web && npx vitest run`。
- §4.1 要求在**全新浏览器**里端到端走一遍：邀请 → 邮件 → 设密 → 登录 → 空资料库；再验证 `/register` 显示邀请制提示、登录页没有 OAuth 按钮。
- 信任边界门禁（`test-trust-boundary.mjs`）：5 个邀请 RPC 的 `public.`（service）与 `account_erase_inner.`（internal）两份、两个触发器函数已登记在 `rpc-registry.json`；baseline 只新增 `/api/admin/invite`、`/api/invite/accept` 与这些函数的条目。
- `/api/admin/invite` 的管理员判定走 `ownerAdmin`（`integration-auth.js`，读 `profiles.role`），并只接受浏览器会话：服务端凭据（INTEGRATION_TOKEN、owner_integration）返回 403，因为每个邀请 RPC 都要把发起的管理员记为 `p_actor`。
