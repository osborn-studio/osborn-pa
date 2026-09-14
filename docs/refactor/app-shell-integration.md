# R05.02 — 现有业务页面接入已评审外壳

本候选仅修改任务指定的 8 个文件。依据原始方案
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

RootLayout 向 AppShell 传递 `enabled` 布尔值，以及原来的页面和工具 React
插槽；不传环境对象、身份、用户元数据、会话或密钥。可选 `capabilities` 接口
只接受已在服务器明确求值的能力布尔值。本次 RootLayout 不传该接口，知识读器
V2 入口始终被过滤；没有修改其独立页面/API 开关。

已启用客户端监听现有 Supabase 认证事件。退出、账号变化和没有有效初始会话时，
先移除旧业务子树，再整页重新验证；令牌刷新、用户更新及页面重新可见时请求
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

## 已执行验证（2026-09-13）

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
