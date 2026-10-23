# Brain 分析费用对账（`brain-spend-reconcile`）—— 实施规格

2026-10-22。上位设计：`docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md` §4（P3-b 核销："对账任务（新 cron `brain-spend-reconcile`，按用户）读取 Brain 的 `machine_budget_call` 证据（协议 2 新操作 `usage_report`，幂等）核销或释放。未知结果永远保留。"）、§1 I8-B。前置已合并：#150 P3-ab（`20261022130000`）、#152 P3-d（`20261022150000`）；Brain #69 P3-c（worker 端 `usage_report` 发送器，`src/cloud-machine/worker.ts #reportUsage`）。

审计：Codex gpt-6-astra medium。r1 → 0 P1 / 4 P2 / 2 P3（撤销授权的用户被漏掉；跨 attempt 夹具走不通；删除测试误解围栏与兜底释放的归属；并发测试不覆盖结清/删除竞争；候选查询缺 `user_id` 与 busy 计数策略；"无限额行即无预留"不成立），全部已吸收进下文（标 r1）。r2（规格 + 实现 + 测试）→ NO_P1_P2，2 P3（`busy` 由两个快照相减不精确 → 改为逐条取锁精确计数；缺"错误 attempt 的证据不能结清"的测试 → 已加），已吸收（标 r2）。Codex review（gpt-6.1-sol low）：无回归。

## 0. 现状（2026-10-22 代码地图，`origin/main` 89371064）

`brain_analysis` 计量项的预留在入队时建立（`brain_machine_access('enqueue')` → `spend_reserve`），之后在以下路径已经**同事务**结清，本包不改它们：

| 路径 | 迁移位置 | 结果 |
|---|---|---|
| `publish` 带 `usage`（协议 2） | `20261022130000:486-503` | `spend_settle(total)` + 写 `usage(job,attempt)` |
| `usage_report`（任何终态任务，当前 attempt） | `:381-397` | `spend_settle(total)` + 写 `usage`；非当前 attempt 只写 `usage` |
| `report(bound_exceeded)` 二次 / `SPEND_LIMIT` | `:426-436` | `spend_release` |
| 未领取任务过期 / 漂移 / 撤销；"领取即拒绝"（`v_fresh`） | `:284-285, :365, :449-460` | `spend_release` |
| 擦除回执 `aborted_jobs`（有 usage 核销、无 usage 释放）+ 兜底全释放 | `20261022150000:470-492` | 该用户不留任何 `reserved` |

**因此仍会长期停留在 `reserved` 的情形**（本包的对象）：

1. `report(error_code)` 置 `failed` 时**保留预留**（`:444`），等待 Brain 的 `usage_report`。Brain 只对"有调用记录（`calls.length > 0`）"的任务发送 `usage_report`（worker `#reportUsage`）；在**调用提供方之前**就失败的任务（`invalid_source`、`provider_auth`、`quota`、`dependency_unavailable`、`validation` 的部分情形）永远没有证据，预留永久占用该用户的限额。
2. 已领取但未 `start` 的任务被 `held`（源漂移、授权撤销、过期）：`:449-452` 只在未领取或 `v_fresh` 时释放，已领取的保留（harness 第 300 行"held claimed job keeps the reservation"）。
3. 协议 1 的 `publish` 不带 `usage`：预留保留，等 `usage_report`（`:488-489`）。
4. `usage` 行存在于当前 attempt、但账本仍 `reserved`（理论上不可达，作为对账不变量保留）。

PA 无法主动读取 Brain 主机（worker 拉取模型，主机无入站），所以"读取 Brain 的证据"在 PA 侧的可见形式只有 `brain_machine_private.usage` 与 `execution`（`start` 在**每次提供方执行之前**写入，`worker.ts:85,944`）。

## 1. 不变量

