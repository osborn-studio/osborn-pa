# 第 3 阶段：第二位用户的 Brain（方案 A）—— 实施规格

2026-10-21。上位设计：`docs/superpowers/specs/2026-10-09-second-user-design.md` §6（Brain）、§7（每日精选与学习）、§3.5（准入）、§9 决定（方案 A、A 付 B 记账、B 的 Brain 累计 50 元、针对 B 的学习建议只有 A 可见）。前置已完成：P0-a…P0-h、P6-a、第 1 阶段邀请（#143–#146，2026-10-20/21 已上线）。本文把 §6/§7 落到可执行的工作包，按 PA 仓与 Brain 仓分开。
审计：Codex gpt-6-astra r1 → 10 P1（今日推送会把 A 的卡片发给 B；新 RPC 签名绕过删除保持包装；PA 的删除状态机不接受 Brain 回执；加密漏掉 artifacts 与中间文件；存量明文无法靠"以后加密"擦除；擦除没有持久化意图；tombstone 序号非全局唯一；预留未与任务原子绑定；上界与核销未定；legacy 回退可撤销吊销）+ 6 P2（运营者/租户矩阵自相矛盾；单例迁移缺租户初始化与清理；空 claim 破坏轮转；反馈回放越过异租户事件；预算记录只部分按用户、journal 容量未提前判定；备份清单与恢复水位设计与现有 backup.ts 冲突、每次启动都要水位会让普通重启失败）+ 1 P3（"本月"措辞）。全部并入 §3–§8。r2 → 4 P1（`enrolled` 写进 `user_deletion` 会把活跃用户当作删除中；删除围栏挡住擦除回执；A 的 tombstone 能冒充 B 的回执；存量迁移漏掉文件系统明文）+ 3 P2（上界未钉在任务上；矩阵禁止 A 管理自己的 Brain；"无主体"缓存会延长 legacy 接受），已并入 §3.1、§4、§5、§6、§7.4。r3 → 3 P1（`account_erase_step` 两个分支仍不接受 `erased`；账本契约缺 `op_id`；`policy_operation.actor` 外键不接受服务主体）+ 4 P2（`spend_reserve` 不能增额；空轮询占 journal 容量；密钥销毁后崩溃无恢复路径；scheduler 权限矛盾且 `evaluate` 未定义），已并入 §4、§5、§6、§7.2、§7.4。r4 → 2 P1（擦除通道仍被功能开关 / grant / 撤销主体排除挡住；在线擦除不围栏运行中的 worker）+ 3 P2（`claim unique(job_id)` 与 `attempt+1` 冲突；两条链的哈希契约未定义；`usage` 可选与摘要结构不明），已并入 §3.1、§4、§5、§7.2、§7.4。r5 → 3 P2（已完成 op 的回执不能重放；增额未同步更新任务上界与版本；围栏确认不能依赖被拒的 `report`），已并入 §3.1、§4、§5、§7.4。r6 → 2 P2（`execution` 不可变，usage 需单独的只追加表；`aborted_jobs` 未进回执契约与白名单），已并入 §4、§5、§7.4。r7 → 2 P2（新 `usage` 表无删除归属；擦除时 `aborted_jobs` 可能覆盖已发布任务），已并入 §4、§5。r9 → 1 P2（删除后未知费用没有可执行的终结路径），已并入 §5 擦除通道。r10 → 1 P2（携带 usage 的未完成任务也要在回执事务内核销），已并入 §5。r11 → 1 P2（`held/revoked` 任务的预留未纳入分流），已并入 §5。r12 → 1 P2（费用收尾只遍历 `aborted_jobs`，漏掉未领取与被替代 attempt 的预留），已并入 §5。r8 → 2 P2（擦除回执按当前 attempt 校验会阻塞历史 attempt；`usage` 单独摘要未定义），已并入 §4、§5。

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
- `authorizeWorker(request, deps)` 改为：从 bearer 解析 `service_principal(kind='brain_worker')`（`api-token.js resolveServicePrincipal`），返回 `{ principalId, users: tenant_scope.users }`。
- **legacy 回退的精确条件**（r1 P1-10）：只有当 `BRAIN_MACHINE_WORKER_TOKEN` 已设置**且**数据库中从未注册过任何 `brain_worker` 主体（`select count(*) from service_principal where kind='brain_worker'` 含已撤销的 = 0，**每次接受 legacy 前都实时查**，不缓存；只有"已永久关闭"这个结果可以缓存为粘性 true）时，bearer 与 env 相等才视为 `{ users: [OWNER_USER_ID] }`，并记 `principal_observation(provenance='legacy_brain_worker')`。一旦注册过主体，回退永久关闭：撤销、查库失败、未命中都返回 `scope_denied`，绝不回落。P3-g 第 4 步注册主体后删除 env。测试：注册后撤销主体而 env 仍在 → 拒绝；数据库不可用 → 拒绝。
- `resolve-user.js:143` 的"多租户拒绝"保留给用户路由；新增 `resolveWorkerPrincipal()`（只在 brain-cloud 使用）允许 `users.length ≥ 1`。用户路由的解析链不变。
- 删除期间（`account_erase` 持有）该用户从 `tenant_scope` 消失（已有行为），worker 对该用户的**普通**操作返回 `scope_denied`；唯一例外是擦除通道（§5：`erase_pending`/`erase_receipt`）。**分流位置**（r4 P1-1）：`brain-cloud/http.js` 在读出操作名后、在 `authorizeWorker`、`BRAIN_MACHINE_ENABLED` 开关、用户 feature grant 这三项检查**之前**，把这两个操作交给独立的 `authorizeEraseChannel(request)`：它用 bearer 的 token-hash 直接查 `service_principal`（**不**经 `resolveServicePrincipal`，后者排除已撤销主体），允许 `revoked_at` 非空的主体，但只放行 `brain_erase_op.principal_id = 该主体` 且 `state IN ('erase_pending','erased')` 的 op（`erase_pending {}` 只列出 `erase_pending` 的；`erase_receipt` 对 `erased` 的 op 允许**完全相同元组**的重放并返回持久化的原结果 `{ok:true, replayed:true}`，元组不同 → 拒绝，r5 P2-1）；不查开关、不查 grant、不查 `tenant_scope`。测试：grant 已移除、`BRAIN_MACHINE_ENABLED=off`、最后一个租户删除导致主体被自动撤销——三种情况下回执仍被接受；其他操作在这些情况下仍被拒。

