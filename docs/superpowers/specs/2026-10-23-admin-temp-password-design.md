# 管理员临时密码 + 首次登录强制改密（W1）设计

日期：2026-10-23 · 分支 `codex/admin-temp-password` · 来源：`docs/superpowers/plans/2026-10-23-osbornpa-improvement-program.md` §3.1

## 1. 现状

- 2026-10-22 两位受邀用户没有走完 `/auth/set-password`，登不进去；管理员只能直接写 `auth.users` 设临时密码。产品里没有"管理员设临时密码"，也没有"登录后必须改密"。
- `inviteUserByEmail` 在发邀请时就创建 `auth.users` 行（触发器 `on_auth_user_profile_invite` 把邀请置为 `created`），此时邮箱**未确认**；没点链接的用户用密码登录会得到 `email_not_confirmed`。
- "已设密码"是用户自己的报告（`/api/invite/accept` → `invite_mark_accepted`），数据库不从 `auth.users` 推断（`20261023100000`）。
- `proxy.js` → `lib/supabase/middleware.js::updateSession` 用 `supabase.auth.getUser()`（向 GoTrue 校验，返回当前 `app_metadata`）做会话刷新与未登录跳转；`/api/*` 视为公开前缀（路由自带鉴权）。
- `/settings/account` 用浏览器端 `supabase.auth.updateUser({password})` 改密。
- 管理员门：`inviteAdminGate`（`ownerAdmin` 窄化为浏览器会话），同源检查 `assertSameOrigin`，服务端 Supabase 客户端 `getServiceSupabase()`。邀请 RPC 全部是 service_role、`p_actor` 经 `access_admin_actor` 校验、包在 P6-a 删除保护 wrapper 后面。
- 邀请表对 service_role 也没有表权限（只能经 RPC），而现有 RPC 都不返回 `created_user_id`。

## 2. 不变量

1. 临时密码**只出现在**（另有一个盐化 SHA-256 指纹存于 `app_metadata.temp_password_check`，仅用于拒绝"原样提交临时密码"，不可反推）：生成它的请求内存、写入 GoTrue 的那一次调用、该请求的 JSON 响应（`Cache-Control: private, no-store`）。不入库、不进日志、不进审计、不进错误响应、不进 URL。
2. 审计行 `invite.temporary_password` 的 payload 只含 `invite_id` 与目标 `user_id`。
3. "已接受"仍是人的报告：管理员发出临时密码这一动作本身就是"该账号现在有可用密码"的报告（管理员代表对方），由 service RPC 在同一事务里置 `accepted` 并写审计；不从 `auth.users` 推断。
4. 标记 `app_metadata.password_change_required`（及指纹）只能由服务端（service_role `auth.admin.updateUserById`）写入；`user_metadata` 用户可自改，所以**不**用它。
5. 带标记的会话改密由**服务端一次写入完成**（新密码 + 清标记在同一次 `updateUserById`），不存在"先改密、再由客户端报告"的两步；因此没有可绕过的"清标记"接口，也没有清除与重新签发之间的竞态（同一次写入，后写者胜；重新签发在后则标记重新为真）。
6. **威胁模型（明确边界）**：强制改密的目的是让**管理员知道的那个密码**尽快失效，不是防御"持有临时密码的人"——任何持有它的人本来就能 `updateUser` 改成自己的密码并接管账号。因此闸门保护的是 Next.js 应用面（页面 + `/api/*` cookie 会话）；不扩展到 Supabase 直连（PostgREST/RPC 如 `issue_api_token`）的逐函数拦截。这一点列入 §7 待 owner 决定。
7. `saved/queued/duplicate` 语义、其它邀请 RPC 的行为不变；不改 Supabase 模板、不发邮件、不替代邀请流程。

## 3. 变更

### 3.1 路由决定

