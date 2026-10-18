# 设置中心与统一页头 设计

2026-10-18。审计：Codex gpt-6-astra r1 → 7 条 P2（AppShell 入口、锚点目标、LLM 分段导航、知识组可见性、owner 判定不一致、旧断言迁移、验证手段）；r2 → 4 条 P2（RSC 守卫只禁具名导入、AppShell 叶节点与别名、root layout 的 owner capability、§9 文案）；r3 → 2 条 P2（§8 残留的 me 匹配、app-shell.test 的链接断言）；r4 → 1 条 P2（today 测试里三处 BottomNav 地址断言），全部并入 §2/§3/§5/§8/§9。owner 决定：按设计稿（Claude Design 画布 "PA 设置页重构"，4 张画板：设置中心·手机 / 设置中心·桌面 / 账号与安全·子页 / 大语言模型·手机）执行，**统一页头**。背景：#131 把"更多设置"贴在账号页表单底部，owner 指出这是补丁、风格不统一。本文把 `/settings/*` 改成"一个入口、三组、同一张卡"的设置中心，所有设置子页共用同一页头。

## 1. 目标与非目标

- 目标：👤 打开的是一屏看全的设置中心；每个设置页同一页头（返回 + 面包屑 + 标题）；视觉语言沿用现有玻璃卡（`--glass`、`--border-glow`、`--radius-lg`、青色链接、橙色 `--accent` 标高级区）；手机 390px 与桌面 1280px 都成立；第二位用户看不到自己进不去的入口。
- 非目标：不改任何设置页的业务逻辑、接口或数据（账号表单、渠道绑定、剪藏令牌、知识来源、LLM 配置全部原样）；不做新的状态查询接口（设计稿里的"已绑定 / 5 家已配置"胶囊在本轮不实现——见 §3）；不改登录页与 `auth-ui.js`。

## 2. 路由与导航

| 路由 | 现在 | 改后 |
|---|---|---|
| `/settings` | 不存在 | **设置中心**（新，服务端页面）：身份卡 + 三组入口 + 退出登录 |
| `/settings/account` | 长表单 + 渠道链接 + 底部"更多设置" | **账号与安全**子页：只保留 当前账号 / 个人资料与语言 / 登录方式 / 修改邮箱 / 修改密码；渠道链接与"更多设置"移除；页头统一。`Section` 接受 `id`：个人资料区 `id="profile"`，登录方式 + 邮箱 + 密码合为一个 `id="security"` 的区（审计 r1-2），验收点击后实际定位 |
| `/settings/channels` | 返回 → `/settings/account` | 页头统一，返回 → `/settings` |
| `/settings/clipper` | 独立样式（system-ui、22px 标题、640 宽） | 页头统一 + 同一外壳 |
| `/settings/sources` | `SourceSettings` 自带 JARVIS 页眉 | 外层套统一页头；组件内部 `<header>` 的 eyebrow 与 h1 去掉，其余不动 |
| `/settings/llm` | 自带 h1 + 三步说明 | 页头统一（标题"大语言模型"，右侧保留原文案"当前版本 N" + 重新加载按钮，不改既有测试断言的文字）；分段导航改为**两项**："供应商与模型"（`#providers`，供应商卡本来就含各自的模型区）和"任务"（`#tasks`），不再有独立的"模型"锚点（审计 r1-3）；其余不动 |
| 入口 | `BottomNav` 的 👤 → `/settings/account`；桌面 `TideCalendar` 设置菜单里的"账号设置" → `/settings/account`；**AppShell 开启时真正的导航来自 `lib/shell/routes.js`（第 34 行，仍指向账号页，且 `/settings` 无高亮匹配）** | 三处都 → `/settings`。AppShell 没有 `me`：`routes.js` 的 `more` 组里 `account` 叶节点改为 `item('account', '设置', '/settings', ['/settings/account', '/settings/channels'])`，`sources` / `clipper` / `llm` 叶节点不变（各自匹配自身）；未知 `/settings/x` 仍按现有规则返回 null。BottomNav 的 `me` 只是图标键，href 改为 `/settings`。测试：shell 关闭时 BottomNav 的 👤 → `/settings`；shell 开启时 `resolveNavigation('/settings')` 与 `('/settings/account')` 都是 `more/account`，`('/settings/llm')` 是 `more/llm`；`shell-routes.test.js` 的"每个页面都有 href 或别名"按别名计入 `/settings/account`（审计 r1-1、r2-2） |
| `app/settings/account/layout.js`（#131 的目录） | 存在 | 删除 |