### 3.2 协议 2
- 请求头 `X-PA-Machine-Protocol: 2`。无头或 `1` = 协议 1。
- 协议 2：每个操作体必须含 `user_id`（UUID），白名单每项加 `user_id`；`exact()` 照旧拒绝多余键。`claim` 在协议 2 下**不再**由 PA 选用户，而是 Brain 指定 `user_id`（公平轮转在 Brain 侧）。**attempt 模型**（r4 P2-1）：`job.attempt integer not null default 1`；`claim` 表改 `unique(job_id, attempt)`（迁移：现有行 `attempt=1`），不可更新/删除的触发器不变；`claim` 响应带 `attempt`，`start / report / publish` 体必须带 `attempt` 且等于 `job.attempt`，否则 `ATTEMPT_MISMATCH`（旧 attempt 的 `report/publish` 重放只返回该 attempt 的原结果，不能影响新 attempt）；`bound_exceeded` 增额成功后 `job.attempt += 1`、`state='pending'`，下一次 claim 用新 `request_id` 产生 `(job_id, attempt=2)` 的新 claim 行。测试：增额后重新领取成功；延迟到达的旧 attempt `report` 被原结果重放、不改新 attempt。
- 协议 1：只允许 `tenant_scope.users` 恰好为 `[OWNER_USER_ID]` 的主体（或迁移期 env 令牌）；其他主体用协议 1 → `protocol_required`（409）。P3-g 后协议 1 下线。
- `recipe` 保持 `'pa-brain-machine/1'`：`contract.js:3` 拆成 `RECIPE='pa-brain-machine/1'` 与 `TRANSPORT_VERSIONS=[1,2]`；`result.recipe` 校验不变；数据库 check 不变。
- 响应：所有协议 2 响应回显 `user_id`；Brain 侧 `validatePaSource` 据此校验（P3-c）。

### 3.3 按用户执行
- `http.js:49,56,60` 的 `p_user` 改为校验后的 `user_id`；`featureEnabled('BRAIN_MACHINE_ENABLED', user_id)` 按目标用户；会话分支（Reader 的 enqueue/authorize）允许任何持有 `brain_machine` 授权且通过开关的会话用户，`p_user = session user`。
- 生产 `BRAIN_MACHINE_ENABLED` 现值 `owner`：P3-g 切到 `allowlist`（B 由 grant 放行），不改代码。

### 3.4 测试
- 单元：主体解析（单租户/多租户/被删除用户隐藏/撤销）、协议 1 与 2 的白名单矩阵（每个操作 × 有/无 `user_id` × 头 1/2）、`user_id ∉ scope → scope_denied`、A 的 `job_id` 配 B 的 `user_id` → SQL 层 `BRAIN_NOT_FOUND`（用本地 PG 跑真实 RPC）、迁移期 env 回退只解析到 owner 并被观测。
- 信任边界（P3-f）：worker fixture。
- 删除保持包装（r1 P1-2）：任何新签名或改签名的 `p_user` RPC 必须按 `20261012100000` 的生成器方式处理：改**内层实现**（`account_erase_inner.*`）而不是替换公开函数；新签名生成新包装（actor 与 user 两个保持）；旧重载 `DROP`；`rpc-registry.json` 与基线同步。测试：迁移连跑两次幂等；在删除保持期间调用每个改动的 RPC 都被挡。

## 4. P3-b：`brain_analysis` 准入（PA）