- **管理员动作**：沿用 `POST /api/admin/invite`，新增 `{action:'temporary_password', id}`。理由：同一管理员门、同源检查、同一信任边界登记（路径不变，基线键不变）、`UserInvites` 页面已在调用；独立路由只会复制 `inviteAdminGate` 接线。
- **用户动作**：新路由 `POST /api/account/password`，请求体 `{password}`，由服务端完成改密 + 清标记（§3.5；与计划原文"客户端改密后调清除路由"不同，理由见 §3.5 备选）。

### 3.2 数据库（新迁移 `20261023200000_user_invite_temp_password.sql` + 回滚）

两个 service-only RPC，同 `brain_spend_reconcile` 的做法（`CREATE` 后 `REVOKE`/`GRANT service_role`，再 `account_erase_private.wrap(..., 'user', NULL)`；已装则空操作）：

- `admin_invite_password_begin(p_actor uuid, p_invite uuid) → jsonb`：`access_admin_actor(p_actor)`；邀请不存在 `NOT_FOUND`；`revoked` → `INVITE_REVOKED`；`created_user_id IS NULL`（对方尚无账号，没有可设密码的对象）→ `INVITE_NO_ACCOUNT`；对目标账号 `account_erase_inner.hold`（删除中 → `ACCOUNT_DELETION_PENDING`）；写审计 `invite.temporary_password_started`（`invite_id`、`user_id`；使"GoTrue 已写、`issued` 未写"的部分成功留有痕迹）；返回 `{ok:true, user_id}`。
- `admin_invite_password_issued(p_actor uuid, p_invite uuid) → jsonb`：同样检查后（行锁 `FOR UPDATE`），`status <> 'accepted'` 时置 `accepted`、`accepted_at = now()`（`expired` 也可，账号已存在）；已 `accepted` 保持原 `accepted_at`；写审计 `(p_actor, 'invite.temporary_password', {invite_id, user_id})`；返回与其它 RPC 同形的 `invite` 行（含 `accepted_at`，不含 `created_user_id`）。

两步分开是因为中间要调 GoTrue，**两步之间没有跨系统事务**，部分成功的状态如实列出：(a) GoTrue 已写、`issued` 失败/超时/响应丢失 → 密码与标记已生效，邀请**可能**已置 `accepted`（事务也许已提交而响应丢失）也可能没有，管理员收到 5xx 且**拿不到密码**，重试会生成新密码覆盖（旧值无人持有；`issued` 幂等）；审计里有 `started`，`issued` 行是否存在不确定；(b) 两步之间邀请被撤销 → `issued` 返回 `INVITE_REVOKED`（409）；撤销只清授权，不撤销密码或 Auth 会话，该账号已无任何功能授权，密码仍带强制改密标记；(c) 两步之间账号进入删除 → GoTrue 写失败或 `issued` 返回 `ACCOUNT_DELETION_PENDING`，同样 5xx/409。

### 3.3 `POST /api/admin/invite {action:'temporary_password', id}`

顺序：同源 → 管理员门（非管理员 403、未登录 401）→ 体校验（`id` 必须是 UUID，否则 422）→ `admin_invite_password_begin`（`NOT_FOUND`→404、`INVITE_REVOKED`/`INVITE_NO_ACCOUNT`→409、`ACCOUNT_DELETION_PENDING`→409）→ 目标就是管理员自己 → 409 `SELF_TARGET`（防止把自己锁进强制改密）→ 生成密码 → `sb.auth.admin.updateUserById(userId, {password, email_confirm: true, app_metadata: {password_change_required: true, temp_password_check: '<salt>:<sha256(salt|password)>'}})`（`email_confirm: true`：被邀请但没点链接的账号邮箱未确认，不置真则无法用密码登录；管理员当面/带外交付密码即为对邮箱的担保）→ 失败 502 `TEMP_PASSWORD_FAILED`（无提供方文本）→ 回读 `auth.admin.getUserById`，`app_metadata.temp_password_check` 必须等于刚写入的指纹，否则 409 `TEMP_PASSWORD_SUPERSEDED`；回读报错/超时/抛异常（结果不确定）→ 502 `TEMP_PASSWORD_FAILED`，两种情况都**不**调用 `issued`、不返回密码（并发的另一次签发已覆盖；GoTrue 无比较并交换，所以只能尽力检测，单管理员入口下可接受，记入 §7）→ `admin_invite_password_issued` → 响应 `{ok:true, invite, temporary_password, must_change: true}`。

