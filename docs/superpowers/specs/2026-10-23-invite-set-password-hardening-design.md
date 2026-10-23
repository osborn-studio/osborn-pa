# 邀请设密码页面失败诊断与加固（W2，2026-10-23）

## 1. 现状

事实（生产只读，2026-10-23）：两位受邀用户在 2026-10-22 点了邀请链接；`auth.users.email_confirmed_at = last_sign_in_at`（12:16:41 / 12:19:31 UTC），`auth.sessions` 有同时刻的行，但 `auth.users.updated_at = email_confirmed_at`：`verifyOtp` 成功，`updateUser({password})` 从未成功。`auth.audit_log_entries` 生产为空，所以没有服务端证据能说明用户在页面上看到了什么。

链路：邮件链接 `/auth/callback?next=/auth/set-password&token_hash=…&type=invite` → `apps/web/app/auth/callback/route.js`（`getServerSupabase()`，`cookies().set` 写会话）→ `NextResponse.redirect('/auth/set-password')` → 页面 `getBrowserSupabase().auth.getSession()` 为空即判 `invalid`。请求边界是 `apps/web/proxy.js`（Next 16 把 middleware 改名为 proxy）→ `lib/supabase/middleware.js#updateSession`。

代码追踪结论（Next 16.3.4，`@supabase/ssr` 0.12.3，均读安装版本源码）：

1. `cookies().set` 写入的 cookie **会**随任何响应（含单独创建的 `NextResponse.redirect`）下发：`next/dist/server/route-modules/app-route/module.js` 在返回响应前调用 `appendMutableCookies(headers, requestStore.mutableCookies)`（`spec-extension/adapters/request-cookies.js`），把 store 里被修改的 cookie 作为回退追加到响应头，响应自带的同名 cookie 优先。因此"重定向丢 Set-Cookie"不是根因。
2. `@supabase/ssr` 服务端 cookie 属性：`path=/; SameSite=Lax; HttpOnly=false; Max-Age=400d`，**没有** `Secure`、没有 `Domain`；值默认 `base64-` + base64url，超过约 3180 字符按 `<name>.0/.1…` 分块；浏览器客户端按同一规则读取。无属性不匹配。
3. `verifyOtp` 路径上，`applyServerStorage` 由 `onAuthStateChange` 的 `SIGNED_IN` 回调调用 `setAll`（PKCE code verifier 写入另有直接调用），回调被 auth-js 等待，所以 `verifyOtp` 返回前 cookie 已经交给 `setAll`。
4. `proxy.js` 对 `/auth/*` 也运行（matcher 不排除），`/auth` 是公开前缀；它用请求里的 cookie `getUser()` 并在需要时刷新写回响应，不会清掉有效会话。callback 请求本身没有 cookie，`getUser()` 得 null，直通。
5. 因此：**没有证据表明 cookie 在浏览器端不可见**。本包的 jsdom 实验（§4）只是序列化兼容性证据：真实 `@supabase/ssr` 服务端客户端写出的 `Set-Cookie`，手工写入 jsdom `document.cookie` 后被真实浏览器客户端 `getSession()` 读到；它不覆盖真实 HTTP cookie 接受、重定向与 proxy，所以不能单独排除投递问题，结论靠源码追踪 + 下面的遥测去验证。

最可能根因（诚实结论）：不是 cookie 交接缺陷，而是**零遥测下的用户流程未完成**：页面已加载，但用户没有提交、或 `updateUser` 失败（弱密码 / 网络 / 邮件安全扫描器预取链接把一次性 token 消耗在扫描器一侧后用户又手点了一次）等。生产数据无法在这几者间区分，因为 callback 成功与页面结果都没有记录。本包加固的重点因此是：（a）让会话交接不依赖 Next 的隐式合并；（b）页面有服务端兜底；（c）补上审计证据，让下一次事故可判。

## 2. 不变量

- `/auth/callback` 的重定向目标、`invite-expired` 失败语义不变；`invite` 成功仍固定落地 `/auth/set-password`（新增 `?from=invite` 仅作埋点，页面忽略其值）。
- `saved/queued/duplicate` 等无关语义不变；不改 Supabase 控制台设置；不发邮件。
- 审计里没有令牌、没有邮箱，只有 `user_id`。
- `GET /api/auth/session` 只回 `{ok, user_id?}`，`Cache-Control: private, no-store`；不返回令牌、邮箱、元数据。