- **原子绑定**（r1 P1-8）：预留在 `brain_machine_access(action='enqueue')` 的 SQL 事务内进行：去重判定之后、创建任务之前调用 `spend_reserve(p_user, 'brain_analysis', p_bound, p_request_id := job.id, p_attempt_no := 1)`，预留 id 写入 `job.spend_reservation_id`；去重命中已存在任务 → 不新建预留；`SPEND_LIMIT` → 事务回滚、返回 `{ok:false, code:'SPEND_LIMIT'}`，不创建任务。任务过期（`expires_at` 未 claim）与 `report(error_code)` 的释放/保留在同一 RPC 内按 `job.spend_reservation_id` 执行，与 claim 用同一行锁串行。
- **上界**（r1 P1-9）：Brain 的 `canStart` 为一篇预留**两次**调用的最坏值；PA 的上界 = `2 × per_call_ceiling_micro_cny`，由 Brain 预算文件导出 `per_article_bound_micro_cny`（= 2 × 单次调用上限，按该预算的 tariff 与 `MAX_REPORTED_OUTPUT_TOKENS` 计算，带 `bound_version`），通过 `claim` 响应/`brain_machine_model` 上报写入 PA 的 `runtime_model`（按用户）；PA 没有该值时**拒绝入队**（`BRAIN_BOUND_MISSING`），不用 env 默认值。
- **上界钉在任务上**（r2 P2-5）：`job.bound_micro_cny` 与 `job.bound_version` 在入队事务内与预留一起写入；Brain `claim` 响应携带二者，worker 执行前比较自己当前 `2 × per_call_ceiling`：若大于任务上界 → `report(error_code='bound_exceeded')`，PA 在同一事务内调用**新 RPC** `spend_reserve_raise(p_reservation_id, p_new_upper_bound_micro_cny)`（r3 P2-1；现有 `spend_reserve` 对同一 `(request_id, attempt_no)` 只重放不加额，不能复用）：锁该用户该计量的 `user_spend_limit` 行 → 要求预留处于 `reserved` 且新上界 ≥ 旧上界 → 用 `delta = new - old` 做限额检查 → 原地 `UPDATE reserved_micro_cny`（**同一个 reservation id**，不开第二笔）→ 返回 `{ok, remaining}`；限额不足 → `SPEND_LIMIT`，PA 释放预留、任务 `failed(SPEND_LIMIT)`，不重排。`bound_exceeded` 的新上界与版本的可信来源：`report` 体带 `{bound_micro_cny, bound_version}`，PA 要求它等于该用户 `runtime_model` 最近一次 `brain_machine_model` 上报（Brain 在 `report` 之前必须先上报新模型），不等则拒绝 `report`（`BOUND_SOURCE_MISMATCH`）。重复 `report` 按 `(job_id, attempt)` 幂等；增额成功的**同一事务**同时写 `job.bound_micro_cny = 新上界`、`job.bound_version = 新版本`、`job.attempt += 1`、`state='pending'`（r5 P2-2），旧 attempt 的原始上界/版本保存在该 attempt 的 `claim` 行供重放；只允许一次（第二次 `bound_exceeded` → `failed`）；核销仍按 `job.spend_reservation_id`，`usage.basis_version` 比对的是**当前** `job.bound_version`。测试：增额后重新领取 → 执行 → 发布核销成功。预算迁移必须在硬暂停、无 pending 任务时进行（已是迁移前置）。
- **核销**：协议 2 的 `publish` 体带 `usage: { calls: [{ input_tokens, output_tokens, cost_micro_cny }], total_micro_cny, basis_version }`；**协议 2 下 `usage` 必填**（r4 P2-3）：`result.digest = sha256(canonical_json({analysis, usage}))`（`analysisDigest` 改签名，协议 1 保持 `sha256(analysis)`），HTTP 校验、SQL 不可变重放、Brain 侧 `validatePaSource` 三处同步；校验规则：每条 `cost_micro_cny ≥ 0`、`Σ calls.cost == total_micro_cny`、`basis_version == job.bound_version`，否则拒绝发布（`USAGE_INVALID`）并保留预留；只改 usage 的重放 → 摘要不符 → 拒绝；PA 在 `publish` 事务内 `spend_settle(reservation, total)`，并把 `usage` **插入新的只追加表** `brain_machine_private.usage(job_id, attempt, usage jsonb, usage_digest, created_at, primary key(job_id, attempt))`；**`usage_digest = sha256(canonical_json(usage))`**（r8 P2-2）是 usage 的独立摘要，publish、擦除回执 `aborted_jobs`、对账 `usage_report` 三条路径都用它比对；`result.digest` 继续绑定 `{analysis, usage}`，两者并存（r6 P2-1；`execution` 在 `start` 时已插入且 `immutable_execution` 禁止更新，不能复用）；重复 `publish` 的重放要求 `usage` 行的 `usage_digest` 与本次一致，否则 `BRAIN_IMMUTABLE`。测试：publish 响应丢失后擦除回执携带相同 usage → 成功；不同 usage → `USAGE_CONFLICT`。**删除归属**（r7 P2-1）：`usage.job_id` 外键到 `job(id)`，归属用户经 job；登记进 `20261012100000` 的删除计划，顺序排在 `job` 之前（与 `result/execution/claim` 同组），`brain_row_owner()` 加该表分支，`immutable_*` 触发器为它加与其他 brain 表一致的窄授权删除分支（仅 `pa.erasure_user` 会话变量命中时允许 DELETE）。测试（真实 PG）：一个用户同时有 publish usage 与擦除回执 usage，整体删除后 `usage` 为空、另一用户的行不变。测试（真实 PG）：`start → publish → 同体重放 → 改 usage 重放被拒`。`report(error_code)` → 保留预留；对账任务（新 cron `brain-spend-reconcile`，按用户）读取 Brain 的 `machine_budget_call` 证据（协议 2 新操作 `usage_report`，幂等）核销或释放。未知结果永远保留。
- `SPEND_LIMIT` 的用户文案："Brain 分析额度已用完（累计 50 元）"——累计，不自动重置（r1 P3-17）；`brain-cloud/http.js` 对 `SPEND_*` 不再压成 `machine_unavailable`，单独透传码。
- A 的 `brain_analysis` 行从"记账"改为生效限额；数值建议 300 元累计，与 Brain 预算文件一致，由 A 在审阅本文时确认。
- 测试：重复授权同一篇只预留一次；额度耗尽 → 不建任务；并发入队只过一次；发布核销 = usage 总额且与 `result.digest` 绑定（篡改 usage → 哈希不符 → 拒绝）；报错保留；过期释放；对账把未知结果按 Brain 证据核销；在 enqueue 与 claim 之间崩溃不会漏预留（事务内）。

