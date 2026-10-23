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
| 4b | Authentication → Emails → Templates → **Reset password** | 链接必须是 `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery` | 对已点过邀请链接（邮箱已确认）的账号"重发"时，PA 从服务端发的是找回密码邮件（迁移 `20261023100000`）；服务端不是 PKCE 流程，默认模板的令牌在 URL 片段里回调读不到。`verifyOtp` 不依赖 PKCE verifier，浏览器发起的"忘记密码"同样可用。 |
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
4. **2026-10-23 之后**：再应用 `20261023100000_user_invite_password_signal.sql`（前置：第 1 步已装，否则报 `USER_INVITE_WRAPPERS_REQUIRED`）。任何时候重放了 `20261020120000`，都必须紧接着再应用 `20261023100000`，否则旧的"哈希即已设密码"实现会被装回去。只读确认：`select proname from pg_proc where oid in ('account_erase_inner.admin_invite_resend(uuid,uuid)'::regprocedure,'account_erase_inner.admin_invite_revoke(uuid,uuid)'::regprocedure,'account_erase_inner.admin_invite_list(uuid)'::regprocedure,'account_erase_inner.invite_mark_accepted(uuid)'::regprocedure) and prosrc like '%encrypted_password%'` 为空；`select account_erase_private.wrapped_pair_ok(f::regprocedure) from unnest(array['public.admin_invite_resend(uuid,uuid)','public.admin_invite_revoke(uuid,uuid)','public.admin_invite_list(uuid)','public.invite_mark_accepted(uuid)']) f` 全为真；同时完成 §1 第 4b 条的模板设置，然后部署应用。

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
2. 设置密码（至少 8 位，两次一致）。成功后页面调用 `POST /api/invite/accept`，邀请状态变为 `accepted`（幂等；只有设密成功后才调用），然后进入应用。**这个上报就是"已设密码"的全部依据**（2026-10-23 起）：`auth.users.encrypted_password` 对每个受邀账号都非空（GoTrue 存的是随机密码），服务端不再据此推断，也不再返回 `PASSWORD_NOT_SET`。上报没送到（关页面、断网）时状态保持 `created`：仍可重发（已确认邮箱的账号收到找回密码邮件，在 `/auth/reset` 设密码后页面同样上报）、也可撤销——**撤销会清空该账号的全部授权**，即使对方其实已经自己设好了密码；需要恢复时在 `/settings/users` 重新授权，不要重新邀请（已存在的账号会被 `INVITE_EMAIL_EXISTS` 拒绝）。确认失败时页面显示可重试的错误、不跳转，按钮只重发确认（密码已设）。
3. 链接无效或已过期：回调跳到 `/login?error=auth_failed`；直接打开 `/auth/set-password` 但没有会话时，页面提示"邀请链接无效或已过期，请联系管理员重新发送"。
4. 之后用邮箱和密码在 `/login` 登录。`/register` 只显示"仅限邀请注册"，不提供注册表单（`SIGNUPS_ENABLED` 未设为 `true` 时中间件放行 `/register` 本身以显示该提示，`/register/*` 子路径仍跳转 `/login`）。

## 5. 重发、撤销、过期

| 状态 | 含义 | 重发 | 撤销 |
|---|---|---|---|
| `pending` | 已记录，账号还没建（通常是邮件没发出去） | 可以：新的 24 小时 | 可以 |
| `created` | 账号已建，还没（上报）设密码 | 可以：先 `inviteUserByEmail`；邮箱已确认时 GoTrue 拒绝再邀请，PA 改发找回密码邮件（响应 `delivery: 'recovery'`，对方在 `/auth/reset` 设密码） | 可以：同时删除该账号的全部 `feature_grant`（账号本身保留）。误撤销后在 `/settings/users` 重新授权，不要重新邀请（已存在的账号会被 `INVITE_EMAIL_EXISTS` 拒绝） |
| `expired` | 过期（列表读取时标记） | 可以：恢复为 `pending` 或 `created` | 可以 |
| `accepted` | 用户在设密码页面设好密码后由页面上报（`/api/invite/accept`） | 拒绝（`INVITE_ACCEPTED`） | 拒绝：移除已接受的账号走账号删除流程 |
| `revoked` | 已撤销 | 拒绝 | 已撤销 |

- **管理员临时密码（W1，迁移 `20261023200000_user_invite_temp_password.sql`；前置：`20261023100000` 已装）**：`/settings/users` 里 `created`/`expired`/`accepted` 的邀请有"设临时密码"（`POST /api/admin/invite {action:'temporary_password', id}`）。服务端生成 14 位一次性密码，写入 GoTrue 并同时置 `email_confirm: true` 与 `app_metadata.password_change_required: true`，随后邀请置为 `accepted`（管理员发出可用密码即为"账号可用"的报告；审计 `invite.temporary_password_started` / `invite.temporary_password`，都不含密码）。**密码只在这一次响应里显示，关闭弹层后无法再看**；丢了就再设一个（新密码覆盖旧的）。对方用它登录后，所有页面和 `/api/*`（`/settings/account`、`/auth/*`、`/api/account/*` 除外）都被拦到 `/settings/account?reason=password_change_required`，在那里设自己的新密码（`POST /api/account/password` 一次写入新密码并清标记）。`pending`（还没有账号）的邀请不能设临时密码，先重发邀请。撤销的邀请不能设。应用面之外（直连 Supabase）不受该闸门限制，见设计 §7。