- 密码：14 位，`node:crypto.randomInt`，字母表去掉易混字符（`0 O o 1 l I`），保证至少含 1 大写、1 小写、1 数字，其余随机，Fisher–Yates 洗牌；约 80 位熵。
- 响应头 `Cache-Control: private, no-store`（`reply` 已有）。路由层不记录请求/响应体；`failure()` 只输出稳定代码。
- 状态码表新增：`INVITE_NO_ACCOUNT: 409`、`SELF_TARGET: 409`、`TEMP_PASSWORD_FAILED: 502`、`TEMP_PASSWORD_SUPERSEDED: 409`。

### 3.4 强制改密闸门（`lib/supabase/middleware.js`）

`getUser()` 返回的 `user.app_metadata.password_change_required === true`（严格 `true`；`false`/缺失/字符串均不触发）时：

- 豁免：`/settings/account`、`/auth/*`、`/login`、`/register`（保持现有登录入口行为）、`/api/account/*`（含 `/api/account/password`），以及 matcher 已排除的静态资源（`_next/*`、`favicon.ico`、`avatars`、`manifest.json`、`clipper`、`sw.js`、`icons` 等不经过 `updateSession`）。登出：代码库中登出走浏览器端 `supabase.auth.signOut()`（客户端直连 Supabase，不经过本站路由），所以无需单独豁免。
- 页面请求 → 302 到 `/settings/account?reason=password_change_required`（带上刷新后的会话 cookie，复用 `redirectWithSessionCookies`）。
- `/api/*` 请求（非 `/api/account/*`）→ 403 JSON `{ok:false, code:'PASSWORD_CHANGE_REQUIRED', error:'请先修改临时密码', redirect_to:'/settings/account?reason=password_change_required'}`，`Cache-Control: private, no-store`（API 前缀原本公开、各自鉴权；带标记的会话不应再借 cookie 调用任何业务 API）。`error` 沿用既有页面（如 `/clip`）展示失败文案的字段，`redirect_to` 供客户端恢复。仅带标记的**有会话用户**受影响：Chrome/Safari 扩展用 `credentials:'omit'` + Bearer、无 cookie 时 `user` 为空，不变；Bearer 与带标记 cookie 同时出现时 cookie 会话先被识别，按带标记处理（只在该账号持有临时密码期间）。已打开的 cookie 页面（如 `/clip`）在签发后保存会看到该文案。
- 未登录路径行为不变；标记读自 `getUser()`（GoTrue 的当前值），所以服务端清除后下一次请求立刻放行，不依赖 JWT 刷新。

### 3.5 `POST /api/account/password`（取代原计划的 `password-changed`）