- **R1 证据优先**：当前 attempt 存在 `usage` 行 → 以其 `total_micro_cny` 结清（`spend_settle`）。
- **R2 未始即释**：任务处于终态（`held` / `failed` / `revoked`）且该任务**没有** `execution` 行（从未 `start`，提供方从未被调用）→ `spend_release`。`execution` 以 `job_id` 为主键、跨 attempt 保留：只要任何一次 attempt 启动过就不满足 R2。
- **R3 未知永远保留**：终态任务有 `execution` 行而无当前 attempt 的 `usage` → 保留并计数（`unknown`），不设时限释放，不按上界结清。
- **R4 已发布无证据保留**：`published` 且无 `usage`（协议 1）→ 保留并计数（`awaiting_evidence`）。
- **R5 活任务不动**：`pending` / `claimed` → 跳过（`live`）。
- **R6 只动自己的账**：只处理 `user_spend_ledger.user_id = p_user AND meter = 'brain_analysis' AND state = 'reserved'` 且 `job.user_id = p_user` 的行；账本与任务用户不一致 → 计数 `mismatch`，不动。
- **R7 幂等、可重入、不阻塞 worker**：每轮对一条预留最多一次状态变化；任务行以 `FOR UPDATE SKIP LOCKED` 锁定（与 `brain_machine_access` 同序：先 job 后 ledger），被 worker 持锁的任务计数 `busy`，下一轮再处理。
- **R8 删除保持**：RPC 经 P6-a `account_erase_private.wrap(..., 'user', NULL)` 包装；删除中的用户由 `hold()` 以 `ACCOUNT_DELETION_PENDING` 拒绝，cron 计 `deleting`，不算失败；擦除扫描（`account_erase_step`）自己清空该用户的预留。
- **R9 不泄露内容**：RPC 返回只有计数与金额，不返回任务 id、预留 id、用户 id；cron 日志同样。

## 2. 变更

### 2.1 迁移 `supabase/migrations/20261022160000_brain_spend_reconcile.sql`（+ 同名 rollback）

模板：`20261017120000_brain_daily_health.sql`（幂等 DO 块：依赖检查 → 已包装则 NOTICE 返回 → 未包装的 public 函数存在则异常 → CREATE → REVOKE/GRANT service_role → `wrap`）。依赖检查：`brain_machine_private.job.spend_reservation_id`、`brain_machine_private.usage`、`brain_machine_private.execution`、`public.spend_settle(uuid,bigint)`、`public.spend_release(uuid)`、`account_erase_private.wrap`。

`public.brain_spend_reconcile(p_user uuid) RETURNS jsonb`，`VOLATILE SECURITY DEFINER SET search_path=''`：

```
for c in  select j.id from job j ⋈ ledger l on l.reservation_id = j.spend_reservation_id
          where j.user_id = p_user and l.state='reserved' and l.meter='brain_analysis' order by j.id   -- 一个快照
  candidates += 1
  select j.id, j.state, j.attempt, j.spend_reservation_id from job j where j.id = c.id for update skip locked
  if not found → busy += 1, continue        -- r1 P3-1 / r2 P3-1：逐条取锁，busy 精确等于被 worker 持锁的行（与 brain_machine_access 同序：先 job 后 ledger）
  select * into g from ledger where reservation_id = c.spend_reservation_id for update   -- 取锁后重读
  if g 不存在 or g.state <> 'reserved'   → continue（两次读之间已被结清）
  if g.user_id <> p_user or g.meter <> 'brain_analysis' → mismatch（不动）
  elsif usage(job, c.attempt) 存在       → spend_settle(rid, total)   → settled, settled_micro_cny
  elsif c.state in ('pending','claimed') → live
  elsif c.state = 'published'            → awaiting_evidence
  elsif execution(job) 不存在            → spend_release(rid)         → released, released_micro_cny
  else                                   → unknown（最早 created_at 的年龄 → unknown_oldest_hours，整小时）
orphan := 该用户 'brain_analysis' 的 reserved 行中没有任何 job 引用的数量（不动）
```

`spend_settle` / `spend_release` 返回 `ok <> true` 时不抛出：计 `failed`，继续（一条账的失败不阻塞其他账）。返回：`{ok:true, candidates, settled, settled_micro_cny, released, released_micro_cny, unknown, unknown_oldest_hours, awaiting_evidence, live, busy, orphan, mismatch, failed, checked_at}`。

`p_user IS NULL` → `INVALID_INPUT`（22023）。**不以 `user_spend_limit` 是否存在做任何提前返回**（r1 P3-2：账本外键到 `auth.users`，删掉限额行不会删预留）。

**`public.brain_spend_reconcile_users() RETURNS uuid[]`**（r1 P2-1）：`STABLE SECURITY DEFINER`，service_role 专用、无用户参数（登记 `reviewed`）：所有 `meter='brain_analysis' and state='reserved'` 账本行的 `distinct user_id`（排序）。cron 以它为目标集合，而不是 `feature_grant_users('brain_machine')`——授权被撤销的用户的预留同样要对账。它在包装 DO 块之外用 `CREATE OR REPLACE` 创建（无需删除保持：不带用户参数、只返回 id）；rollback 一并删除。

### 2.2 路由 `apps/web/app/api/brain-spend-reconcile/route.js`（GET，cron）

