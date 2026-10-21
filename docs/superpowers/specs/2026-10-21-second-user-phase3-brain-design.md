# 第 3 阶段：第二位用户的 Brain（方案 A）—— 实施规格

2026-10-21。上位设计：`docs/superpowers/specs/2026-10-09-second-user-design.md` §6（Brain）、§7（每日精选与学习）、§3.5（准入）、§9 决定（方案 A、A 付 B 记账、B 的 Brain 累计 50 元、针对 B 的学习建议只有 A 可见）。前置已完成：P0-a…P0-h、P6-a、第 1 阶段邀请（#143–#146，2026-10-20/21 已上线）。本文把 §6/§7 落到可执行的工作包，按 PA 仓与 Brain 仓分开。审计记录见文末。

## 0. 现状（2026-10-21 代码地图，PA 仓 `apps/web`）

已按用户：`brain_machine_private.{job, claim, authorization_request, feedback, jev_grant, runtime_model}` 都有 `user_id`，每个任务级 RPC 都 `where user_id = p_user`；阅读循环的 `account/event/plan/policy_shadow/exposure/daily_run/reading_action/action_receipt` 都按用户；`service.js / daily.js / runtime.js` 全程传 `user`；cron 已按 `grantedUsers(feature)` 迭代；`telegramDestination(userId)` 按用户；账本 subject 按用户 HMAC；`user_spend_limit` 已有 `brain_analysis` 行（A 300 元记账、B 各 50 元）。

单租户假设（必须改的 23 处，编号沿用代码地图）：
1–6 worker 传输：`lib/brain-cloud/contract.js:53-58` 单一 env 令牌 `BRAIN_MACHINE_WORKER_TOKEN` 返回 owner；`http.js:28` 传 `owner: OWNER_USER_ID`；`http.js:5-12,37` 字段白名单无 `user_id` 且 `exact()` 拒绝多余键；`http.js:49,56,60` 所有 RPC `p_user: owner`；`http.js:30` 功能开关按 owner 判；`http.js:29` 会话分支要求 owner。
7 `resolve-user.js:143` 拒绝 `tenant_scope.users.length !== 1`。
8 `contract.js:3,29` 与 `20260923180000:9`：`recipe` 与传输协议是同一个常量 `pa-brain-machine/1`。
9–12 阅读循环入口：`brain-reading/http.js:27` 非 owner 一律 403；`control.js:72,78` 控制 bearer 既是 actor 又是目标，固定 owner；`brain-policy-pause:11` 会话必须是 owner；`brain-policy-learning:17` 非 allowlist 模式下只取 owner。
13–19 数据库单例：`brain_reading_private.policy`（`singleton` 主键，`operator_id`）、`learning_config` 单例、`policy_operation(actor, runtime_generation, id)` 无租户列、`operator_id = p_actor` 门（三处）、`brain_daily_health` 读 `policy LIMIT 1`、所有 `policy where singleton` 锁。
20 今日推送 `brain-today/route.js:27` 目的地固定 owner，`lib/brain-today.js:3-5` Redis 键无用户维度。
21 账本 `ledger.js` 无 `brain_tombstone` 写入与无 subject 的 head 读取（P3-d）。
22 入队路径没有 `spend_reserve('brain_analysis')`：PA 的计量项只记账不限额。
23 信任边界：worker 路由全部 `skip`（`worker_not_configured`），跨租户测试从未真正跑过。

## 1. 不变量（本阶段新增，叠加 §2）