## 5. P3-d：删除账本扩展（Brain 仓 `ops/deletion-ledger` + PA `ledger.js` + PA 删除状态机）

- **全局 tombstone 链**（r1 P1-7）：新表 `brain_tombstone(seq bigint primary key, namespace, op_id uuid, subject hex64, prev_head_hash, log_head_hash, created_at, receipt, unique(namespace, op_id))`（r3 P1-2：`op_id` 是持久化列、进链哈希、进返回记录），`seq` 由账本在 namespace 内分配、全局唯一单调；链哈希 `hash = sha256(seq ‖ namespace ‖ op_id ‖ subject ‖ prev_head_hash ‖ log_head_hash ‖ created_at)`。**tombstone 链的 `namespace` 字段固定为字符串 `brain`**（Brain 是生产者；PA `ledger.js` 的 `TOMBSTONE_NAMESPACE` 与 Brain `ledger-client.ts` 的 `BRAIN_NAMESPACE` 必须相等，由 PA 的 `ledger-namespace-contract.test.js` 守护）。写入动作 `tombstone_append { namespace, op_id, subject, expected_prev_head_hash, log_head_hash }`，顺序固定：**先**查 `(namespace, op_id)`：已存在且 `subject/log_head_hash` 相同 → 返回原记录（`replayed:true`，**不**做 CAS 检查，因为链头此时已经前进）；已存在但内容不同 → `LEDGER_CONFLICT`；不存在 → CAS：`expected_prev_head_hash` 必须等于当前链头，否则 `LEDGER_CONFLICT`，通过则插入。返回完整记录 `{seq, namespace, op_id, subject, prev_head_hash, log_head_hash, hash, created_at, receipt}`。读取 `tombstone_head → { max_seq, log_head_hash }` 与 `tombstone_chain { since_seq } → [...]`（恢复手册验证整条连续链）。
- PA `ledger.js` 加 `appendTombstone(user, opId, prevHeadHash, logHeadHash)`（内部算 `subject = HMAC(user)`）、`tombstoneHead()`、`tombstoneChain(sinceSeq)`；回执持久化。Brain 侧 §7.4 第 3 步用同一契约（`op_id` 来自 `erase_op`）。
- **登记历史独立于删除表**（r2 P1-1）：新表 `brain_enrollment(user_id pk, principal_id, enrolled_at, unenrolled_at)`，用户进入/离开 `tenant_scope` 时写；`user_deletion` **只在**擦除开始时才出现该用户的行（现有围栏语义不变）。
- **PA 删除状态机**（r1 P1-3）：`user_deletion.brain_state` 扩展为 `never_enrolled | erase_required → erase_pending(op_id) → erased(seq, receipt)`；`erase_required` 由删除流程在 `brain_enrollment` 有行时置位；进入 `erase_pending` 时 PA 生成 `op_id`、写 `brain_erase_op(op_id, user_id, principal_id, created_at, challenge)`。
- **`account_erase_step` 两个分支改写**（r3 P1-1，`20261012100000:1425–1441`，按 §3.4 的改内层实现方式）：`brain_cleared` 分支——若 `brain_state = 'erased'`（已由 `erase_receipt` 验证并写入）→ **直接通过**，不再按任务 / 账户 / 授权证据重置为 `erase_required`；否则若 `brain_enrollment` 有该用户行、或现有任何一条证据成立 → `erase_required`（若已是 `erase_pending` 则保持，返回 `BRAIN_ERASE_PENDING`）；都没有 → `never_enrolled`。`pa_erased` 分支——接受 `brain_state IN ('never_enrolled','erased')`。状态机**单向**：任何代码路径都不允许把 `erased` 改回其他值（触发器 `brain_state_no_downgrade`）。`erase_receipt` 在 `fenced..brain_cleared` 任一步都可到达并写 `erased`（它不受步序限制，只受 §5 擦除通道授权）。集成测试：`begin → fenced → drained → (receipt 到达) → brain_cleared → pa_erased → auth_erased → ledger_tombstoned → completed` 全链在本地 PG 跑通；没有回执时 `brain_cleared` 返回 `BRAIN_ERASE_REQUIRED/PENDING`。
- **擦除通道**（r2 P1-2）：两个协议 2 操作，**不经过** `tenant_scope` 准入，也**不经过**删除保持包装（它们就是删除流程的一部分，与 `account_erase_*` 同类，在注册表单独标注）：`erase_pending {}` → 返回该 worker 主体名下所有 `erase_pending` 的 `{op_id, user_id, challenge}`；`erase_receipt {op_id, user_id, seq, log_head_hash, receipt, aborted_jobs: [{job_id, attempt, usage?}]}`（`aborted_jobs` 必填，可为空数组；三处白名单——PA `exact()`、中继、Brain `transport.ts`——同步加入，r6 P2-2）。`aborted_jobs` 处理（r7 P2-2，同一事务内 `FOR UPDATE` 锁每个 job）：每项必须 `job.user_id = user_id` 且 `(job_id, attempt)` 在 `claim` 表中存在（历史 attempt 也合法，r8 P2-1），否则整个回执拒绝（`ABORTED_JOB_MISMATCH`）；`attempt < job.attempt`（已被增额替代的旧 attempt，例如 `bound_exceeded` 提交成功但响应丢失）→ 只把它的 `usage`（若有）按 `usage_digest` 幂等插入 `(job_id, attempt)`，**不改写**当前 attempt 与 job 状态；`attempt = job.attempt` 时按 job 当前状态分流——`published`/已核销（publish 已提交但 Brain 没收到响应）→ **保留终态**，若携带 `usage` 则与已有 `(job_id, attempt)` 行的 `usage_digest` 比对，一致则忽略、不一致 → `USAGE_CONFLICT` 拒绝整个回执；`claimed`/`pending` → 置 `failed(tenant_erasing)`；携带有效 `usage` → 插入 `usage` 行并在同一事务 `spend_settle(job.spend_reservation_id, usage.total_micro_cny)`（检查返回 `ok`，失败 → 整个回执拒绝 `SETTLE_FAILED`），这是删除期间唯一的核销路径（r10 P2-1）；**分流以预留状态为准**（r11 P2-1）：任何状态为 `failed / held / revoked / expired` 的任务，只要 `job.spend_reservation_id` 对应预留仍 `reserved`，都按同一规则——携带有效 usage → 插入 `usage` 行 + `spend_settle`；无 usage → `spend_release(reason='account_erase')`；job 状态**不改**（保留 `held/revoked` 语义）；预留已终结（`settled/released`）→ 忽略。**兜底扫描**（r12 P2-1）：处理完 `aborted_jobs` 后，PA 在同一事务内 `SELECT … FOR UPDATE` 该用户所有 `meter='brain_analysis'` 且 `state='reserved'` 的账本行（包括未领取任务、被增额替代的旧 attempt 所对应的当前预留、以及 `aborted_jobs` 未提及的任何任务），逐条 `spend_release(reason='account_erase')` 并计入 `brain.erase_spend` 聚合；回执事务结束时断言该用户无剩余 `reserved` 行（否则 `RAISE` 回滚）。job 状态不改。测试（真实 PG）：未领取任务 + 空 `aborted_jobs` → 预留释放、聚合完整；增额成功丢响应 + 只提交旧 attempt → 当前预留释放、聚合完整；调用后撤销授权（`revoked`）与来源失效（`held`）各一例 → 删除 → 回执携带 usage → 核销 → 聚合审计 → 清表成功。缺 `usage` 的未完成任务只置 `failed`，其预留在**同一事务内** `spend_release(reservation, reason='account_erase')`（r9 P2-1）：删除是终结事件，不再等待对账——`job`、`user_spend_ledger`、`usage` 都会随 `pa_erased` 清表，普通 `usage_report` 在围栏期间被拒，已完成的 op 也只接受原元组重放，所以迟到的费用证据**没有**提交通道（设计决定：对已删除用户，宁可少记费用，不保留任何可关联的对账记录）。唯一保留的是 `audit_log` 一条脱敏聚合事件 `brain.erase_spend {settled_count, settled_micro_cny, released_count, released_reserved_micro_cny}`（不含 job id、不含用户内容），在回执事务内、清表之前写入，供 A 对账 Brain 侧 `machine_budget_call` 总额。测试：调用费用已知 → 回执携带 usage → 核销成功、聚合事件数值正确 → 完整删除；付费调用已发生 → 删除 → 回执缺 usage → 预留释放、清表成功；清表后迟到的 `usage_report` → `scope_denied`，不留行。重放时 `aborted_jobs` 属于回执元组的一部分（同元组才 `replayed:true`）。授权：bearer 必须是 `brain_erase_op.principal_id` 对应的主体（撤销后的主体也允许提交回执，直到该 op 完成）。
- **回执验证元组**（r2 P1-3）：PA 自己计算 `subject = HMAC(user)`（`ledger.js` 同一算法），从账本读 `tombstone_chain` 中 `seq` 那一条，要求 `entry.subject == subject && entry.op_id == op_id && entry.log_head_hash == log_head_hash && entry.receipt == receipt`（账本记录体含 `op_id`），且 `brain_erase_op.op_id` 处于 `erase_pending`；任一不符 → 拒绝并告警。幂等：同元组重放返回同结果（op 已 `erased` 也一样，入口见 §3.1）。测试：用 A 的 seq/receipt 提交 B 的 op → 拒绝；PA 已提交成功、响应丢失、主体随后被撤销，Brain 重试同元组 → `replayed:true`。
- 测试：账本仓——CAS 冲突、重放、链验证、并发追加串行；PA——状态机每条边、非法边拒绝、回执幂等、回执 seq 不在链上 → 拒绝。