子页的"返回"永远回 `/settings`（不是浏览器 history），面包屑固定为 `设置 › <分组名>`。

## 3. 设置中心的内容（`/settings`）

服务端页面：`resolveAuthorizedUser` 取身份（无会话 → `/login`），用 `settingsDirectory()`（#131 引入，本轮扩展为**分组**）算出入口：

```
groups = [
  { key: 'account',   rows: [ profile → /settings/account#profile, security → /settings/account#security ] },   // 所有登录用户
  { key: 'connect',   rows: [ channels → /settings/channels, clipper → /settings/clipper ] },                   // 所有登录用户
  { key: 'knowledge', rows: [ llm → /settings/llm (owner), sources → /settings/sources (flag) ] },             // 过滤后为空才不渲染；"仅所有者"只标在 llm 行，不标整组（审计 r1-4：sources 可对白名单的第二用户开放）
]
```

- 身份卡（客户端组件 `AccountSummary`，复用账号页现有的 `supabase.auth.getUser()` + `profiles` 读取）：头像字母、显示名、`所有者 / 用户 · 免费版/专业版 · 中文/English`。读取失败显示邮箱占位，不报错阻塞页面。
- 每行：线框图标（inline SVG，`aria-hidden`）+ 标题 + 一行说明 + 右箭头；整行是 `<a>`；最小高度 56px。
- 状态胶囊（"已绑定"、"5 家已配置"）**本轮不做**：需要新的只读查询接口，另开包；行说明用静态文案。
- 退出登录：复用账号页的 `signOutAndClear`，样式同设计稿（红色描边）。
- 桌面（≥ 900px）：左侧分组导航（锚点，当前组高亮）+ 右侧每组两列卡片；手机：单列列表卡。一个组件用 CSS grid/flex-wrap 完成，不做两套。

## 4. 共用组件（`apps/web/components/settings/shell/`）

| 组件 | 职责 |
|---|---|
| `SettingsShell` | 页面外壳：`--bg-0` 背景、`100dvh`、内容列 `max-width: 480px`（手机）/ `1040px`（设置中心桌面），16px 侧边距 |
| `SettingsPageHeader` | `返回`（固定 `/settings`，36px 方块按钮 + 左箭头）+ 面包屑 `设置 › 分组` + `<h1>` + 可选右侧插槽（LLM 页放"版本 N · 重新加载"）；`aria-label="返回设置"` |
| `SettingsGroup` | 分组标题（12px、`--text-muted`、字距 0.04em，可带副标）+ 列表卡（行之间 `--border` 分隔线） |
| `SettingsRow` | 图标 + 标题 + 说明 + 箭头的 `<a>`，或带状态插槽 |

颜色、圆角、边框全部走现有 CSS 变量（`--glass`、`--border-glow`、`--border`、`--radius-lg`、`--text`、`--text-muted`、`--text-dim`、`--accent`、`--red`），不新增变量；链接色沿用 `AUTH_S.link` 的青色（在客户端组件里引用；服务端组件写局部常量——#131 的教训）。

## 5. 目录逻辑（`api/lib/settings/directory.js`）

`settingsDirectory({ userId, env, sourceSettingsEnabled })` 改为返回 `groups`（上表），保留原 `key/href` 字段；门禁：剪藏与渠道对所有登录用户，sources 看 `knowledgeSourceSettingsEnabled()` 全局 + 用户，llm 看 `isOwnerUser`；无 userId → `[]`。旧的扁平返回改为 `groups.flatMap(g => g.rows)` 的派生，现有 3 个用例改成按组断言。