会话 + 同源，体 `{password}`。**仅在会话用户带标记时可用**；这是带标记用户设新密码的唯一服务端路径（无标记用户继续用客户端 `updateUser`，行为不变）。
流程：`resolveAuthorizedUser`（`source==='session'`）→ 读 JSON，`password` 为字符串且 8–72 字符，否则 422 `INVALID_INPUT`（先校验、后访问外部）→ 用 cookie 会话客户端的 `getUser()`（GoTrue 校验，当前 `app_metadata`；与中间件同源，信任边界门的 harness 里也据此返回"未带标记"）取标记与指纹；标记不为 `true` → 409 `PASSWORD_CHANGE_NOT_REQUIRED` → 提交值的指纹等于 `temp_password_check` → 422 `PASSWORD_UNCHANGED`（不能把临时密码设回自己）→ **一次** `updateUserById(userId, {password, app_metadata:{password_change_required:false}})`（`temp_password_check` 保留不动，无副作用；下一次签发会覆盖它）→ 失败 422 `PASSWORD_REJECTED`（GoTrue 拒绝，如弱密码；无提供方文本）→ **写后再回读**（service 客户端 `auth.admin.getUserById`）：若当前 `temp_password_check` 与提交的密码相符（说明校验与写入之间管理员重新签发了密码，而用户恰好提交了那个新临时密码）→ 立即把 `password_change_required` 写回 `true` 并返回 422 `PASSWORD_UNCHANGED`；回读报错 → 同样尽力写回 `true` 并 502 `PASSWORD_CHANGE_FAILED`。**这一步是检测/尽力恢复，不承担安全保证**：安全性来自临时密码 T 的不可预测——校验与写入相隔毫秒，提交者必须在 T 被签发、交付之前就已把 T 作为"新密码"发出，约 80 位熵下不可行；写后回读覆盖的是其余交错（管理员在窗口内重新签发而用户提交了别的密码——用户的密码覆盖 T 且标记已清，结果是 T 失效，对管理员交付的 T 不可用，由 `TEMP_PASSWORD_SUPERSEDED` 的同类"交付后发现失效"处理，重签即可）。 → `{ok:true}`。密码只在内存里经过，不记录、不回显。

被否的备选：(1) 客户端 `updateUser` 后由路由"清标记"——要么可被直接调用绕过，要么需用 `signInWithPassword` 验证，后者在 GoTrue 里创建真实会话（副作用、可能触发单会话策略、72 字符边界不一致、清除与重新签发竞态）；(2) 对所有用户都改走服务端改密——改变既有重认证行为，范围更大。

### 3.6 页面

- `/settings/account`：加载时从 `getUser()` 取 `app_metadata.password_change_required`；为 `true`（或 URL 带 `reason=password_change_required`）时顶部显示说明横幅，并且改密表单提交走 `POST /api/account/password`（客户端先按 8–72 校验）；成功后 `supabase.auth.refreshSession()`，再 `window.location.assign('/')`。提交路径由**提交时**的 `getUser()`（向 GoTrue 校验的实时值）决定，不看 URL 参数；服务端返回 409 `PASSWORD_CHANGE_NOT_REQUIRED`（另一标签页已完成、或上一次写成功但响应丢失后重试）视为"已完成"：`refreshSession()` 后提示并跳转 `/`。`refreshSession` 失败 → 跳 `/login`（密码已改，用新密码登录）。失败显示稳定文案并可重试。无标记时行为与现在完全一致（`updateUser`）。文案进 `messages/{zh-CN,en}.json`。
- `/settings/users`（`UserInvites.jsx`）：状态为 `created`/`expired`/`accepted` 的行加"设临时密码"按钮（二次确认）；成功后弹层**一次性**展示明文密码 + 复制按钮 + "关闭后无法再次查看"；关闭即从 state 清除；列表刷新为 `accepted`。`pending`（无账号）不显示按钮。新增错误文案。

## 4. 测试（TDD）