模板：`brain-machine-health/route.js`。`cronAuth` → 401；`BRAIN_SPEND_RECONCILE=off` → `{ok:true,status:'disabled'}`；用户来自 `rpc('brain_spend_reconcile_users')`（r1 P2-1；不可用或非数组 → 503 `reconcile_unavailable`；只接受 uuid、去重、小写）；逐用户 `rpc('brain_spend_reconcile',{p_user})`；错误消息含 `ACCOUNT_DELETION_PENDING` → `deleting`，其他错误或 `ok<>true` → `failed_users`，都不停止其他用户；汇总计数相加，`unknown_oldest_hours` 取最大；`users>0 && checked===0 && deleting<users` → 503（全部用户都在删除中不是故障）。响应与日志只含计数（R9），忽略任何查询参数（`?user_id=` 不改变目标集合）。

### 2.3 调度 `apps/web/vercel.json`

`{"path":"/api/brain-spend-reconcile","schedule":"50 2 * * *"}`（每日一次，UTC 02:50，避开 01:20 的健康检查与 00:40–01:40 的 grain worker 槽）。

### 2.4 信任边界

- `apps/web/scripts/trust-boundary/rpc-registry.json`：`"public.brain_spend_reconcile(p_user uuid)": {"audience":"service"}`；`account_erase_inner.brain_spend_reconcile(p_user uuid)` 条目 `reviewed: "P6-a wrapper; no API role may execute it"`（与 `brain_daily_health` 同式）；`public.brain_spend_reconcile_users()` 条目 `audience: service` + `reviewed`（无用户参数、只返回 id）。
- `http-cases.mjs` `NOTES`：`'/api/brain-spend-reconcile': 'CRON_SECRET scheduler route; counts only'`。
- `baseline.json`：由 `node apps/web/scripts/test-trust-boundary.mjs --update-baseline` 生成的新条目（http:/api/brain-spend-reconcile:GET:{anon,B,inbox,B+inbox} 与 rpc 条目），逐条检查为 `pass`。

### 2.5 CI

`.github/workflows/knowledge-reader.yml` 在 "Brain erase channel PostgreSQL gates" 之后加 "Brain spend reconcile PostgreSQL gates: `node apps/web/scripts/test-brain-spend-reconcile-db.mjs`"；vitest 已覆盖新单测。

## 3. 测试（TDD 顺序）

### 3.1 单测 `apps/web/__tests__/brain-spend-reconcile-cron.test.js`（模板 `brain-reading-daily-cron.test.js`）
1. 无 cron 鉴权 401；`BRAIN_SPEND_RECONCILE=off` → disabled，不调任何 RPC。
2. 用户列表来自 `brain_spend_reconcile_users`（含重复、大小写、非 uuid 项 → 去重/小写/丢弃）：按序各调一次 `brain_spend_reconcile`；计数相加、`unknown_oldest_hours` 取最大；响应不含用户 id；`?user_id=attacker` 被忽略。
3. 一个用户 RPC 返回 `ACCOUNT_DELETION_PENDING` → `deleting=1`，其余照常，200；抛其他错误 → `failed_users=1`，消息不进响应；`ok<>true` → 503 当所有用户都失败；全部用户都在删除中 → 200。
4. 用户列表 RPC 失败/抛错 → 503 `reconcile_unavailable`；所有用户都失败 → 503；零用户 → 200 `users:0`。