## 6. P3-e：阅读循环与策略多租户（PA，§7）

- 迁移 `brain_reading_private.policy`：`singleton` → `user_id uuid primary key`，现有行归 A；`learning_config` 同；`policy_operation` 改 actor 模型（r3 P1-3；现有 `actor uuid references auth.users` 不能容纳服务主体）：`actor_user uuid references auth.users(id) on delete cascade`、`actor_principal uuid references public.service_principal(id) on delete cascade`、`check (num_nonnulls(actor_user, actor_principal) = 1)`、`actor_kind text generated always as (case when actor_user is not null then 'user' else 'service' end) stored`；加 `user_id uuid not null references auth.users(id) on delete cascade`（目标租户，回填 `= 旧 actor`）；主键 `(user_id, runtime_generation, id)`，另建唯一索引 `(coalesce(actor_user, actor_principal), user_id, runtime_generation, id)`。删除规则：目标用户删除 → 该用户全部回执按注册表擦除；actor 用户删除 → 其作为 actor 的行级联删除（审计由 `audit_log` 的脱敏事件保留）；服务主体撤销不删行，主体行只软删（`revoked_at`），避免审计断链。RPC 内部把 `p_actor` 解析成 `(actor_user | actor_principal)` 二选一写入；删除注册表改按 `user_id` 擦除回执。测试：以真实 `scheduler` 主体执行一次会写回执的 pause RPC，外键通过。
- RPC：`brain_policy_access / brain_learning_access / brain_learning_recommend*` 加 `p_user`（目标租户），`p_actor` 由**服务端**从会话/主体解析（路由不信任请求体里的 actor）。授权矩阵（r1 P2-11）：