- `__tests__/admin-invite.test.js` 增补：临时密码路由——非管理员 403、跨源 403、未登录 401、未知 id 404、已撤销/无账号/自己 409、`id` 非法 422；成功时 `updateUserById` 参数（密码 14 位含大小写数字、`email_confirm:true`、`app_metadata` 标记）、响应含一次性密码、**RPC 参数/审计/日志里没有密码**（对 `rpc` 调用和 `console.*` 间谍断言）、两次调用密码不同、GoTrue 失败 502 且响应无提供方文本、第二步失败不返回密码。
- 新 `__tests__/password-change-gate.test.js`：中间件——标记真/假/缺失/字符串；各豁免路径；页面重定向目标与保留 cookie；`/api/*` 403；未登录行为不变；`/login` 的已登录跳转不被破坏。
- 新 `__tests__/account-password.test.js`：路由——未登录 401、跨源 403、无标记 409、坏体 422（长度边界 7/8/72/73）、等于临时密码 422、GoTrue 拒绝 422、成功时只有一次 `updateUserById` 且同时含新密码与 `password_change_required:false`、响应与日志不含密码。
- 改密路由另测交错（含写后回读失败、写回标记失败：断言 422/502 且响应与日志不含密码）：校验后管理员重新签发、用户提交的恰是新临时密码 → 写回标记 `true` 并 422；写成功但响应丢失后重试得 409 → 页面视为完成；页面测另一标签页已清除标记的路径。
- 中间件另测：`/api/*` 403 体含 `error`/`redirect_to`；Bearer 无 cookie 不受影响；带标记 cookie + Bearer 被拦。
- 签发路由另测：回读报错/抛异常 → 502 且不调 `issued`、不返回密码；回读指纹不符 → 409 且不调 `issued`；`started` 失败不触发 GoTrue；`issued` 失败不返回密码。
- 页面 jsdom：`/settings/account`（带标记：走服务端路由、refreshSession、重定向；失败可重试；横幅；无标记：仍走 `updateUser` 且不调路由）、`/settings/users`（按钮可见性、弹层一次性展示、关闭后消失、确认取消不发请求）。本机 Node 26 无 jsdom `localStorage`，页面若用则在测试里 stub。
- 数据库：`apps/web/scripts/test-user-invite-db.mjs` 增补两个 RPC（形状：service-only + wrapper；begin 的各拒绝码；issued 置 accepted、保持已有 `accepted_at`、审计无密码、非管理员 `ACCESS_ADMIN_REQUIRED`、删除保护；回滚与重装）。该脚本已在 `knowledge-reader.yml`。
- 信任边界：新路由 `/api/account/password` 登记于 `NOTES`；新 RPC 登记于 `rpc-registry.json`；`flock /tmp/pa-trust-gate.lock node apps/web/scripts/test-trust-boundary.mjs --update-baseline`，差异只能是新增且全部 `pass`。

## 5. 不做

- 不对 `pending`（尚无 `auth.users`）的邀请设临时密码（需要代建账号，改变触发器语义；留给 owner 决定，见 §7）。
- 不改邀请邮件/Supabase 模板、不发邮件、不改 `/auth/set-password`。
- 不做临时密码过期（本站 cookie 会话受限于改密流程；若要过期需额外定时任务）。
- 不新增 `profiles` 列；不改 `saved/queued/duplicate`。

## 6. 文件所有权

SQL：`supabase/migrations/20261023200000_user_invite_temp_password.sql`、`supabase/rollbacks/…`。后端：`apps/web/app/api/lib/invite/admin-invite.js`（动作）、新 `apps/web/app/api/lib/invite/temp-password.js`（生成器）、新 `apps/web/app/api/lib/account/forced-password.js` + `apps/web/app/api/account/password/route.js`、`apps/web/lib/supabase/middleware.js`。前端：`apps/web/app/settings/account/page.js`、`apps/web/components/settings/UserInvites.jsx`、`apps/web/messages/{zh-CN,en}.json`。测试与门：上述测试文件、`test-user-invite-db.mjs`、`trust-boundary/{rpc-registry.json,http-cases.mjs,baseline.json}`。文档：`docs/operations/2026-10-20-second-user-invite.md` 状态表补一行。

## 7. 待 owner 决定（写入 PR）