### 3.2 DB harness `apps/web/scripts/test-brain-spend-reconcile-db.mjs`（模板 `test-brain-machine-tenancy-db.mjs` 的夹具：`createDatabase`、`article`、`enqueue/claim/start/report/usage_report`）
- 权限：anon/authenticated 不能执行两个函数；`account_erase_inner.brain_spend_reconcile` 任何 API 角色不能执行；`wrapped_pair_ok` 为真；`NULL` 用户 → `INVALID_INPUT`；无限额行的陌生用户 → 全零。
- 用户列表：有未结预留的用户才出现；撤销限额行后仍出现（见下）。
- R3：claim → start → `report(outcome_unknown)` → 对账 `unknown=1`，账本仍 `reserved`，`unknown_oldest_hours=0`；再跑一次相同（幂等）；账本 `created_at` 回拨 30 h → `unknown_oldest_hours=30`；之后 `usage_report` 到达 → SQL 结清（不是对账器）→ 对账全零。
- R1：started → `report(validation)` → 直接 `INSERT usage(attempt 1)`（账本仍 reserved 的人工夹具）→ `settled=1`、`settled_micro_cny=total`、账本 `settled`；幂等。
- R2：claim（不 start）→ 源漂移 → `job` 返回 HELD、账本 `reserved`（现状）→ 对账 `released=1`（金额 = 上界）；claim → `report(invalid_source)` 未 start → `released=1`；claim → `revoke` → `released=1`。
- attempt（r1 P2-2）：已 start 的 attempt 报 `bound_exceeded` → `BRAIN_REPORT_CONFLICT`（API 禁止），改报 `outcome_unknown` → `unknown`；未 start 的 attempt 升至 attempt 2（同一预留、金额升到新上界）→ `live`；attempt 2 领取后 `report(quota)` 未 start → `released`（金额 = 升后上界）；**损坏夹具**：给从未 start 的失败任务直接插入 `execution` 行 → `unknown`，不释放。
- 错误 attempt 的证据不能结清（r2 P3-2）：未 start 升到 attempt 2 → attempt 2 领取、start、`report(quota)` → 提交 attempt 1 的零调用 `usage_report`（只写 usage 行，不结清）→ 对账 `unknown=1`、预留保留；attempt 2 的证据到达 → 结清。
- 无限额行（r1 P3-2）：删除 A 的 `user_spend_limit` 后对账照常释放、列表仍含 A。
- R4：协议 1 publish（无 usage）→ `awaiting_evidence=1`，不动；`usage_report` 后全零。
- R5：pending / claimed 活任务 → `live`，不动。
- R6：B 的对账看不到 A 的任何预留；人工把 A 任务的 `spend_reservation_id` 指向 B 的预留 → A：`mismatch=1` + 自己原预留成 `orphan=1`，两边账本不动；B 不变；指回后 R2 释放。
- 孤儿：直接插入一条无任务引用的 reserved 行 → `orphan=1`，不动。
- R7：另一连接持有任务行锁（`FOR UPDATE` 开着的事务）→ `busy=1`、账本不动；释放后下一轮处理。
- 竞争（r1 P2-4，两连接、两种顺序）：(a) worker 的 `usage_report` 在途（已锁任务行、账本已结清未提交）→ 对账 `busy=1`，提交后账本恰好结清一次、对账无事可做；(b) 对账在途（unknown 保留、持任务行锁）→ `usage_report` 等待（≥1 s，无死锁）后结清一次；(c) 对账在途释放一个从未 start 的任务 → 迟到的带调用 `usage_report` 得 `USAGE_CONFLICT`，账本保持 `released`、不写 usage 行（协议违规被暴露而非掩盖）。
- R8（r1 P2-3）：对账在途（共享咨询锁）→ 擦除的排他咨询锁等待（≥1 s）；`user_deletion` 行存在（`fenced` 与更后的步）→ `ACCOUNT_DELETION_PENDING`；列表仍含该用户（路由计 `deleting`）；B 不受影响；删除记录后恢复。兜底释放属于 `brain_erase_receipt`（`20261022150000:491-499`），由 `test-brain-erase-channel-db.mjs` 覆盖，本 harness 不重复。
- 返回形状只含规定键；序列化文本不含任何 uuid。
- 幂等重放迁移（`wrapped` 行数不变）、rollback 删除两半与用户列表函数、再次应用。

### 3.3 信任边界
`node apps/web/scripts/test-trust-boundary.mjs --update-baseline`，确认新增条目全部 `pass`，差异只含新增。

## 4. 不做

- 不改 `usage_report` / `publish` / 擦除回执的结清语义。
- 不按时限释放"未知"预留，不按上界结清（上位设计："未知结果永远保留"）；owner 若要人工处理，`unknown` 计数与 `unknown_oldest_hours` 是信号，人工路径是 `spend_release` 的运维调用（不在本包）。
- 不向用户发 Telegram 告警：已由 `docs/superpowers/specs/2026-10-23-brain-spend-unknown-alert-design.md` 并入 `brain-machine-health` 第三段（本包不变）。
- 不处理 `llm_text` / `embedding` 计量项（翻译流的对账是另一包）。

## 5. 文件所有权

`supabase/migrations/20261022160000_brain_spend_reconcile.sql`、`supabase/rollbacks/20261022160000_brain_spend_reconcile.sql`、`apps/web/app/api/brain-spend-reconcile/route.js`、`apps/web/__tests__/brain-spend-reconcile-cron.test.js`、`apps/web/scripts/test-brain-spend-reconcile-db.mjs`、`apps/web/vercel.json`、`apps/web/scripts/trust-boundary/{rpc-registry.json,http-cases.mjs,baseline.json}`、`.github/workflows/knowledge-reader.yml`。