- **I9-B 一次 claim 一个租户**：worker 的每个操作显式携带 `user_id`，PA 校验 `user_id ∈ tenant_scope.users`，并以它做所有 RPC 的 `p_user`；带 `job_id/grant_id` 的操作在 SQL 再校验所有者。
- **I8-B Brain 分析按用户限额**：入队前 `spend_reserve(p_user, 'brain_analysis', 单篇上界)`；发布/失败时核销；没有限额行就拒绝入队。A 的 300 元行从"记账"变为"限额"，数值由 A 确认（§6.4：钱仍从 A 的账户出，这是记账与限额，不是付款分离）。
- **I7-B 按用户可清除**：Brain 主机上含用户内容的字段按用户密钥加密；密钥不入 `brain.sqlite` 与 `.cms` 备份；tombstone 日志双份；擦除四条件齐备才回执；账本持有 `brain_tombstone` 水位；恢复按水位 fail closed。
- **运营者与租户分离**（§7）：每个策略/学习 RPC 同时有 `p_user`（目标租户）与 `p_actor`（调用者）；`p_actor = p_user` 为自助，`p_actor` 为 admin 且 `≠ p_user` 为运营者操作并写 `audit_log`，其余拒绝。

## 2. 工作包与顺序

| 包 | 仓 | 内容 | 依赖 |
|---|---|---|---|
| P3-a | PA | worker 传输多租户：`brain_worker` 服务主体、协议 2、`user_id` 白名单、按用户 `p_user`/开关/会话分支、`resolve-user.js` 允许多租户 scope（只对 `brain_worker` 类型） | 无 |
| P3-b | PA | `brain_analysis` 准入：入队 `spend_reserve`、发布/失败核销、`SPEND_LIMIT` 返回与 Reader 文案；A 的限额值确认 | P3-a（同一处代码） |
| P3-d | Brain `ops/deletion-ledger` + PA `ledger.js` | 账本 `brain_tombstone` 写入端点与 `brain_tombstone_head` 读端点；PA 客户端 | 无（P3-c 依赖它） |
| P3-c | Brain | 多 owner `cloud_machine`、租户绑定 `validatePaSource`、公平轮转 claim、按用户预算、按用户密钥与 tombstone、备份排除、`erase {user}` | P3-a 已部署、P3-d |
| P3-e | PA | 阅读循环与策略多租户（§7）：`policy/learning_config` 加 `user_id`、`policy_operation` 加 `user_id`、`p_user + p_actor` 门、入口 9–12、`brain_daily_health` 按用户、今日推送按用户键 | P3-a |
| P3-f | PA | 信任边界：worker fixture（本地注册 `brain_worker` 主体，`tenant_scope={A,B}`），跨租户 `user_id` 用例进基线；cron 用例 | P3-a, P3-e |
| P3-g | 运维 | §6.3 操作顺序：排空→对账→硬暂停→部署 PA→安装 Brain→`configure_machine.py` 加 B→`service_principal.tenant_scope` 加 B→逐预算对账→恢复；验收 | 以上全部 |

P3-a/P3-b/P3-d/P3-e 可并行（文件集互不重叠，见 §9）；P3-c 等 P3-a 合并后开始（Brain 需要知道协议 2 的精确形状，先以本文 §3 为准）。

## 3. P3-a：worker 传输（PA）

### 3.1 身份
- `authorizeWorker(request, deps)` 改为：从 bearer 解析 `service_principal(kind='brain_worker')`（`api-token.js resolveServicePrincipal`），返回 `{ principalId, users: tenant_scope.users }`。不再比较 `BRAIN_MACHINE_WORKER_TOKEN`；该 env 在 P3-g 删除前只作为**迁移期回退**：bearer 与 env 相等且无服务主体命中时，视为 `{ users: [OWNER_USER_ID] }` 并记一条 `principal_observation(provenance='legacy_brain_worker')`。
- `resolve-user.js:143` 的"多租户拒绝"保留给用户路由；新增 `resolveWorkerPrincipal()`（只在 brain-cloud 使用）允许 `users.length ≥ 1`。用户路由的解析链不变。
- 删除期间（`account_erase` 持有）该用户从 `tenant_scope` 消失（已有行为），worker 对该用户的任何操作返回 `scope_denied`。