1. 对尚无账号（`pending`）的邀请是否要"代建账号 + 临时密码"。
2. 是否需要临时密码的有效期（现为：直到用户改密为止）。
3. `email_confirm: true` 的取舍（见 §3.3）。
4. 强制改密不拦截 Supabase 直连（如 `issue_api_token`）；是否要在关键 RPC 里读 JWT 的 `app_metadata` 兜底（见不变量 7）。
5. 并发签发只做"回读指纹"尽力检测（GoTrue 无 CAS）。

## 8. 审计记录

（见下，逐轮追加。）

### 第 1 轮（codex gpt-6.1-sol low）：2 个 P1、4 个 P2

| 结论 | 处理 |
|---|---|
| P1 强制改密可经 Supabase 直连（`issue_api_token`）绕过 | 部分接受：明确威胁模型（不变量 7）——闸门保护应用面，不防"持有临时密码的人"（其本可 `updateUser` 接管）；逐 RPC 兜底列入 §7 待 owner 决定。不改 `issue_api_token` 的大函数。 |
| P1 清标记与重新签发竞态 | 采纳：取消"客户端改密 + 清标记"两步，改为服务端 `POST /api/account/password` 一次写入（新密码 + 清标记），见 §3.5。 |
| P2 并发签发两个都"成功" | 部分采纳：写后回读指纹，不符 409 `TEMP_PASSWORD_SUPERSEDED`；GoTrue 无 CAS，剩余窗口记入 §7。 |
| P2 `signInWithPassword` 副作用 | 采纳：不再使用（改为服务端改密）。 |
| P2 72 字符上限与页面不一致 | 采纳：带标记的改密路径页面与路由统一 8–72；GoTrue 拒绝 → `PASSWORD_REJECTED` 可重试。 |
| P2 "第二步失败安全/撤销后密码作废"说法不成立 | 采纳：§3.2 如实列出部分成功状态；新增 `started` 审计；撤销仅清授权。 |

### 第 2 轮：3 个 P2、1 个 P3，全部采纳

| 结论 | 处理 |
|---|---|
| P2 校验指纹与写入之间管理员重新签发，用户恰好提交新临时密码，标记被清 | 写后回读比对当前指纹，相符则写回标记并 422（§3.5）。 |
| P2 URL 参数决定提交路径，响应丢失/跨标签页后持续 409 | 提交时实时 `getUser()` 决定路径；409 `PASSWORD_CHANGE_NOT_REQUIRED` 视为已完成（§3.6）。 |
| P2 API 403 缺少客户端恢复契约（`/clip` 只认 401/`error`） | 403 体加 `error` 与 `redirect_to`；记录扩展用 Bearer 无 cookie 不受影响（§3.4）。 |
| P3 回读失败分支、`issued` 响应丢失措辞 | 采纳（§3.2、§3.3）。 |

### 第 3 轮：1 个 P2（写后补偿不能保证失败关闭，建议按用户串行化）

处理：不采纳串行化（Vercel 无状态函数无法跨两次 HTTP 调用持锁；DB 租约需再加列与 3 个 RPC，收益仅针对不可行的交错）。改为在 §3.5 把安全论证写明：保证来自 T 的不可预测性，写后回读/写回只是检测与尽力恢复，不承担安全保证；并保留回读失败/写回失败的测试（断言返回 5xx/422、不泄露密码）。提交第 4 轮复核该论证。

### 第 4 轮：无 P1/P2

确认第 3 轮的降级论证成立（前提：写后回读、`app_metadata` 按键合并、单次更新语义）。3 条 P3 已吸收：§5 措辞改为"本站 cookie 会话受限于改密流程"；§4 明确补偿写回失败的测试；不变量编号整理。**审计结论：4 轮，最终无 P1/P2。**

## 9. 实现评审记录（`codex review --base origin/main`）

- 第 1 轮：1 个 P2——`/settings/account` 实时 `getUser()` 失败时会落入普通 `updateUser` 路径，可能对带标记账号报"成功"却仍被闸门拦。已修：失败/无用户即停止提交并提示可重试；补测试。
- 第 2 轮：无回归。
