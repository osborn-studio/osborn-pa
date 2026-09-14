# R05.02 — 现有业务页面接入已评审外壳

初始接入候选仅修改当时任务指定的 8 个文件；本次 reload 回归修复仅修改
`AppShell.jsx`、`app/layout.js`、`app-shell.test.js` 和本文档。依据原始方案
`research/refactor-plan-2026-09-13/OSBORN-PA-重构技术产品开发测试验证方案.md`
第 3 节、`docs/refactor/routes-and-rollout.md`、`docs/refactor/sidebar-contract.md`
和实际页面源码实现。复用基线的 `ResizableShell`、`NAVIGATION_GROUPS`、
`resolveNavigation` 和 `paShellEnabled`；没有修改这些已评审文件，没有复制
TideCalendar、GoalBoard、知识数组或原型 HTML。

## 接入与身份边界

RootLayout 仅在服务端 `PA_SHELL_V3` 非空时创建服务端 Supabase 客户端，
调用 `auth.getUser()`，把成功结果的 `data.user.id` 交给 `paShellEnabled`。
认证错误、空身份、配置错误、异常和关闭模式全部回退旧布局。每次服务端请求
重新求值；无模块级缓存、`getSession()`、owner 身份兜底或客户端授权计算。
本次默认构建显示产品页面全部为动态服务端渲染。

RootLayout 向 AppShell 传递 `enabled` 布尔值、原来的页面和工具 React
插槽，以及本次明确授权的窄字段 `serverIdentity`：成功 `getUser()` 且
`paShellEnabled` 为 true 时的用户 UUID。不传环境对象、用户元数据、会话或密钥。
UUID 不是凭据，仅作为旧服务端决定的身份比较基准；它不参与客户端授权或 rollout
求值，不能把 false 变成 true。可选 `capabilities` 接口
只接受已在服务器明确求值的能力布尔值。本次 RootLayout 不传该接口，知识读器
V2 入口始终被过滤；没有修改其独立页面/API 开关。

已启用客户端监听现有 Supabase 认证事件。退出和账号变化时，
先提交移除旧业务子树的渲染，再整页重新验证一次；缺失或格式错误的身份则移除
业务子树并提示手动刷新，不自动重载。令牌刷新、用户更新及页面重新可见时请求
服务端刷新。浏览器恢复缓存页面时也整页重新验证。监听只负责使旧决定失效，
不会根据客户端身份授予 shell。监听初始化失败时回退旧布局，避免重载循环。
未启用的 RootLayout 不挂载 AppShell，也不增加浏览器认证监听。
已有登录/账户页面继续负责登录后的刷新和退出跳转。实际跨标签页、过期、
重新登录与账号切换仍须由父流程验证。

`/login`、`/register`、`/auth` 子树（包括 `/auth/reset`）及 `/reset` 均不使用
新外壳。根页面仍沿用原来的 `/workspace` 默认跳转；没有修改任何 route、
redirect、query/hash 或业务默认值。匹配使用 `usePathname` 和 `useSearchParams`，
模型仅决定高亮，不改写 URL。hash 不参与分组，原地址和链接处理保持不变。

## 导航、布局与交互

- 桌面按已评审的今日／行动／知识／更多分组显示全部现有入口，使用模型原始
  href，包括轻重缓急、矩阵、日记、雷达、健康、摘要、复盘、账户、剪藏设置、
  文档门户和快速剪藏。门户显示文案为中文“文档门户”。所有标签作为文本节点渲染。
- 手机显示今日／行动／知识／不可用 PA／更多。PA 为带“未开放”说明的禁用按钮，
  没有 href。更多使用原生 `dialog.showModal()`，列出所有可用模块，包含工作台、
  目标和日程直达链接。原生顶层模态使背景（包括已有工具与 portal）不能获得焦点。
  打开聚焦关闭按钮，首尾 Tab 双向循环，Escape、关闭按钮、导航和背景点击关闭；
  返回触发按钮，若 resize 后按钮不可见则返回主内容。
- 业务 children 固定在同一主内容位置；没有按路径、宽度或“更多”状态设置 key，
  没有以响应式分支重建业务组件。内部分页、日程范围、目标九视野、工作台视图及
  原来的数据管理都由现有组件继续拥有。
- ShellContext 默认 false。BottomNav 只在 true 时不渲染；AppHeaderNav 只移除
  重复全局路由链接，保留真实搜索、设置回调、设置按钮 ref 和展开状态。
  SettingsDropdown、ICS 订阅、搜索面板源码未变。关闭模式输出与原组件 DOM 一致。
- 外层使用 `100dvh` 和安全区，主内容局部滚动；侧栏宽度和 720px 桌面内容目标完全
  交给 ResizableShell 的 160/56 策略。没有第二套宽度计算。