- **已验证链接但没设密码**：GoTrue 对已确认邮箱的用户拒绝再次邀请；"重发"会自动改发找回密码邮件（需要第 4b 条的模板）。对方也可以自己在 `/login` 点"忘记密码"。
- **事故 2026-10-22**：两位受邀用户点了链接但没走完设密码页面；管理员点"重发"时，`20261020120000` 把 `auth.users.encrypted_password` 非空当作"已设密码"（GoTrue 给每个受邀账号都存一个随机密码哈希），两条邀请被错标为 `accepted` 并返回 `ACCOUNT_ACTIVE`，之后既不能重发也登不进去。临时处置：管理员授权后直接写入临时密码。修复：迁移 `20261023100000_user_invite_password_signal.sql` 去掉所有基于哈希的推断，`accepted` 只来自设密码页面的上报（见 `docs/superpowers/specs/2026-10-23-user-invite-password-signal-design.md`）。
- **事故 2026-10-22 诊断（W2，2026-10-23）**：两位用户 `verifyOtp` 成功（`email_confirmed_at = last_sign_in_at`、`auth.sessions` 有行）但 `updated_at = email_confirmed_at`，说明 `updateUser({password})` 从未成功。按代码追踪（Next 16.3.4、`@supabase/ssr` 0.12.3，读安装版本源码）：
  - 重定向**不会**丢 `Set-Cookie`：Next 的 `app-route/module.js` 在返回响应前调用 `appendMutableCookies`，把 `cookies().set` 修改过的 cookie 作为回退并入任何响应（含单独创建的 `NextResponse.redirect`）。
  - cookie 属性不会隐藏会话：`path=/; SameSite=Lax; HttpOnly=false; Max-Age=400d`，无 `Secure`/`Domain`；大会话按 `.0/.1…` 分块，浏览器客户端按同一规则重组（`__tests__/auth-callback-cookie-handoff.test.js` 用真实服务端/浏览器客户端在 jsdom 复现，小会话与分块会话都能读到；该实验只覆盖序列化兼容，不覆盖真实 HTTP cookie 接受与 proxy）。
  - `proxy.js`（Next 16 的 middleware）对 `/auth/*` 也运行，但 `/auth` 是公开前缀、callback 请求本身无 cookie；设密码页请求时它 `getUser()` 并刷新，不清除有效会话。
  - **结论**：没有证据表明是 cookie 交接缺陷；最可能是用户流程在设密码页未完成（页面已打开但未提交、`updateUser` 失败、或邮件安全扫描器预取链接消耗一次性 token 后用户再次点击等），生产数据无法在这些之间区分，因为当时 callback 成功与页面结果都没有记录。这是判断而非已证事实。
  - **加固（W2 PR）**：callback 把会话 cookie 写在它自己返回的重定向上（不再依赖 Next 隐式合并）并 `Cache-Control: private, no-store`；`type=invite` 成功后重定向 `/auth/set-password?from=invite` 并写 `audit_log: invite.link_verified {via}`（仅 user_id，无令牌/邮箱；复用 `recordAudit`，不新增 RPC/迁移）；设密码页在浏览器端无会话时先问 `GET /api/auth/session`（服务端 `getUser()`），仅 401 才判链接无效（并给"忘记密码"入口），503/网络错误是可重试状态；服务端有会话而浏览器没有时用 `POST /api/auth/set-password` 完成设密码；页面发受校验的事件到 `POST /api/auth/set-password/event`。
  - **下次事故判读表**（`audit_log` 按 `user_id`；**缺少事件只代表"未知"**）：`invite.link_verified` 有 + `invite.page_session_browser` 无 + `invite.page_session_server_only` 有 → 浏览器读不到 cookie（交接问题）；`link_verified` 有 + `page_session_browser` 有 + `page_update_failed {code}` → 设密码失败及原因；`page_session_browser` 有但无 `page_update_*` → 用户在页面放弃；`link_verified` 有但页面事件全无 → 用户没打开页面/页面脚本未跑/遥测请求失败；`link_verified` 多次 → 链接被重复点击（疑似扫描器）。
  - 未改 Supabase 控制台设置（owner 专有）；未发邮件。
- **撤销已建的账号**：账号本身还在，但没有任何功能授权，接受邀请会被拒绝（`INVITE_REVOKED`）。要彻底移除，按 `docs/operations/2026-10-12-account-deletion.md` 删除该账号。
- **账号删除**：`auth_erased` 步骤删除 `auth.users` 时，触发器 `on_auth_user_invite_erased` 删除发往该邮箱的全部邀请行，以及账号创建时关联到它的全部邀请行（`linked_user_id`：创建时给该邮箱的每一行都打上，包括已过期、已撤销的旧邀请），所以用户改过邮箱后删除账号也不会留下旧地址的邀请。删除完成后可以重新邀请同一邮箱（§4.3 的演练）。
- 账号正在删除时，重发和接受都返回 `ACCOUNT_DELETION_PENDING`。

## 6. 验证

- 本地：`node apps/web/scripts/test-user-invite-db.mjs`（本地一次性 PG 17，127.0.0.1:55439）；`cd apps/web && npx vitest run`。
- §4.1 要求在**全新浏览器**里端到端走一遍：邀请 → 邮件 → 设密 → 登录 → 空资料库；再验证 `/register` 显示邀请制提示、登录页没有 OAuth 按钮。
- 信任边界门禁（`test-trust-boundary.mjs`）：5 个邀请 RPC 的 `public.`（service）与 `account_erase_inner.`（internal）两份、两个触发器函数已登记在 `rpc-registry.json`；baseline 只新增 `/api/admin/invite`、`/api/invite/accept` 与这些函数的条目。
- `/api/admin/invite` 的管理员判定走 `ownerAdmin`（`integration-auth.js`，读 `profiles.role`），并只接受浏览器会话：服务端凭据（INTEGRATION_TOKEN、owner_integration）返回 403，因为每个邀请 RPC 都要把发起的管理员记为 `p_actor`。