## 3. 变更

1. `lib/supabase/server.js` 新增 `createRouteHandlerSupabase(request)`：`createServerClient`，`getAll` 解析请求 `Cookie` 头，`setAll(cookies, headers)` 只**收集**；返回 `{ supabase, applyCookies(response) }`，后者把收集的 cookie 与缓存头（`Cache-Control: private, no-cache, no-store…` 等，来自 `setAll` 第二参数）写到调用方最终返回的响应上（`@supabase/ssr` 文档推荐模式）。`getServerSupabase()` 保持不变。
2. `/auth/callback`：所有分支用 `createRouteHandlerSupabase(request)`，所有返回的重定向（成功与失败）都经 `applyCookies`，并附 `Cache-Control: no-store`。`type=invite` 成功重定向到 `/auth/set-password?from=invite`；对 `type=invite`（以及 `code` 分支且 `next` 为 `/auth/set-password`）成功后调用既有 `recordAudit`（`app/api/lib/audit.js`，服务角色直插 `public.audit_log`，失败吞掉）写 `invite.link_verified`，`payload = {via: 'token_hash'|'code'}`，`user_id` 取 `data.user.id`。**不新增 RPC**：`recordAudit` 已满足（只写 user_id/事件名，失败安全），新增 RPC 需要迁移与生产应用，收益为零。
3. 新路由 `GET /api/auth/session`：同源（沿用 `assertSameOrigin`），`getServerSupabase().auth.getUser()`；有用户 → `200 {ok:true,user_id}`，否则 `401 {ok:false}`；异常 `503 {ok:false}`。`getUser()` 返回的 `error` 先分类：`AuthSessionMissingError`/无用户且无 error（或 `error.status` 为 401/403）→ `401`；`AuthRetryableFetchError`、`status>=500`、其他网络类错误 → `503`（审计 R2 P2：不能把瞬态错误当成"无会话"）。GET 保持无副作用。
4. 新路由 `POST /api/auth/set-password`（兜底配套）：同源，成功记 `invite.password_set {via:'server'}`，失败记 `invite.password_set_failed {code}`（均无密码、无令牌），JSON `{password}`，长度 ≥ 8 且 ≤ 72，服务端 `getUser()` 通过后用服务端客户端 `auth.updateUser({password})`，新 cookie 经响应下发；成功 `200 {ok:true}`，失败 `{ok:false, code}`（`stableAuthErrorCode`）。目的：页面发现"服务端有会话而浏览器客户端没有"时，浏览器端 `updateUser` 必然报 `AuthSessionMissingError`，只读兜底会变成陷阱，所以兜底必须能完成设密码。
4b. 新路由 `POST /api/auth/set-password/event`（遥测，审计 R2 P2）：同源 + 会话（`getUser()` 成功才记），JSON `{event, code?}`，`event` 为枚举 `session_browser`｜`session_server_only`｜`update_ok`｜`update_failed`，`code` 仅 `update_failed` 允许且必须是 `stableAuthErrorCode` 的有限集合之一；其余一律 `422`；用 `recordAudit` 写 `invite.page_<event>`，载荷至多 `{code}`；响应 `204`/`{ok:true}`。页面在判定会话来源后发 `session_browser` 或 `session_server_only`，浏览器端 `updateUser` 成功/失败各发一次（fire-and-forget，失败不影响流程）。**事件缺失只代表"未知"**（用户没打开页面、会话彻底缺失无法归属用户、或遥测请求失败都会缺事件），文档里据此写判读表。
5. `/auth/set-password` 页面：`getSession()` 为空 → `fetch('/api/auth/session',{credentials:'same-origin',cache:'no-store'})`；`ok:true` 则进入 `set`，并记录 `viaServer=true`，提交时走 `POST /api/auth/set-password` 而非浏览器 `updateUser`；仅当服务端明确 `401` 才 `invalid`；`503`/网络错误/`getSession` 抛错且服务端也不可达时进入可重试的 `retry` 状态（提示稍后重试并提供"重试"按钮重新检查），**不**当作链接过期。`invalid` 状态新增"用忘记密码设置密码"入口，链接到 `/auth/reset`，文案提示用受邀邮箱。其余流程（`/api/invite/accept` 重试等）不变。
6. 文档：`docs/operations/2026-10-20-second-user-invite.md` 事故段追加诊断。