### 3.2 协议 2
- 请求头 `X-PA-Machine-Protocol: 2`。无头或 `1` = 协议 1。
- 协议 2：每个操作体必须含 `user_id`（UUID），白名单每项加 `user_id`；`exact()` 照旧拒绝多余键。`claim` 在协议 2 下**不再**由 PA 选用户，而是 Brain 指定 `user_id`（公平轮转在 Brain 侧）。
- 协议 1：只允许 `tenant_scope.users` 恰好为 `[OWNER_USER_ID]` 的主体（或迁移期 env 令牌）；其他主体用协议 1 → `protocol_required`（409）。P3-g 后协议 1 下线。
- `recipe` 保持 `'pa-brain-machine/1'`：`contract.js:3` 拆成 `RECIPE='pa-brain-machine/1'` 与 `TRANSPORT_VERSIONS=[1,2]`；`result.recipe` 校验不变；数据库 check 不变。
- 响应：所有协议 2 响应回显 `user_id`；Brain 侧 `validatePaSource` 据此校验（P3-c）。

### 3.3 按用户执行
- `http.js:49,56,60` 的 `p_user` 改为校验后的 `user_id`；`featureEnabled('BRAIN_MACHINE_ENABLED', user_id)` 按目标用户；会话分支（Reader 的 enqueue/authorize）允许任何持有 `brain_machine` 授权且通过开关的会话用户，`p_user = session user`。
- 生产 `BRAIN_MACHINE_ENABLED` 现值 `owner`：P3-g 切到 `allowlist`（B 由 grant 放行），不改代码。

### 3.4 测试
- 单元：主体解析（单租户/多租户/被删除用户隐藏/撤销）、协议 1 与 2 的白名单矩阵（每个操作 × 有/无 `user_id` × 头 1/2）、`user_id ∉ scope → scope_denied`、A 的 `job_id` 配 B 的 `user_id` → SQL 层 `BRAIN_NOT_FOUND`（用本地 PG 跑真实 RPC）、迁移期 env 回退只解析到 owner 并被观测。
- 信任边界（P3-f）：worker fixture。

## 4. P3-b：`brain_analysis` 准入（PA）

- 入队（Reader 授权一篇 → `brain_machine_access(action='enqueue')` 之前）：`admitAttempt({ userId, meter:'brain_analysis', bound: BRAIN_ARTICLE_BOUND_MICRO_CNY, requestId: job request_id, attemptNo: 1 })`。单篇上界取 Brain 预算文件的单篇上限（当前实测 0.075 元/篇，预算文件上限待 P3-c 导出为常量；PA 侧先用 `BRAIN_ARTICLE_BOUND_MICRO_CNY` env，缺省 500000 = 0.5 元，缺失则拒绝入队，符合 §3.5"无法计算上界即拒绝"）。
- 核销：`publish` 成功 → 按 Brain 在 `report`/`publish` 里上报的用量核销（协议 2 的 `publish` 体加可选 `usage: {input_tokens, output_tokens, cost_micro_cny}`，白名单同步）；`report(error_code)` → 保留预留，对账任务核销；任务过期未 claim → 释放。
- `SPEND_LIMIT` → Reader 显示"本月 Brain 分析额度已用完"（B 是累计 50 元，窗口 `total`）。
- A 的 `brain_analysis` 行：从 300 元"记账"改为生效限额，数值由 A 在本文审阅时确认（建议 300 元/总，与 Brain 预算文件 300 元账本上限一致）。
- 测试：额度耗尽后入队被拒且不创建任务；并发两次入队只过一次（已有 `spend_reserve` 行锁）；发布后核销金额 = 上报值；报错保留预留。

## 5. P3-d：删除账本扩展（Brain 仓 `ops/deletion-ledger` + PA `ledger.js`）

- 账本新增记录类型 `brain_tombstone {subject, seq, log_head_hash}`：写入端点（PA 以现有 token 写，按 `(subject, seq)` 幂等）；读端点 `brain_tombstone_head → {max_seq, log_head_hash}`（**不按 subject**，恢复手册用）。
- PA `ledger.js` 加 `writeTombstone(user, seq, logHeadHash)`；`user_deletion` 表加 `brain_tombstone_seq`。
- 测试：账本仓单测 + PA 客户端单测（幂等重放、head 单调）。