| 动作 | 自助（非 admin，`p_actor = p_user`） | admin（任何目标，含自己） | `scheduler` 主体 |
|---|---|---|---|
| pause / resume 推荐 | 允许 | 允许，写 `audit_log` | 允许（紧急），写 `audit_log` |
| 标注、看自己的报告 | 允许 | 允许，写 `audit_log` | 拒绝 |
| 策略包激活 / 回滚 | 拒绝 | 允许，写 `audit_log` | 拒绝 |
| 学习建议查看 / 应用 | 拒绝（§9.4：SQL 层按 admin 过滤） | 允许，写 `audit_log` | 拒绝 |
| 修改 `learning_config` | 拒绝 | 允许，写 `audit_log` | 拒绝 |
| 运行评估、写入学习建议 | 拒绝 | 允许 | 允许（`evaluate` 权限，目标 `user_id ∈ scope`） |

admin 的权限**不取决于** `p_actor = p_user`（r2 P2-6）：A 作为 admin 管理自己的 Brain 走 admin 列。评估器身份：`brain-policy-learning` cron 以 `scheduler` 主体运行，`p_actor = 主体 id`、`p_user = 目标`，不再把目标当 actor。其他组合 `FORBIDDEN`。`operator_id` 概念废弃。**服务主体能力**（r3 P2-4）：`service_principal` 加 `capabilities text[] not null default '{}'`，允许值 `policy_control`（pause/resume）、`evaluate`（运行评估、写入学习建议）；SQL 谓词 `brain_principal_can(p_actor, p_cap, p_user)` = 主体未撤销 ∧ `p_cap = any(capabilities)` ∧ `p_user ∈ tenant_scope.users`；矩阵里 `scheduler` 列的两个允许分别对应这两个能力，不是按 `kind` 放行。控制 bearer（`control.js`）登记为 `kind='scheduler', capabilities={policy_control}`；学习 cron 登记为另一个主体 `kind='scheduler', capabilities={evaluate}`，各自 `tenant_scope={users:[A,B,…]}`。测试：只有 `policy_control` 的主体调评估 → `FORBIDDEN`；`evaluate` 主体对 scope 外用户 → `FORBIDDEN`；能力登记通过 `admin_principal_*` RPC（P3-a）管理并写审计。
- **租户初始化**（r1 P2-12）：新 RPC `brain_tenant_init(p_user)`（幂等）为用户创建 `policy`（默认 `enabled=false`，generation 0）与 `learning_config` 默认行；由邀请触发器在授予 `brain_reading` 时调用，并在 P3-g 为现有两位用户补跑；A 的现有行原样归 A。`purge_learning()` 与所有回执/受众谓词改按目标 `user_id`；`policy / learning_config / policy_operation` 登记进删除注册表按 `user_id` 擦除（原"全局策略豁免"删除）。测试：有存量数据的升级、B 首次使用、A 的状态不变。
- 入口 9–12：`brain-reading/http.js:27` 改为 `featureEnabled('BRAIN_READING_ENABLED', identity.userId)`（P0-b2 已对非 owner 返回 `FEATURE_UNAVAILABLE`，保留该码）；`control.js` 控制 bearer 登记为 `service_principal(kind='scheduler', tenant_scope={users:[A]})`，目标用户来自请求体 `user_id ∈ scope`；`brain-policy-pause` 允许任何有 `brain_policy_control` 授权的会话对**自己**操作；`brain-policy-learning` 去掉 `isOwner` 过滤，按授权用户迭代。
- `brain_daily_health(p_user)` 读该用户的 policy 行；所有 `policy where singleton` 锁改 `where user_id = p_user`。
- 今日推送（r1 P1-1）：`brain-today` 的生产者（每日循环）**按用户各自渲染**卡片并带 `user_id` 投递（`brain-today/route.js` 接受 `{ user_id, text, buttons }`，由 `scheduler` 主体调用且 `user_id ∈ scope`）；路由只向该用户的 `telegramDestination(user_id)` 发送，没有绑定则跳过；Redis 键 `…:v1:${user}:${card}`；回执读取与回调授权绑定"发送者 = 该用户的绑定 **且** 卡片属于该用户"。测试：A 的卡片永远不会到 B 的 chat；B 回调 A 的卡片被拒。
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
- `MachineWorker` 持 `owners[]`；每 tick 按 owners **轮转**选用户 U，`claim` 体带 `user_id: U`；claim 尝试是**持久、按租户**的记录，但**不进 journal**（r3 P2-2）：新表 `claim_cursor(user_id primary key, request_id, state in ('idle','claiming'), updated_at)`，每个租户一行、原地覆盖，不计入 2001 条 journal 容量；响应确认为空（`{ok:true, job:null}`）→ 该行回到 `idle`（不留 `empty` 记录，只在指标里计数）并轮到下一用户；响应返回任务 → 在同一事务里写 journal 任务记录并把 cursor 置 `idle`；响应未知（超时/网络）→ 保持该租户的 `claiming`，下次用同一 `request_id` 重试同一租户，不切换（r1 P2-13）；重启后按 cursor 恢复。journal 只记真实任务。测试：超过 2001 次空轮询后仍能领取真实任务。`validatePaSource(s, U)` 要求 `s.job.user_id === U` 且响应回显 `user_id === U`；不等 → `validation` 搁置（现有 `invalid_source` 机制）。处理、授权检查（`shadow_check` 带 `user_id`）、发布、反馈（`feedback_* ` 带 `user_id`；回放游标 `cloud_feedback_replay/<user>`）都用 U。反馈回放（r1 P2-14）：响应的 `user_id` 与页内每个事件的 `user_id` 都必须等于 U，任一不符 → 整页 fail closed（不写、不推进游标、记 `validation`）。
- 单活任务规则不变；`max_jobs` 按用户计数（`journal` 状态里加 `user_id`，过滤计数）；全局 2001 条 journal 上限保持并**写进文档**（`docs/deployment/PA-MACHINE.md`），作为 owners 总和的硬上限。
- 中继与 `transport.ts` 白名单每个动作加 `user_id`；`publish` 在协议 2 下**必带** `usage`（§4，缺失 → PA 拒绝）。