- 原手机模块切换条恢复到内容流，所有内部视图操作仍可见。仅对 TideCalendar
  根容器、主内容、工作台/日程固定高度，以及知识 V1 列表/阅读容器进行局部 CSS
  适配。知识 V1 手机阅读面板保留于主内容内，避免其旧 fixed/inset 覆盖 shell。
  没有用全局选择器隐藏业务功能。工作台原有手机目标入口/嵌入布局规则保持不变。
- 原有财务、语音和同步工具置于独立预留工具行；只调整这些直接工具节点的位置。
  语音面板保留并限制在导航上方的可用高度，失败队列弹窗照常打开。业务最后一个
  操作不与工具重叠。新增导航和工具控件至少 44px；新增样式使用现有 shell tokens，
  遵循 reduced-motion。

## 启动重载回归修复（2026-09-13 至 09-14）

父流程提供的实际证据：Next 3049 + 本地 GoTrue 登录、目标操作成功后，完整打开
`/workspace` 连续重载超过 100 次。九视野、拖动草稿保留、原生 More 焦点检查此前
已通过。这里引用父流程结果，不将其记作本编码子任务的浏览器执行结果。

根因是 AppShell 把尚未收到 `INITIAL_SESSION` 时的 `SIGNED_IN` 当成身份变化：
effect 内 `identity` 每个新 document 都重新成为 undefined，`!identity` 分支每次
触发 reload。每个 document 内加“一次”限制仍不能消除跨 document 循环。
另一个问题是旧代码先 `setInvalidated(true)`，紧接着调用 reload；React 尚未提交
子树移除，原测试在 `act()` 之后才检查 DOM，无法证明导航前已清理业务。

本次直接读取安装的 `@supabase/auth-js` 2.110.7 源码确认顺序：
`_recoverAndRefresh()` 能通知 `SIGNED_IN`（刷新分支能通知 `TOKEN_REFRESHED`）；
`onAuthStateChange()` 先注册订阅，再等待 `initializePromise`，然后调用
`_emitInitialSession()`。该版本把初始化链的通知暂存，待 initializePromise
解决后依次派发；这不保证 `INITIAL_SESSION` 是首个订阅事件。若订阅时 SDK 已
完成初始化，则可能只收到 `INITIAL_SESSION`。不能把这两种启动路径混为一谈。

现在所有有效身份事件都与服务端 UUID 比较，不把首个客户端事件当作基准：

- `SIGNED_IN(owner) → INITIAL_SESSION(owner)`、重复同账号登录事件均不导航、不
  重建业务；INITIAL 事件始终不来时，同账号事件也不会触发循环。
- 服务端 owner、客户端启动时已经是 other：即使首个事件是 `INITIAL_SESSION`
  或 `TOKEN_REFRESHED`，也清除业务后 reload 一次，不隐瞒启动期间的账号切换。
- 正常 owner → other 和 `SIGNED_OUT` 使用同样的清理路径。回调同步返回，停止
  后忽略后续事件；reload 放在状态提交后的 effect，ref 防止 effect 重放导航。
- 无 session、无 user、空/非字符串/非 UUID id 不构成有效的账号切换证据：清除
  业务、显示“登录状态无法确认，请刷新页面重试。”，没有自动重载、重试计时器或
  客户端授权兜底。无法确认状态不因后续同账号事件恢复旧业务；后续明确的其他
  账号或退出事件仍清理并 reload 一次，不因先前缺失 initial 而隐藏真实切换。
- 同账号 token/user 更新保持服务端 refresh，但通过可取消的零延时任务离开 SDK
  回调链；不在回调内调用或等待 `getSession()` / `getUser()` 等认证 Promise。
  失效或订阅清理时取消任务，旧回调不再触发导航。未配置、false、服务端认证失败
  仍走原 legacy 分支；监听初始化异常仍回退 legacy，不循环重载。

实际执行回归：先只增加测试运行旧实现，45 项中 19 项失败、26 项通过；失败包含
启动误 reload、导航调用时旧 input 仍在 DOM、初始 other 被当基准、无效 session
反复 reload。修复后再补充 SDK 实例和清理顺序验证，执行：

```sh
npm test --workspace human-calendar -- --run __tests__/app-shell.test.js __tests__/shell-routes.test.js __tests__/sidebar-layout.test.js __tests__/header-nav-cleanup.test.js
```

结果：4 个文件、210 项通过，其中 AppShell 文件 52 项。两项使用真实安装的
GoTrueClient、隔离内存 storage 和受控读取 Promise，分别在初始化未完成/已完成
时订阅，实际收到 `[SIGNED_IN, INITIAL_SESSION]` / `[INITIAL_SESSION]`；网络
替身断言零请求。其余组件回归明确驱动事件顺序，涵盖多次新 document、启动 token
事件、账号切换、退出、malformed/missing initial、StrictMode、清理过期回调、取消
refresh 任务及 RootLayout 精确 props 白名单。导航替身在 reload 调用时检查旧
业务 DOM 已移除，并验证业务 effect cleanup 早于 reload。