**owner 判定统一**（审计 r1-5）：目录用 `isOwnerUser`（trim + 忽略大小写），而 `app/settings/llm/page.js` 与 `api/lib/llm/admin.js` 用严格字符串比较 `=== OWNER_USER_ID`——环境值带空格或大写时目录显示链接、页面却 404。本轮把这三处改为 `isOwnerUser(identity.userId, env)`：`app/settings/llm/page.jsx`、`api/lib/llm/admin.js`（整个 owner 条件替换为 `identity.source === 'session' && isOwnerUser(identity.userId, config)`，不再单独 `UUID.test(config.OWNER_USER_ID)`——带空白的环境值由 `isOwnerUser` 内部 trim 处理）、以及 `app/layout.js` 里 AppShell 的 `'llm-settings'` capability（审计 r2-3）。语义只会更宽松地接受同一个 UUID 的写法差异，不会放进别的用户。加"目录—页面—API—AppShell 一致性"测试：对 `OWNER_USER_ID` 的大写、带空白、未配置三种写法，四处结论相同。

## 6. 国际化

`settings.*` 新增：`hubTitle` 设置、`groupAccount` 账号与安全、`groupConnect` 连接、`groupKnowledge` 知识与模型、`ownerOnly` 仅所有者可见、`rowProfile`/`rowProfileHint`、`rowSecurity`/`rowSecurityHint`、`rowChannels`/`rowChannelsHint`、`rowClipper`/`rowClipperHint`、`rowLlm`/`rowLlmHint`、`rowSources`/`rowSourcesHint`、`backToSettings`、`roleOwner`/`roleUser`。中英文同时加（键集一致性测试）。#131 的 `moreSettings/clipperSettings/sourceSettings/llmSettings` 删除（无其他引用时）。

## 7. 安全与边界

- 所有设置页门禁不变（llm：owner；sources：flag；其余：会话）。设置中心只是入口，服务端决定显示什么，永远不会渲染一个会 404 的链接。
- 服务端组件不从 `'use client'` 模块导入对象（#131 P1）；`AccountSummary`、退出按钮、表单是客户端组件。
- 面包屑/返回不依赖 referrer。

## 8. 测试与验收

- 单元：`settingsDirectory` 分组（owner 三组；第二用户两组且无 llm；flag 开时第二用户有 sources；无用户空）；`SettingsPageHeader`/`SettingsGroup` 渲染（返回链接固定 `/settings`、右侧插槽）。
- 服务端渲染：`/settings` 页面按 owner / 未授权第二用户 / sources 白名单第二用户 / 无会话（重定向）四种渲染（mock headers、i18n、身份），断言三组 / 两组且无 llm / 两组 + 知识组仅 sources / 重定向（审计 r1-4）。
- RSC 边界守卫（审计 r1-7 / r2-1，`renderToStaticMarkup` 建不起 Next 的模块边界）：一个静态扫描测试——`app/**/page.{js,jsx}`、`app/**/layout.js` 中没有 `'use client'` 标记的文件，对首行为 `'use client'` 的模块**只允许默认导入**（作为 JSX 渲染的组件，如 `LlmSettings`、`SourceSettings`、`ClipperTokens`、`AccountSummary`），**禁止具名导入**（服务端读取/展开客户端导出值，如 `AUTH_S`）。正例：现有各设置页；反例：#131 的 `import { AUTH_S } from '../../auth-ui'` 会被抓住。守卫本身有正反两个用例。
- 旧断言迁移清单（审计 r1-6，逐项处理而不是"跑一下看"）：`channel-settings-page.test.js:33`（账号页的渠道链接）→ 改为断言设置中心"连接"组含渠道行，账号页不含；`multi-tenant-auth.test.js:138`（TideCalendar 菜单指向账号页）→ 改为 `/settings`；`app-shell.test.js:102`（要求 DOM 有 `a[href="/settings/account"]`）→ 改为 `a[href="/settings"]`，别名解析与高亮另有断言（审计 r3-2）；`today-command-center.test.js:211`、`today-module.test.js:53`、`today-module.test.js:104`（要求 BottomNav 源码含 `href: '/settings/account'`）→ 改为 `href: '/settings'`（审计 r4）；`settings-directory-layout.test.js` → 删除并由 `/settings` 页面的服务端渲染测试取代；`llm-settings.test.jsx` 里"当前版本 N"文案保留；退出登录按钮搬到设置中心后，账号页的安全退出测试迁到新组件。渠道 RPC、安全退出、LLM 并发锁三类行为覆盖不减少。
- jsdom：账号页不再渲染渠道链接与"更多设置"，页头返回指向 `/settings`，`#profile`/`#security` 目标存在；LLM 页页头与两项分段导航存在，原有 37 个用例全部保留；`BottomNav` 的 me（图标键）→ `/settings`；`lib/shell/routes.js`：`/settings`、`/settings/account`、`/settings/channels` → `more/account`，`/settings/llm` → `more/llm`（审计 r3-1）。
- 浏览器（Playwright chromium，本地 + CI）：**账号页**与 **LLM 页**（客户端组件）在 390px 与 1280px 走一遍：页头存在、返回链接 `/settings`、`#profile`/`#security` 点击后实际滚动到目标、无横向滚动。设置中心本身没有可脱离 Next 的客户端入口，本轮不做自动化浏览器验证：由 owner 在生产验收（下一条）；真实路由 + 合成会话的浏览器验证另立包。
- 验收（owner，生产）：从 👤 进入 `/settings` 看到三组、身份卡加载出名字；点"大语言模型"进入，页头返回回到设置中心；手机 390px 一屏看到三组标题；用第二账号登录看不到"大语言模型"行。