### 7.3 按用户预算
- 预算绑定键 `runtime:<user>`；`MachineBudget` 按用户实例化；**所有**预算记录（config/total/call/violation/closed/reconciliation/migration）的键都加 `user`，预算 id 在 owners 间唯一（配置校验，r1 P2-15）；`canStart/reserve/settle` 带 user；一个用户的违规只停该用户的准入（`cloud_machine_control/admission/<user>`，保留全局开关作总闸）；`brain-machine-budget migrate --user`；启动对账逐预算（控制台 API `machine-budget-reconcile?user=`）。迁移：现有无 `user` 的 total/states/call 记录在升级时标为 A（一次性、幂等、有校验）。容量：准入时先算 `Σ owners 的 journal 任务记录数 + 处于 claiming 的 cursor 数` 是否 < 2001（空轮询不占容量，§7.2），不够则拒绝新 claim 并告警，避免撞 `journal_limit`。
- 单篇上界常量导出给 PA（P3-b）：预算文件 `per_article_bound_micro_cny`，由 `configure_machine.py` 校验存在。

### 7.4 按用户可清除（I7，方案 A 的上线条件）

**原则**：擦除 = 销毁密钥；只追加触发器不动；一切含用户内容的**持久**字节在落盘前都必须是密文。

- **加密面清单**（r1 P1-4，实施前先用脚本枚举并写进文档，CI 用哨兵验证）：`versions.snapshot_json`、`state/sources/<key>` 快照文件、`receipts.output/raw_receipt`、`results.output`、`events` 中 `publication/feedback/source_access` 载荷的内容字段、`artifacts/*/artifact.json`（提供方输出、策展结果、引文）、`wiki_revisions`/`owner_judgments` 的文本列、所有临时中间文件。中间文件（`processor.ts:31-39` 的明文 intake）改为：从 PA 收到的正文直接加密写入 `state/intake/<job>.enc`，处理时在内存解密；启动时清理 `state/intake/` 残留。元数据（id、状态、时间、`user_id`、哈希）明文。
- **加密格式**：AES-256-GCM，每条记录随机 nonce，AAD = `{table, row_id, user_id, key_version}`；密文记录头 `{v:1, user_id, key_version}`，便于清单与恢复判定。
- **密钥与托管**：主机 `/var/lib/osborn-brain/user-keys/<user>/<key_version>.key`（0600）；目录排除出 `backup_export.py` 的 tar、`runtime.ts:513-524` 的内部备份清单与 `HOST-REBUILD` 的任何归档；Mac 托管副本 `~/.osborn/brain-cloud-backup/user-keys/<user>/<key_version>.key.cms`（owner 备份证书加密，`tmutil addexclusion`，目录内 README）。密钥创建、托管同步、恢复导入、擦除都是**串行化的操作记录**（见下）。
- **存量明文迁移**（r1 P1-5、r2 P1-4，P3-c 的第一步，硬暂停下执行）：不能改写只追加表，所以建**新存储** `brain.v2.sqlite` + **新文件树** `state.v2/`：逻辑复制（保持所有 id、顺序、哈希链语义；事件按原序重放写入，内容字段加密；`state/sources/*` 快照、`artifacts/*/artifact.json`、任何 intake 残留逐个加密写入 `state.v2/`，保持相同逻辑路径）→ 校验（行数、每条逻辑记录与每个文件的明文哈希与原件一致）→ 切换 → 旧库、旧 `state/`、`artifacts/`、所有内部备份、所有 `.cms` 导出、配置回滚副本**销毁**并记录 → 对幸存文件系统与首份新备份做哨兵扫描（CI 与现场各一次）。之后不可回滚到明文时代（文档写明）。A 的擦除保证从这一刻起成立。
- **tombstone 日志与两条链**（r4 P2-2，命名固定）：**本地链**在 `/var/lib/osborn-brain/tombstones.log`，每行 `{op_id, user, key_version, at, prev_local_hash, local_hash}`，`local_hash = sha256(canonical_json({op_id,user,key_version,at,prev_local_hash}))`（规范化 JSON：键排序、无空白、UTF-8）；本地链**不含 seq**，提交后不改写。账本返回的 `seq` 与账本 `hash` 作为**独立确认行**追加到同一文件：`{confirm_for: op_id, seq, ledger_hash}`（不进本地哈希）。**账本链**在 §5：`log_head_hash` 字段就是客户端提交时的 `local_hash`，账本 `hash` 是账本自算的链哈希；`tombstone_head` 返回 `{max_seq, hash, log_head_hash}`，CAS 比较的是账本 `hash`（`expected_prev_head_hash` = 上次 `tombstone_head().hash`）。恢复验证：本地链连续 ∧ 每条已确认行的 `local_hash` 等于账本对应 `seq` 的 `log_head_hash` ∧ 账本链连续。测试向量：连续两次擦除；追加成功但响应丢失（重放得同 seq）；Mac 副本随 `backup_pull.py pull` 同步。
- **擦除操作**（r1 P1-6、r4 P1-2）：`erase <user>` 先持久化 `erase_op {op_id, user, key_version, challenge, steps:[]}`（主机 + Mac 各一份）；**第 0 步（在线围栏）**：向运行中的 worker 发 `tenant_fence(user)`（控制 socket；worker 不在线则直接视为完成）——worker 把该租户 `admission=closed`，取消其活动任务（本地中止执行、不再发起任何 PA 普通操作；**不**依赖 `report`，因为删除期间普通操作已是 `scope_denied`，r5 P2-3），丢弃该租户的内存密钥、正文、intake 缓存与反馈回放页，待异步回调全部排空后回复确认；**确认条件只有三项**：本地执行已停止、异步回调已排空、敏感内存已清理。被中止任务的取消 / 费用证据在第 4 步随 `erase_receipt` 的 `aborted_jobs:[{job_id, attempt, usage?}]` 一并经擦除通道提交，PA 据此把这些任务置 `failed(tenant_erasing)` 并保留预留待对账。只有收到确认（或 worker 确认不在线且启动时会先读 `erase_op` 保持围栏）才记第 0 步。测试：活动任务执行中 + scope 已移除 + 功能开关关闭 → 完整擦除跑通。操作锁扩展为同时覆盖 worker 的 claim 路径（worker 每次 claim 前读 `erase_op` 列表，有未完成 op 的租户跳过）。然后按步推进，每步幂等可重入：
  1. 主机销毁密钥（覆写 + unlink，并再次确认 worker 无该租户内存密钥），记步；
  2. 向 Mac 请求销毁托管副本：`backup_pull.py destroy-user-key --op-id --user --key-version --challenge`，返回签名 `{op_id, user, key_version, challenge, destroyed_at, signature}`（owner 备份私钥签），主机校验签名与 challenge 后记步；
  3. 向账本 `tombstone_append`（CAS，§5）得 `seq`，本地日志回填并同步 Mac 副本，记步；
  4. 向 PA 发 `erase_receipt {op_id, user, seq, log_head_hash, receipt, aborted_jobs}`（§5；`aborted_jobs` 来自第 0 步持久化在 `erase_op.steps[0]` 里的中止清单），PA 置 `erased`，记步。测试：携带非空 `aborted_jobs` 的擦除；响应丢失后重放同元组 → `replayed:true`；publish 提交成功但回包丢失 → 用户删除 → 回执把该任务列入 `aborted_jobs` → 任务仍 `published`、回执成功；`bound_exceeded` 增额提交成功但响应丢失 → 用户删除 → 回执携带 attempt 1 的中止项 → 回执成功、job 状态不变。
  任一步失败停在该步；重跑从该步继续；与密钥创建/托管/恢复/`remove-owner` 共用一把操作锁。故障注入测试覆盖每条边界与丢失确认。