本次 `npm run build --workspace human-calendar` 默认 Turbopack 构建通过编译、
TypeScript 检查、80 个静态产物生成和页面优化，产品页面为动态服务端路由。

这些是 SDK/组件/服务端函数单元测试，不是本地 GoTrue 或真实浏览器 E2E。本次没有
启动浏览器、没有部署；修复后的 Next 3049 + 本地 GoTrue 完整登录与页面重载复验
由父流程执行。业务服务、缓存、rollout 策略和原交互实现均未修改。

## 初始接入已执行验证（2026-09-13，历史记录）

从仓库根目录执行：

```sh
npm test --workspace human-calendar -- --run __tests__/app-shell.test.js __tests__/shell-routes.test.js __tests__/sidebar-layout.test.js __tests__/header-nav-cleanup.test.js
npm run build --workspace human-calendar
```

聚焦测试：4 个文件、186 项通过，其中本次新增 28 项。
覆盖服务端未配置时不访问认证、owner/其他账号逐次求值、错误回退和客户端插槽
白名单；实际组件的 active route、能力过滤、enabled/disabled context、旧头部 DOM
一致性、搜索/设置回调、More 键盘/关闭/焦点返回、跨断点受控草稿输入与挂载次数、
认证事件失效和订阅清理。RootLayout 的 JSX 在独立 Node 进程中编译后执行原函数，
注入服务器依赖；没有假装发出真实 Supabase 请求。

这些是 Vitest/jsdom 单元与组件测试。jsdom 的原生 dialog 顶层操作用了最小替身，
因此它不能证明浏览器的背景 inert、实际 Tab 次序、几何布局、拖动或像素一致性，
也不属于生产 E2E。

默认 Next 16.2.11 Turbopack 构建成功完成编译、类型检查、80 个静态产物生成和
页面优化，产品页面显示为动态路由。额外尝试 `next build --webpack` 时编译和
类型检查通过，但知识 API 的 article-quality bundle 在 `readFileSync(new URL(...))`
页面数据收集阶段失败（`ERR_INVALID_ARG_TYPE`）；其源码未在本次范围内修改。
默认构建已通过，不能把此额外构建失败描述成默认 Next 构建失败。

尝试使用 Playwright Chromium 做浏览器验证，但启动即遭 macOS 沙箱 MachPort
权限拒绝（`bootstrap_check_in ... Permission denied (1100)`）；没有可报告的浏览器
截图或运行结果。未尝试部署，也没有绕过权限边界。

## 迁移与回滚

1. 父流程先执行 osstack candidate → Fable audit → integration；独立侧栏候选的
   audit closure 仍待完成。本实现与通过的单元测试不代表生产接受。
2. 集成环境先保持 `PA_SHELL_V3` 未设置或 `off`，比较原 header、bottom nav、工具、
   登录/注册/重置和根跳转。此时没有新 shell 包裹，也没有任何数据迁移。
3. 在隔离 Supabase 用真实 owner 登录，服务端设置 `PA_SHELL_V3=owner` 与实际
   `OWNER_USER_ID`，按环境配置生效机制重启/重新构建实例，并完整刷新浏览器。
   不使用公开环境变量配置 rollout，不开启知识读器 V2，不在本编码子任务部署。
4. 父流程完成下方真实验收后，才决定候选是否可接受；不扩大 allowlist。
5. 回滚时将 `PA_SHELL_V3=off`（或删除），让运行实例读取新配置，完整刷新已打开
   的页面。旧 RootLayout 分支、BottomNav、AppHeaderNav 和业务控制恢复；需要立即
   清除长驻标签页旧 shell 时必须刷新该标签页，不能只改环境变量等待客户端自知。
   CSS 全部限定在 enabled shell 类下，不会继续影响旧布局。无 DB、API、业务数据
   或 localStorage 数据回滚；已评审侧栏的布局偏好可保留，不含业务/账号信息。

## 父流程剩余验收

真实 owner、非 owner、无 session、认证错误、过期、退出、重新登录和账号切换；
flag off/on 与知识读器独立关闭；根/morning 重定向、query/hash、浏览器前进后退；
工作台、目标、日程、知识及全部次级入口；真实九个视野完整可达；搜索、设置、ICS、
语音面板、同步失败队列和财务入口；320/390/700/701/863/864/1024/1440px 与手机横屏；
真实 sidebar 指针拖动、键盘控制、reduced-motion、输入在 resize/More 后保留；
原生 dialog 背景不能 Tab、焦点进入/返回、Escape/背景关闭、44px 与安全区；
页面无横向溢出（日历局部横滚允许）、最后动作不被挡、截图差异比较。

PA 新路由、读器 V2 开放、跨视图实体缓存重构、全业务文案翻译、业务表单内部移动
交互改造、API/schema 变更及部署均不属于本次候选。现有业务里的英文旧文案没有
越界修改；新 shell 文案采用中文（保留需求指定 PA 标识）。