## 9. 实施切片（单 PR）

1. `directory.js` 分组化 + 测试；i18n 键。
2. `components/settings/shell/*` 四个组件 + 测试。
3. `/settings` 页面 + `AccountSummary` + 服务端渲染测试；`BottomNav`/`TideCalendar` 入口改向；删 `account/layout.js`。
4. 账号页改造为"账号与安全"；channels / clipper / sources / llm 套统一页头（llm 的"供应商与模型 / 任务"两项分段导航，`#providers` / `#tasks` 锚点在浏览器验收里实际定位）。
5. Playwright 走查 + 文档（本文附验收记录）。

## 10. 实施记录（2026-10-18，分支 `codex/settings-hub`）

- 五个切片全部落地：`api/lib/settings/directory.js` 分组化（`settingsLinks` 为派生扁平列表）；`components/settings/shell/`（`SettingsShell` / `SettingsPageHeader` / `SettingsGroup` / `SettingsRow` + 线框图标，无 client 指令，响应式规则在 `globals.css` 的 `pa-settings-*`）；`/settings` 服务端页面 + `AccountSummary` / `SignOutButton` / `SettingsHubNav` 客户端岛；账号页改为"账号与安全"（`#profile` / `#security`），channels / clipper / sources / llm 套统一页头，LLM 两项分段导航 `#providers` / `#tasks`；`BottomNav` / `TideCalendar` / `lib/shell/routes.js` 入口全部指向 `/settings`；`account/layout.js` 删除。
- owner 判定统一为 `isOwnerUser`（目录、`/settings/llm`、`/api/llm-config`、root layout 的 `llm-settings` capability），`__tests__/owner-gate-consistency.test.js` 对大写 / 带空白 / 未配置 / 他人 / 畸形五种写法断言四处一致。
- RSC 边界守卫：`__tests__/rsc-client-import-guard.test.js` 静态扫描 `app/**/page.{js,jsx}` 与 `app/**/layout.js`，对 client 模块只允许默认导入；含正反用例。
- §8 旧断言逐项迁移：channel-settings-page / multi-tenant-auth（TideCalendar、安全退出）/ app-shell（`a[href="/settings"]`、别名高亮）/ today-command-center / today-module / settings-directory-layout（删除，由 `settings-hub-page.test.jsx` 取代）；`llm-settings.test.jsx` 原 37 例保留并新增页头用例。
- 浏览器走查：`apps/web/scripts/test-settings-pages-browser.mjs`（账号页 + LlmSettings，390px / 1280px，页头、返回 `/settings`、锚点实际定位、无横向滚动），已加入 `.github/workflows/knowledge-reader.yml`。本地通过。
- 解释与取舍：页头与 i18n——clipper / sources 服务端页用 `getTranslations('settings')`，LLM 页头在 `LlmSettings`（客户端、组件整体为硬编码中文）内写固定文案；设计稿页头右侧的邮箱改放身份卡（服务端只知 userId）；`SourceSettings` 去掉 eyebrow 与 h1 后，`test-knowledge-source-settings-ui.mjs` 改断言首段说明文字；`AccountIdentitySettings` 的 OAuth 回跳仍为 `/settings/account`（功能回跳，不是入口）。
- 待 owner 生产验收（§8 最后一条）。