## 4. 测试

- `auth-callback-invite.test.js` 更新：改为 mock `createRouteHandlerSupabase`；断言 `?from=invite`、cookie 落在返回的重定向响应上、`recordAudit` 被调用且载荷无令牌、失败分支不记审计。
- 新 `auth-callback-cookie-handoff.test.js`（jsdom，https 源）：真实 `createServerClient` + 假 GoTrue `fetch` 经真实路由 → 取响应 `getSetCookie()` 写入 `document.cookie` → 真实 `createBrowserClient().auth.getSession()` 读到同一用户；覆盖大会话触发分块的情形；这是可复现实验。
- 新 `auth-session-route.test.js`（含 `getUser` 返回 `AuthRetryableFetchError` → 503、无会话 → 401）、`auth-set-password-event-route.test.js`（枚举/码白名单/同源/需会话）：401/200、跨站拒绝、响应只含 `ok,user_id`、`no-store`；`auth-set-password-route.test.js`：权限、长度、同源、错误码稳定、不回显密码。
- `set-password-page.test.jsx` 扩展：浏览器无会话 + 服务端有会话 → 可设密码且走服务端路由、仍调用 accept；两者都无 → `invalid` 且含 `/auth/reset` 链接；`getSession` 抛错也走服务端兜底；服务端 503 / fetch 抛错 → `retry` 状态且不显示 `invalid`，点重试后恢复；只有 401 才 `invalid`。
- 信任边界门：两条新路由自动枚举，只允许新增且全部 `pass`。
- 全量 `npx vitest run`：仅允许 4 个已知 jsx 文件失败。

## 5. 不做

- 不改 Supabase 控制台（邮件模板、URL 白名单）；不发邮件；不新增 RPC / 迁移。
- 不引入新的 cookie 名/域；不把会话塞进 URL。
- 不改 `proxy.js`（诊断未发现它对 `/auth/*` 有问题）。

## 6. 文件所有权

`apps/web/lib/supabase/server.js`、`app/auth/callback/route.js`、`app/auth/set-password/page.js`、`app/api/auth/session/route.js`、`app/api/auth/set-password/route.js`、`messages/{en,zh-CN}.json`（仅新增键）、相关测试、`docs/operations/2026-10-20-second-user-invite.md`、本规格。

## 7. 待 owner 决定 / 观察项

- 若 Supabase 项目启用了邮件安全扫描（企业邮箱预取链接），一次性 token 会被扫描器消耗；需 owner 在下次邀请时留意"链接首次点击即 invite-expired"。`invite.link_verified` 审计将给出 verify 成功的时间与次数。
- 下一次同类事故可对比 `audit_log.invite.link_verified` 与 `auth.users.updated_at` 来判定卡在页面前还是页面后。

## 8. 审计记录

- R2：无 P1；P2×2：（1）`getUser()` 的返回 error 被当成无会话 → 吸收：先分类再映射 401/503，加测试；（2）遥测仍不能区分放弃与浏览器侧失败 → 吸收：新增受校验的事件路由 `POST /api/auth/set-password/event`，缺失事件一律判"未知"。
- R3：NO P1/P2（收敛）。
- R1（codex exec gpt-6.1-sol low）：无 P1；P2×2：（1）遥测不足以区分失败位置 → 吸收：新增 `invite.browser_session_missing`、`invite.password_set(_failed)`，并写明浏览器端 `updateUser` 失败的推断规则；（2）兜底缺少瞬态错误状态 → 吸收：增加 `retry` 状态，仅 401 判 invalid，并加测试。P3×2：jsdom 实验措辞过强、`applyServerStorage` 描述过宽 → 已改。
- 实现评审（codex review --base origin/main）：R1 P2：`getUser()` 返回 429/408 被当成无会话 → 吸收（视为瞬态 503，加回归测试）；R2：无回归。