## 6. P3-e：阅读循环与策略多租户（PA，§7）

- 迁移 `brain_reading_private.policy`：`singleton` → `user_id uuid primary key`，现有行归 A；`learning_config` 同；`policy_operation` 加 `user_id`（回填 `= actor`），主键 `(actor, user_id, runtime_generation, id)`；删除注册表改按 `user_id` 擦除回执。
- RPC：`brain_policy_access / brain_learning_access / brain_learning_recommend*` 加 `p_user`；门：`p_actor = p_user` 自助；`p_actor` 为 `profiles.role='admin'` 且 `≠ p_user` 运营者（写 `audit_log`）；其他 `FORBIDDEN`。`operator_id` 概念废弃（由 `p_user` 行所有权替代）。
- 入口 9–12：`brain-reading/http.js:27` 改为 `featureEnabled('BRAIN_READING_ENABLED', identity.userId)`（P0-b2 已对非 owner 返回 `FEATURE_UNAVAILABLE`，保留该码）；`control.js` 控制 bearer 登记为 `service_principal(kind='scheduler', tenant_scope={users:[A]})`，目标用户来自请求体 `user_id ∈ scope`；`brain-policy-pause` 允许任何有 `brain_policy_control` 授权的会话对**自己**操作；`brain-policy-learning` 去掉 `isOwner` 过滤，按授权用户迭代。
- `brain_daily_health(p_user)` 读该用户的 policy 行；所有 `policy where singleton` 锁改 `where user_id = p_user`。
- 今日推送：`brain-today` 按 `grantedUsers('brain_daily_loop')` 逐用户发到各自 `telegramDestination`；Redis 键加 `:${user}`；回调授权改为"发送者绑定到该用户"（`channel-binding`）。
- 学习建议可见性（§9.4）：针对 B 的建议只在 A 的运营者视图出现；B 的自助视图不展示建议。
- 策略包部署级共享；激活/回滚是运营者操作（`p_actor` admin）。
- 测试：每个 RPC 的四种 actor/user 组合；A 操作 B 写审计；cron 单用户失败不影响他人；`brain_daily_health` 对 B 返回她自己的状态；今日推送只到各自 chat。

## 7. P3-c：Brain 侧（Brain 仓 osborn-studio/osborn-brain，地图基于 main a44aec5）

### 7.0 现状要点
- 单 owner：`config/local-runtime.schema.json:11-15` 标量 `owner`；`runtime.ts:467-512` 每运行时一个 `MachineWorker` + 一个 `MachineBudget`，`owner` 在 `:477` 传入；`configure_machine.py` 不能改 owner。
- 租户校验已存在但只对单 owner：`projection.ts:48` `s.job.user_id !== owner` 拒绝；`worker.ts:256` 反馈事件、`:233/:322` 回放游标按 owner；任务源键已含用户 `pa-machine:<user>:<item>:<rev>`（`processor.ts:34`）。
- 传输三处白名单：`transport.ts:34-45`、中继 `deepseek-egress.py:121-136`、PA；中继只转发 `Authorization` 与 `Content-Type`（`:202`），PA 端点与凭据固定（`:33-36`，`/etc/osborn-brain/pa-machine.json`）。
- 预算：绑定键字面量 `"runtime"`（`budget.ts:63,81,145`）；`machine_budget_call` 键无用户；迁移 CLI 与启动对账按预算 id 泛化。
- 调度：单活任务（`worker.ts:60-61`）、`max_jobs` 是**终身上限**不是并发（`:366-370`）、journal 2001 条硬上限（`store.ts:1263-1270`，未写入文档）、无跨用户公平。
- 存储与擦除：`versions.snapshot_json`、`state/sources/` 快照文件、`receipts/results` 输出、`events`（含完整分析与反馈）都是明文；`events/receipts/owner_judgments/wiki_revisions/processing_inputs` 有 `RAISE(ABORT)` 只追加触发器；备份整库 tar.xz + 一把 RSA 证书 CMS 加密（`backup_export.py:42,197-204`），无排除、无按用户密钥。
- 删除账本（Brain 仓 `ops/deletion-ledger`）：`tombstone(subject, epoch)`，`latest|advance` 两个动作，单 namespace，"Single owner workload" 全局串行（`functions.sql:62`）。