- **恢复**（r1 P2-16）：`backup.ts` 清单改 v2：对密文记录按**密文**哈希校验（明文哈希不可得），字段 `cipher:true`；`backup_pull.py drill` 用幸存密钥解密一条记录证明可用性；恢复脚本写 `/etc/osborn-brain/restore-session.json {restored_at, backup_id}`，**只有存在该文件**时启动才要求水位（普通重启不要求）：从账本读 `tombstone_chain`，验证本地日志整条连续链、链头相等、且**所有有 tombstone 的用户都没有密钥被导入**（导入前比对，拒绝导入已擦除用户的托管副本）；通过后删除 `restore-session.json`。**启动顺序**（r3 P2-3）：任何水位 / 密钥检查之前先扫描持久化的 `erase_op`：存在 `steps` 未到第 4 步的 op → 该租户围栏保持关闭（不领取、不处理、不回放），由 `brain-erase resume <op_id>`（独立命令，与运行时共用操作锁、可在服务拒绝启动时单独执行；运行时启动也会自动尝试一次）从记录的下一步继续；无密钥、无 tombstone、但有未完成 erase_op 因此是**正常的恢复中状态**，不是异常。随后才区分已擦除（有 tombstone 或已完成 erase_op）与密钥意外缺失（无 tombstone 且无 erase_op）：后者拒绝启动并报警，不视为擦除。故障注入测试：在第 1 步后、第 2 步后、第 3 步后分别杀进程，重启或 `resume` 后 op 完成、PA 收到回执、链一致。RTO 以"服务可用"计（含 Mac 与账本不可达时的处置），演练记录。
- CI 演练（扩展 `HOST-REBUILD`）：两个 owner、两份预算 → 存量迁移 → 擦除一方（含故障注入）→ 恢复备份 → 断言该用户所有加密面（含 artifacts、备份归档）读不出哨兵、另一方可读 → 水位过旧/链不连续拒绝启动 → 正常启动。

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