### 7.1 配置与身份
- schema：`cloud_machine.owners: [{ user: uuid, max_jobs: 1..2000, budget: <budget id> }]`，与 `owner` 互斥（迁移脚本把旧 `owner` 转成单元素 `owners`）；`producer_commit`、`pending_feedback` 不变。`bootstrap_host.py` 与 `install_release.py` 校验同步。
- `configure_machine.py add-owner --user <uuid> --max-jobs N --budget-file <path>` / `remove-owner`（只允许在硬暂停且该用户无活动任务时）；加入后保持硬暂停直到对账（§6.2）。
- PA 凭据：`/etc/osborn-brain/pa-machine.json` 改放 `brain_worker` 服务主体令牌（P3-g 切换）；中继 `deepseek-egress.py:202` 加 `X-PA-Machine-Protocol: 2`。

### 7.2 租户绑定与调度
- `MachineWorker` 持 `owners[]`；每 tick 按 owners **轮转**选用户 U，`claim` 体带 `user_id: U`；`validatePaSource(s, U)` 要求 `s.job.user_id === U` 且响应回显 `user_id === U`；不等 → `validation` 搁置（现有 `invalid_source` 机制）。处理、授权检查（`shadow_check` 带 `user_id`）、发布、反馈（`feedback_* ` 带 `user_id`；回放游标 `cloud_feedback_replay/<user>`）都用 U。
- 单活任务规则不变；`max_jobs` 按用户计数（`journal` 状态里加 `user_id`，过滤计数）；全局 2001 条 journal 上限保持并**写进文档**（`docs/deployment/PA-MACHINE.md`），作为 owners 总和的硬上限。
- 中继与 `transport.ts` 白名单每个动作加 `user_id`；`publish` 加可选 `usage`（P3-b 用）。

### 7.3 按用户预算
- 预算绑定键 `runtime:<user>`；`MachineBudget` 按用户实例化；`machine_budget_call` 的键加 `user`；`canStart/reserve/settle` 带 user；一个用户的违规（`machine_budget_violation`）只停该用户的准入（`cloud_machine_control/admission/<user>`，保留全局开关作总闸）；`brain-machine-budget migrate --user`；启动对账逐预算（控制台 API `machine-budget-reconcile?user=`）。
- 单篇上界常量导出给 PA（P3-b）：预算文件 `per_article_bound_micro_cny`，由 `configure_machine.py` 校验存在。

### 7.4 按用户可清除（I7，方案 A 的上线条件）
- **写入加密**：含用户内容的字段在写入前用该用户的数据密钥（AES-256-GCM，密钥 32 字节）加密：`versions.snapshot_json`、`state/sources/<key>` 快照文件、`receipts.output/raw_receipt`、`results.output`、`events` 中 `publication`/`feedback` 载荷的内容字段（分析正文、摘要、文章正文）；元数据（id、状态、时间、user_id、哈希）明文。只追加触发器不动：擦除 = 销毁密钥，密文永久不可读，满足 I7 而不违反"只追加"。
- 密钥存放：主机 `/var/lib/osborn-brain/user-keys/<user>.key`（0600，`osborn-brain` 用户），目录**排除**出 `backup_export.py` 的 tar 与内部备份清单；Mac 托管副本 `~/.osborn/brain-cloud-backup/user-keys/<user>.key.cms`（以 owner 备份证书加密），目录 `tmutil addexclusion`，内放 `README-DO-NOT-BACKUP.md`。
- **tombstone 日志**：`/var/lib/osborn-brain/tombstones.log`，每行 `{seq, user, at, prev_hash, hash}`，单调序号 + 哈希链；Mac 副本由 `backup_pull.py pull` 同步（独立于 `.cms`）。
- `erase <user>`（控制台 API `/api/control/machine-erase-user`，需硬暂停且该用户无活动任务）：销毁主机密钥 → 向 Mac 请求销毁托管副本并等待签名确认（`backup_pull.py destroy-user-key --user`，返回 `{user, destroyed_at, signature}`）→ 追加 tombstone 并同步两份 → 向删除账本写 `brain_tombstone {subject, seq, log_head_hash}`（P3-d）→ 四条件齐备才向 PA 回执（PA 把 seq 写入 `user_deletion.brain_tombstone_seq`）；任一步失败停在该步、可重入。
- **恢复水位**：恢复手册在恢复会话内（选定备份之后、启动之前，15 分钟内）从账本读 `brain_tombstone_head → {max_seq, log_head_hash}` 写入 `/etc/osborn-brain/deletion-watermark.json`；`runtime.ts` 启动时要求文件存在、取得时间 ≤ 15 分钟、本机 tombstone 日志 `max_seq ≥ 水位 seq` 且该序号处哈希相等；否则拒绝启动（fail closed）。不与备份自身记录比较。
- CI 演练（扩展 `HOST-REBUILD` 演练）：两个 owner、两份预算 → 销毁一方密钥 → 恢复备份 → 断言该用户内容读不出、另一方可读 → 水位过旧拒绝启动 → 正常水位启动。

### 7.5 规模提示（给 owner）
P3-c 是整个项目最大的一块：改 schema/配置/安装/中继/传输/worker/预算/存储加密/备份/恢复/演练/文档 ≈ 12 个文件组，且触及 Brain 的只追加存储模型。§9 决定 6 已选方案 A；若实施中发现加密写入与现有演练冲突过大，回退选项是方案 B-lite（同主机第二实例：第二个 systemd 单元、第二个系统用户、第二套凭据与 socket），其隔离/预算/备份/擦除边界天然分开，但要双份运维。本文按方案 A 写。

## 8. P3-g：上线顺序与验收（§6.3）

1. Brain 排空、对账、硬暂停（控制台 API）。
2. 部署 PA（P3-a/b/d/e/f 合并；协议 1 仅对 A 有效）。
3. 安装 Brain 新版本（P3-c，含中继）。
4. `configure_machine.py` 加 B（与第三位用户）及预算；在 PA 注册 `brain_worker` 主体 `tenant_scope={users:[A,B,C]}`，Brain 改用该主体令牌；删除 `BRAIN_MACHINE_WORKER_TOKEN`。
5. 逐预算对账，恢复准入；`BRAIN_MACHINE_ENABLED/BRAIN_READING_ENABLED/BRAIN_DAILY_LOOP_ENABLED` 切 `allowlist`。
6. 验收：B 在 Reader 授权第一篇 → 任务只在她的队列、费用只记她的预算（PA `user_spend_ledger` 与 Brain 预算一致）、A 的预算不变；A 的今日阅读照常；B 的今日推送到她的 Telegram（需她先 `/link`）；跨租户用例在信任边界基线为 `refused`；擦除演练在预览环境完成四条件。

## 9. 文件所有权（并行实现用）

- P3-a：`apps/web/app/api/lib/brain-cloud/{contract,http}.js`、`lib/auth/resolve-user.js`（新增函数）、`lib/auth/api-token.js`、测试 `brain-cloud-*.test.js`。
- P3-b：`brain-cloud/http.js` 入队/发布分支（与 P3-a 同一文件 → **同一个子代理做 a+b**）、`lib/llm/admission.js`（meter 常量）、Reader 文案。
- P3-d：Brain 仓 `ops/deletion-ledger/*`；PA `lib/brain-reading/ledger.js` + 迁移 `user_deletion.brain_tombstone_seq`。
- P3-e：迁移 `supabase/migrations/2026102*_brain_reading_tenancy.sql`、`lib/brain-reading/{http,control,runtime,policy,daily}.js`、`brain-policy-*`/`brain-today`/`brain-reading-daily` 路由、`lib/brain-today.js`。
- P3-f：`scripts/trust-boundary/*`（集成者）。
