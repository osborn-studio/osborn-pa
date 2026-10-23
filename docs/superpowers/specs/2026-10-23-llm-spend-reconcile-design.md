# 翻译流 / 嵌入费用预留对账（`llm-spend-reconcile`）—— 实施规格（W4）

2026-10-23。上位：`docs/superpowers/plans/2026-10-23-osbornpa-improvement-program.md` §3.4；前例：`2026-10-22-brain-spend-reconcile-design.md`（#155，`brain_analysis` 计量项）；被推迟的重试：`2026-10-18-llm-provider-learnings-design.md` §10 第 4 条（#162："结算失败……没有本流程内的恢复，落到 W4"）。本包就是那个重试，不含别的。

审计：Codex gpt-6.1-sol low，r1 → 0 P1 / 3 P2 / 2 P3，r2 → 0/1/3，r3 → 0/1/2，r4 → NO_P1_P2（3 P3），逐轮结论与吸收见文末 §8。实现后 `codex review --base origin/main`（gpt-6.1-sol low）：无回归。DB harness 183 项，信任边界门差异为 33 行新增、全部 `pass`。

## 0. 现状（`origin/main` 62a0a558 代码地图）

### 0.1 预留从哪来、什么时候结清

`llm_text` 与 `embedding` 两个计量项的预留由 `admission.js admitAttempt` 在**每次提供方尝试之前**建立（`spend_reserve`，上界 = 输入字节上界 × 价格 + `max_tokens` × 价格），结果由调用方的 `settle / release / keep` 句柄决定：

| 情形 | 句柄 | 账本结果 |
|---|---|---|
| 非流式成功 / 计费失败（有 token） | `settle(actual)` | `settled` / `overrun` |
| 4xx `auth` / `bad_request`（提供方拒绝，不可能计费） | `release()` | `released` |
| 超时、网络、5xx、无 usage 的失败、输出不可用 | `keep()` | **`reserved`（不动）** |
| 流式：`finish()` 带提供方最终 usage 帧（#162 之后） | `settle(actual)` 当场 | `settled` |
| 流式：无 usage 帧；提供方在流中报错；客户端断开 | `keep()` | **`reserved`** |
| `settle()`/`release()` 的 RPC 失败（`once()` 先 `closed = true`，失败只记日志）；超过 `SETTLEMENT_WAIT_MS` 的慢 RPC 交给 `keepAlive` 继续执行，只有进程在它完成前被回收才丢失 | — | **`reserved`** |
| 进程在 `finish()` 之前被杀（部署、超时、崩溃） | — | **`reserved`，且 `usage` 行也没写** |

所以长期留在 `reserved` 的行有四类来源：（a）句柄有意 `keep`（结果未知）；（b）结算 RPC 失败而 usage 行已写；（c）进程被杀，usage 行也没写；（d）预留在准入超时后才落库（`reserve` 已超出调用方等待窗口，提供方**从未**被联系）。

### 0.2 后果有多大

`spend_reserve / spend_status` 只统计 `window_start = 当前窗口` 的行（`user_spend` 迁移）：

- `day` 窗口（owner 引导值：`llm_text` 50 元/日、`embedding` 10 元/日）：前一个 UTC 日的 `reserved` 行**不再占用今天的额度**，只是账本里永远悬着；
- `total` 窗口（admin 可设；第二用户若按总额度开通）：`reserved` 行**永久占用**额度，随泄漏累积。

另外 `used`（`settled` + `overrun`）永远不含 `reserved` 与 `released`——**释放一条预留不会让任何已入账金额减少**，它只撤掉"在途占用"。结清则会把金额加入 `used`。

### 0.3 `llm_private.usage` 与账本的关联键（本包的关键事实）

`usage` 表没有预留 id 列，但有 `(call_id, attempt)`；账本有 `UNIQUE (request_id, attempt_no)`：

- **`llm_text`（`client.js complete`）**：`spend_reserve(request_id = callId, attempt_no = n + 1)`，`usage.add({ call_id: callId, attempt: n })`——同一个 `callId`，`attempt = attempt_no - 1`。**有可靠键**：`usage.call_id = ledger.request_id AND usage.attempt = ledger.attempt_no - 1`，`user_id` 也都写入（`usage.user_id = ledger.user_id`）。
- **`embedding`（`embed.js callEmbeddings`）**：`requestId: randomUUID()` 与 `call_id: randomUUID()` 是**两个不同的随机数**。**没有可靠键**。最小的加法修复：**不加列、不改迁移**，`callEmbeddings` 生成一次 `const callId = randomUUID()`，同时用于 `requestId` 和 `usage.call_id`（`attempt_no = 1`、`attempt = 0`，与 `llm_text` 同式）。纯代码改动，向后兼容（`call_id` 本来就是任意 uuid）。**修复之前建立的 `embedding` 预留无法关联**——见 §2.9 对它的处理。
- `usage` 无唯一约束，同一 `(call_id, attempt)` 理论上可有多行（`usageRecorder` 失败后不重试，但 sink 非幂等）；`cost_micro_cny` 可为 NULL（token 未知）；`usage(call_id, attempt)` 无索引（只有 `at`、`task+at`、`user+at`）。

## 1. 对账规则（不变量）

对象：`user_spend_ledger.user_id = p_user AND meter IN ('llm_text','embedding') AND state = 'reserved'`。**绝不处理 `brain_analysis`**（#155 拥有）。

记某条预留 g 的**证据** E(g) = `llm_private.usage` 中 `call_id = g.request_id AND attempt = g.attempt_no - 1` 的全部行。

- **L1 有定价证据 → 按记录结清。** E(g) 中 `cost_micro_cny IS NOT NULL` 的行的取值唯一（`count(DISTINCT) = 1`），且 E(g) **全部行**通过 L7 检查（`user_id = g.user_id`，`task` 与计量项一致）（`embedding` ⇔ `task = 'embed'`，`llm_text` ⇔ `task <> 'embed'`）→ `spend_settle(g, cost)`。**与年龄无关**（用量行就是这次尝试的最终金额；`spend_settle` 对同金额幂等，与客户端的当场结算竞争安全）。结果 `settled` / `overrun`（超上界按实际入账，沿用 `spend_settle`）。
- **L2 可证明未计费 → 释放。** E(g) 非空、没有定价行、且**每一行**的 `error_class IN ('auth','bad_request')`（与客户端 `release()` 的判据完全相同：4xx 凭据/参数拒绝）→ `spend_release`。这是客户端那次失败的 `release` RPC 的重试；与年龄无关。
- **L3 无任何证据且已过最长请求寿命 → 释放。** E(g) 为空且 `g.created_at < clock_timestamp() - interval '24 hours'` → `spend_release`，计入 `released_unevidenced`。论证见 §2。
- **L4 无证据但还年轻 → 保留。** E(g) 为空且不足 24 h → `young`（用量行由 `after()` 在响应之后写入，进程可能仍在飞行或刚结束）。
- **L5 有证据但无法定价 → 保留并计数（证据受保护，见 §3.1 保留期）。** E(g) 非空、没有定价行、且并非全是 L2 的类别（超时、网络、5xx、`aborted`、`truncated` 等 token 未知的失败；这些正是客户端有意 `keep` 的"提供方可能已计费"）→ `unknown`，报告最老一条的年龄 `unknown_oldest_hours`。**不按时限释放，不按上界结清**（沿用 Brain "未知即保留"，这里仅限"有一条用量行证明进程活着看到了含糊结果"的情形）。
- **L6 证据自相矛盾 → 保留并计数。** 定价行金额不唯一 → `ambiguous`。
- **L7 只动自己的账。** E(g) 中有 `user_id IS DISTINCT FROM g.user_id` 的行，或 `task` 与计量项不符 → `mismatch`，不动。
- **L8 幂等、可重入、跳过忙行。** 每轮对一条预留最多一次状态变化。**只有可操作的行才被加锁**（见 L11）：逐条按主键 `SELECT … WHERE reservation_id = rid FOR UPDATE SKIP LOCKED`（不带状态过滤）：取不到锁即该行被别的事务持有，精确计 `busy`，下一轮处理；取到锁后**在锁内重新分类**，仍可操作才动手，状态已不是 `reserved`（已被结清）则略过（`spend_settle / spend_release` 自己也锁同一行，同事务内可重入）。对账不取 `user_spend_limit` 行锁（锁序：对账只锁账本行；`spend_reserve` 先限额行后账本，不交叉，无反转）。行锁持有到事务结束，客户端的 `spend_settle / spend_release` 可能因此短暂等待（受它们自己的 2 s `lock_timeout` 约束）；因为每次调用最多锁 1000 行且都只做一条 UPDATE，事务通常是毫秒到百毫秒级。持续被别的事务占住的行不保证被处理（它的持有者结束后即可被处理）。
- **L9 删除保持。** `public.llm_spend_reconcile(uuid)` 经 `account_erase_private.wrap(..., 'user', NULL)` 包装；删除中的用户由 `hold()` 以 `ACCOUNT_DELETION_PENDING` 拒绝，cron 计 `deleting`。
- **L10 不泄露内容。** 返回只有计数与金额；cron 日志同；不含 request_id、reservation_id、用户 id。
- **L11 集合式分类 + 有界加锁（防饿死、防长事务）。** 先用**一条无锁的集合查询** `llm_private.llm_reconcile_scan(p_user)` 对该用户全部 `reserved` 的 `llm_text/embedding` 行分类（`LEFT JOIN LATERAL` 按 `usage(call_id, attempt)` 索引取证据，不加锁）：`settle`、`release_unbilled`、`release_old` 为**可操作**；`mismatch`、`ambiguous`、`unknown`、`young` 是**保留**，它们只被**聚合计数**（含 `unknown_oldest_hours`），既不加锁也不进入循环。只有可操作行按 `created_at, reservation_id` 进入加锁循环，**每次调用最多处理 1000 个可操作行**（多出的置 `truncated = true`，下一日继续）。因此保留行的数量不影响可操作行是否被处理，也不增加持锁量；一次调用的写入与持锁都 ≤ 1000 行；无需游标。（`failed` 即 `spend_settle/release` 在持锁后仍返回非 ok——按其契约不会发生，作为告警信号计数；它消耗迭代预算但永远不会是常驻行。）

## 2. L3 释放规则的论证（须经 Codex 接受）

**性质声明（r1 P2-3）：L3 不是"可证明安全"的对账，而是一条有明确代价、有界、可观测的豁免政策：对没有任何用量痕迹且已过最长请求寿命的预留，放弃回收它的可能花费。** 下面论证为什么这个豁免是对的，以及它的代价。

1. **最长寿命是确定的。** 一次调用的客户端寿命：`deadline_ms ≤ 280 000 ms`（`validate.js` 上限），路由 `maxDuration ≤ 300 s`，`embed` 默认 10 s，每次尝试 `attempt_timeout_ms ≤ 120 s`。24 小时约为其 290 倍：之后不可能有活着的客户端等着结清这条预留（句柄随请求死亡）。客户端放弃一个请求并不证明提供方立刻停止执行，但提供方对单次补全/嵌入的执行都有分钟级的自身上限；24 小时远超任何现实的提供方侧寿命——这是**假设**，已写明。
2. **这条行不再有别的信息来源。** 用量行由同一个请求在响应后写入（`after()`）；24 小时后没有行，意味着进程在写之前就死了、写失败了，或预留在准入超时后才落库而提供方从未被联系（§0.1 d）。没有任何独立的异步补交者（Brain 有：主机的 `usage_report`，所以那里"未知永远保留"才有意义）。
3. **迟到的证据：接受。** 用量写入（`llm_usage_record` 单条 INSERT）与账本结算是两个事务；对账只在"此刻查不到匹配行"时才释放。一条 24 小时以上的预留要出错，需要一个延迟了 24 小时以上才开始或提交的用量写入——不是现实情形，但不依赖"不可能"：即使发生，`spend_settle` 对 `released` 返回冲突、账本不动（已有契约）；我们**不**提供补记路径——这正是"豁免"的含义。测试里把这个行为固定下来（释放后晚到的用量行：账本保持 `released`，下一轮对账不再触及）。
4. **代价有界且如实上报。** 释放只撤掉在途占用（§0.2），`used`（已入账）不变。可能被豁免的花费 = 进程在提供方已计费之后、写用量行之前死亡的那些请求的真实成本。正常定价下它不超过各条预留的上界之和（上界 = 输入字节上界 × 价格 + `max_tokens` × 价格）；若价格表错误，实际成本可超上界（`overrun` 路径存在），那部分本来就在任何对账之外。每次运行上报 `released_unevidenced` 与 `released_unevidenced_micro_cny`，owner 能看到被豁免的总量。对 `total` 窗口，释放会重新开放对应额度——这是豁免的直接效果，也是为什么要上报总量。
5. **保留的代价是无界的。** `total` 窗口里这类行永久占用额度（用户被自己的泄漏逐步封死，且无人工路径——`spend_release` 是运维调用）；`day` 窗口里它们只是永远悬在账本里，无信息价值。
6. **替代方案与为何不选：**
   - *永久保留*（Brain 规则）：见 5，没有补交者，保留没有收益；
   - *在上界结清*：把"可能从未联系过提供方"的预留算作真实花费（准入超时后落库、进程被杀在 `fetch` 之前）；对 `total` 窗口凭空消耗额度；与"`used` 只含有据可查的金额"相悖；
   - *7 天*（计划 §3.4 草案）：对 1–2 没有增益，只推迟回收。
7. **有证据但无法定价（L5）为什么不同样释放。** 那种行存在，说明进程在场并看到"含糊"结果（超时 / 5xx / 网络：提供方**可能**已计费，客户端当时就是有意 `keep`）。这与"没有任何痕迹"不同：证据存在但不足以判断，保留并上报 `unknown`，由 owner 决定（运维调用 `spend_release`）。刻意的保守不对称；若 owner 愿意把它也按年龄释放，只需在 L5 加同样的 24 小时条件——列入"待 owner 决定"。
8. **保留期不能把 L5 悄悄变成 L3（r1 P2-1）。** `llm_usage_retention()` 会删除超过 180 天的用量行，使一条仍 `reserved` 的 `unknown` 在 180 天后"无证据"并被释放。因此迁移同时重定义 `llm_usage_retention()`：用量行**只要仍对应一条 `reserved` 的账本行就不删除**（`NOT EXISTS (… ledger.request_id = usage.call_id AND ledger.attempt_no = usage.attempt + 1 AND ledger.state = 'reserved')`），其余行为不变；rollback 恢复原函数体。保护范围仅限仍有预留的关联证据；长期未解决的 `unknown / ambiguous / mismatch` 会让这部分用量行的数量随之增长（容量成本，由 `unknown` 计数与 owner 的 `spend_release` 运维调用收敛）。
9. **旧 `embedding` 预留（修复前建立、`call_id ≠ request_id`）。** 它们的用量行存在但无法关联，会被 L3 当作"无证据"释放：这是 3 的豁免政策的一个特例，其中 `used` 不变（§0.2），它们本来就没有任何结清路径（本包之前没有对账）。接受；`released_unevidenced` 计数会如实包含它们。

## 3. 变更

### 3.1 迁移 `supabase/migrations/20261023120000_llm_spend_reconcile.sql`（+ 同名 rollback）

模板：`20261022160000_brain_spend_reconcile.sql`（幂等 DO 块：依赖检查 → 已包装则 NOTICE 返回 → 未包装的 public 函数存在则异常 → CREATE → REVOKE/GRANT service_role → `wrap`）。依赖检查：`llm_private.usage(call_id, attempt, cost_micro_cny, error_class, user_id, task)`、`public.user_spend_ledger`、`spend_settle(uuid,bigint)`、`spend_release(uuid)`、`account_erase_private.wrap`。

另加（加法）：索引 `CREATE INDEX IF NOT EXISTS usage_call ON llm_private.usage (call_id, attempt)`——对账按单条预留查证据，没有它每条是全表扫描；以及重定义 `public.llm_usage_retention()`（§2.8：不删除仍对应 `reserved` 账本行的用量行；签名、授权、返回形状不变，`CREATE OR REPLACE` 保留既有授权）。

`public.llm_spend_reconcile(p_user uuid) RETURNS jsonb`，`VOLATILE SECURITY DEFINER SET search_path=''`：

```
scan := llm_private.llm_reconcile_scan(p_user)      -- 无锁；每行 (reservation_id, created_at, reserved_micro_cny, action, cost)
         action 由证据 E 决定：
           n_other_user>0 or n_wrong_task>0                         → mismatch
           n_priced>0 and n_distinct_cost=1                         → settle (cost)
           n_priced>0                                               → ambiguous
           n>0 and n_unbilled_class=n                               → release_unbilled
           n>0                                                      → unknown
           n=0 and created_at < clock_timestamp() - 24h             → release_old
           else                                                     → young
candidates := |scan|
mismatch/ambiguous/unknown(+oldest)/young := 从 scan 聚合（保留行：不加锁）
for each r in scan where action in (settle, release_unbilled, release_old) order by created_at, reservation_id limit 1001:
  if iterations >= 1000 → truncated := true; exit     -- 第 1001 条只用来判断 truncated，不取锁
  iterations += 1                                     -- 在取锁之前递增：busy、已结清、锁内改判都消耗迭代预算，所以持锁数 ≤ 1000
  select * into g from ledger where reservation_id = r.reservation_id for update skip locked     -- 不带状态过滤
  if not found → busy += 1; continue                       -- 行不会被删除：删除由擦除保持排除
  if g.state <> 'reserved' → continue                      -- 两次读之间已被结清
  (action, cost) := llm_reconcile_scan(p_user, g.reservation_id)   -- 锁内重新分类（同一函数、同一规则）
  case action
    settle            → spend_settle(rid, cost) → ok ? settled += 1, settled_micro_cny += cost : failed += 1
    release_unbilled  → spend_release(rid)      → ok ? released += 1 ... : failed += 1
    release_old       → spend_release(rid)      → ok ? released += 1, released_unevidenced += 1 ... : failed += 1
    其余（锁内发现证据变了）→ 按该类别计入 mismatch/ambiguous/unknown/young
```

`spend_settle / spend_release` 返回 `ok <> true` 不抛出：计 `failed`，继续。`llm_private.llm_reconcile_scan(p_user uuid, p_rid uuid DEFAULT NULL)` 是 `STABLE SECURITY INVOKER SET search_path=''` 的内部函数（`llm_private` 模式，对 PUBLIC/anon/authenticated/service_role 全部撤销，只被本函数的实现调用；锁内重分类是外层 VOLATILE 函数里的一条**独立**调用，不复用初始扫描结果）。取舍：候选窗口是"最老的 1001 个可操作行"，若最老的行持续被别的事务占锁（只发生在客户端结算在途的毫秒级），后面的空闲可操作行要等下一轮；不宣称忙行存在时也保证后续推进；`candidates` 定义为扫描到的 `reserved` 行数（含 busy 与快照后被结清的行，因此不保证等于各分类计数之和）；`released_micro_cny` / `released_unevidenced_micro_cny` 是**被释放的预留金额**，不是已知的真实花费。返回：`{ok:true, candidates, settled, settled_micro_cny, released, released_micro_cny, released_unevidenced, released_unevidenced_micro_cny, unknown, unknown_oldest_hours, young, busy, mismatch, ambiguous, failed, truncated, checked_at}`。`p_user IS NULL` → `INVALID_INPUT`（22023）。不以限额行是否存在做任何提前返回。

**`public.llm_spend_reconcile_users() RETURNS uuid[]`**：`STABLE SECURITY DEFINER`，service_role 专用、无用户参数：所有 `meter IN ('llm_text','embedding') AND state='reserved'` 的 `distinct user_id`（排序）。cron 以它为目标集合，与功能授权无关。

### 3.2 路由 `apps/web/app/api/llm-spend-reconcile/route.js`（GET，cron）

模板：`brain-spend-reconcile/route.js`。`cronAuth` → 401；`LLM_SPEND_RECONCILE=off` → `{ok:true,status:'disabled'}`；用户来自 `rpc('llm_spend_reconcile_users')`（不可用或非数组 → 503 `reconcile_unavailable`；只接受 uuid、去重、小写）；逐用户 `rpc('llm_spend_reconcile',{p_user})`；`ACCOUNT_DELETION_PENDING` → `deleting`，其他错误或 `ok<>true` → `failed_users`，都不停止其他用户；计数相加，`unknown_oldest_hours` 取最大，`truncated` 取或；`users>0 && checked===0 && deleting<users` → 503。响应与日志只含计数；忽略查询参数。`maxDuration = 60`。

### 3.3 调度 `apps/web/vercel.json`

`{"path":"/api/llm-spend-reconcile","schedule":"25 3 * * *"}`（UTC 03:25；已占用：`:40` 每小时 grain worker、`10 0`、`20 1/7/13/19`、`50 2`、`30 4`、`15 4`；03:25 空闲）。

### 3.4 代码：`embed.js` 共用 id

`callEmbeddings` 用同一个 `callId` 同时作 `requestId` 与 `usage.call_id`。单测断言两者相等。（唯一一处非对账改动，是 §0.3 的前提。）

### 3.5 信任边界 / CI / 文档

- `rpc-registry.json`：`llm_private.llm_reconcile_scan(p_user uuid, p_rid uuid)` → `internal` + `reviewed`（`enumerate.mjs` 不排除 `llm_private`，撤销权限也要登记；只能经持有删除保持的对账实现调用）；`public.llm_spend_reconcile(p_user uuid)` → `service`；`account_erase_inner.llm_spend_reconcile(p_user uuid)` → `internal` + `reviewed`；`public.llm_spend_reconcile_users()` → `service` + `reviewed`。
- `http-cases.mjs` `NOTES`：`'/api/llm-spend-reconcile'`。
- `baseline.json`：`node apps/web/scripts/test-trust-boundary.mjs --update-baseline`（`lockf -k /tmp/pa-trust-gate.lock`），差异只含新增 `pass`。
- `.github/workflows/knowledge-reader.yml`：在 "Brain spend reconcile PostgreSQL gates" 之后加 "LLM spend reconcile PostgreSQL gates"。
- `docs/operations/2026-10-11-spend-admission-rollout.md`：追加 2026-10-23 更新段（对账已存在、开关、部署顺序、指标含义）。**部署顺序：先部署代码（`embed.js` 共用 id，无害），再应用迁移**，这样迁移之后新建的 `embedding` 预留全部可关联。

## 4. 测试（TDD 顺序）

### 4.1 单测
- `apps/web/__tests__/llm-spend-reconcile-cron.test.js`（模板 `brain-spend-reconcile-cron.test.js`）：401 / 关闭开关不碰数据库；用户列表去重/小写/丢弃非 uuid，按序各调一次，计数相加，`unknown_oldest_hours` 取最大，`truncated` 取或，不回显 id，忽略 `?user_id=`；`ACCOUNT_DELETION_PENDING` → `deleting`，其他错误 → `failed_users` 且消息不进响应，全部失败 → 503，全部在删除 → 200；用户列表失败 → 503；零用户 → 200。
- `embed` 现有单测扩展：断言 `spend_reserve` 的 `p_request_id` 等于写入的 `usage.call_id`。

### 4.2 DB harness `apps/web/scripts/test-llm-spend-reconcile-db.mjs`（模板 `test-brain-spend-reconcile-db.mjs`；`createDatabase` 从真实迁移链建库）
夹具直接用 `spend_reserve` 建预留（`llm_text` / `embedding`）、`llm_usage_record` 写用量（走与生产相同的 RPC），回拨 `created_at` 模拟年龄。
- 权限：anon/authenticated 不能执行两个函数；`account_erase_inner.llm_spend_reconcile` 任何 API 角色不能执行；`wrapped_pair_ok`；`NULL` → `INVALID_INPUT`；陌生用户全零。
- L1：定价用量行 → `settled` 且金额一致；超上界 → `overrun`；幂等；与客户端当场结算同金额的竞争（先结清再对账 → 无事可做；对账先结清、客户端随后 `spend_settle` 同金额 → `replayed`）。`embedding` 同。
- L2：`error_class='auth'` / `'bad_request'` 且无成本 → 立即释放（不看年龄）；`timeout` 无成本 → `unknown`，保留，年龄上报；混合类别（auth + timeout）→ `unknown`。
- L3/L4：无用量、23 h → `young`；25 h → 释放且计 `released_unevidenced`、金额等于上界；`used` 不变（`spend_status` 前后对比）；`total` 窗口下释放后额度恢复；`day` 窗口前一日的行同样释放。
- L5/L6/L7：`ambiguous`（两条不同成本）；他人 `user_id` 的用量行或 `task` 与计量项不符 → `mismatch`；`user_id IS NULL` 的用量行 → `mismatch`。
- 键：`attempt = attempt_no - 1`（attempt_no=2 配 attempt=1 才匹配；attempt 0 的行不会结清 attempt_no=2 的预留）。
- 租户隔离：B 的对账看不到 A 的预留；A 的用量行不会结清 B 的预留。`brain_analysis` 预留永远不被触碰（含超龄的）。
- 限额行已删除仍可对账；`llm_spend_reconcile_users()` 只含有 `llm_text/embedding` 在途预留的用户，不含只有 `brain_analysis` 的。
- 有界加锁与防饿死（r1 P2-2 / r2 P2-1）：1005 条可释放的旧预留 → 第一次 `released=1000, truncated=true`，第二次处理剩余 5；**3000 条 `unknown`（最老）在前 + 之后的可结清/可释放行** → 后面的行在同一次调用中被处理，且这 3000 条没有被加锁（对账事务进行中，另一连接对全部 3000 条 `SELECT … FOR UPDATE NOWAIT` 批量成功——保留行不进入加锁循环）；锁内重新分类用同一个 helper 的单行模式：测试直接断言单行模式与列表模式对同一行的结论一致（无痕迹且已老 → `release_old`，证据到达后 → `settle`），且他人的 `p_user` 取不到该行（循环中途插入证据的时机无法确定性注入，故以此固定语义）。
- 保留期（r1 P2-1；r2 P3-2 补充回归断言）：重定义前后 `llm_usage_retention()` 的 ACL（仅 service_role）、`prosecdef`、`proconfig`（`search_path=''`）、`provolatile` 不变；返回两个计数 `usage_deleted` / `reservations_deleted` 都正确（含 >2 天的 `test_reservation` 被清理）；rollback 后旧函数体恢复（被保护的旧用量行再次可删），再次应用后恢复保护；`unknown` 行的用量行回拨到 181 天前 → `llm_usage_retention()` 不删它、仍 `unknown`；对应账本行结清后再运行保留期 → 该用量行被删；其他旧用量行照常删除（`usage_deleted` 计数）；保留期运行与对账并发无死锁。
- 迟到证据（r1 P2-3）：>24 h 无证据的预留被释放后，晚到的匹配用量行不改变账本（`released`），下一轮对账不触及；实际成本超过上界的定价行 → `overrun`；`total` 窗口下释放后 `spend_status.remaining` 恢复（豁免的直接效果，被固定为已知行为）；另一连接持有**未提交**的用量 INSERT 时，对账看不到它（READ COMMITTED）——释放照常发生，该情形由 §2.3 的论证接受并在测试里固定。
- 客户端等待（r1 P3-4）：对账事务持有账本行锁超过 2 s 时，客户端 `spend_settle` 以 `lock_timeout` 失败（账本不变），对账结束后重试成功。
- 竞争（两连接）：(a) 另一事务持有账本行锁（`FOR UPDATE`）→ `busy` 精确等于被持锁的行数，不动，释放锁后下一轮处理；(b) 对账在途（持行锁）时客户端 `spend_settle` 等待 ≥1 s 后只结清一次，无死锁；(c) 客户端 `spend_settle` 在途（未提交）时对账 `busy`。
- 删除保持：对账在途时擦除排他咨询锁等待 ≥1 s；`user_deletion` 行存在 → `ACCOUNT_DELETION_PENDING`；B 不受影响。
- 返回形状只含规定键；序列化文本不含 uuid。
- helper 授权：PUBLIC / anon / authenticated / service_role 对 `llm_private.llm_reconcile_scan` 无 EXECUTE；rollback 删除 helper、两个公共函数、索引并恢复旧保留期函数体；重放与再次应用。
- 分类边界：priced + unbilled 混合 → `settle`；NULL + priced 混合 → `settle`（唯一非空成本）；两个不同非空成本 → `ambiguous`；跨连接提交新证据后锁内重分类（对账循环中途另一连接提交一条定价行 → 按 `settle` 处理且不重复计数）；前 1000 个可操作行全部 busy → 第 1001 条不被加锁、`truncated=true`；前 1000 条在锁内改判为 `unknown` → 同样 ≤1000 个锁。
- 迁移幂等重放（`wrapped` 行数不变）。

### 4.3 信任边界
见 §3.5。

## 5. 不做

- 不改 `admission.js` / `client.js` / `spend_*` RPC 的语义；不新增列；不动 `brain_analysis`。
- 不向用户发告警（`unknown` 与 `released_unevidenced` 计数 + 日志是信号）。
- 不对"有证据但无法定价"（L5）按年龄释放（待 owner 决定，见 §2.7）。
- 不回填修复前的 `embedding` 关联键（§2.9）。

## 6. 文件所有权

`supabase/migrations/20261023120000_llm_spend_reconcile.sql`、`supabase/rollbacks/20261023120000_llm_spend_reconcile.sql`、`apps/web/app/api/llm-spend-reconcile/route.js`、`apps/web/app/api/lib/knowledge/embed.js`（一行）、`apps/web/__tests__/llm-spend-reconcile-cron.test.js`、embed 单测、`apps/web/scripts/test-llm-spend-reconcile-db.mjs`、`apps/web/vercel.json`、`apps/web/scripts/trust-boundary/{rpc-registry.json,http-cases.mjs,baseline.json}`、`.github/workflows/knowledge-reader.yml`、`docs/operations/2026-10-11-spend-admission-rollout.md`。

## 7. 待 owner 决定

1. L5（含糊失败的用量行、无成本）是否也按 24 小时释放？默认保留并上报。
2. `total` 窗口下长期 `unknown` 的人工处理路径（运维调用 `spend_release`）。

## 8. 审计记录

### r4（gpt-6.1-sol low）：**NO_P1_P2**，3 P3

r3 三条确认已吸收，通读无不一致。P3 全部吸收：交叉引用（§5 → §2.7/§2.9，§0.3 → §2.9）；L1 明写"E(g) 全部行通过 L7"；不加锁测试改为对全部 3000 条批量 `NOWAIT`。

### r3（gpt-6.1-sol low）：0 P1 / 1 P2 / 2 P3

| # | 级别 | 结论 | 吸收 |
|---|---|---|---|
| 1 | P2 | `llm_private.llm_reconcile_scan` 未登记 RPC registry，现有门（`enumerate.mjs` 不排除 `llm_private`）会报 unregistered | §3.5 登记为 `internal` + `reviewed`；§4.2 补授权断言与 rollback 删除；helper 明确 `SECURITY INVOKER SET search_path=''` |
| 2 | P3 | 迭代预算递增位置不明确，无法证明锁数 ≤1000 | 伪代码：取锁之前 `iterations += 1`，第 1001 条只判 `truncated`；补"前 1000 条全 busy / 全锁内改判"测试 |
| 3 | P3 | 前 1001 个候选被忙行占住会让后面的空闲行等下一轮 | 明示为取舍，不宣称忙行存在时保证后续推进（§3.1） |
| — | 复核 | 分类边界（priced+unbilled、NULL+priced、attempt、embed）自洽；wrapper 配合可接受；L3 豁免可接受 | 补分类边界与锁内重分类测试 |

### r2（gpt-6.1-sol low）：0 P1 / 1 P2 / 3 P3

| # | 级别 | 结论 | 吸收 |
|---|---|---|---|
| 1 | P2 | L11 只限写入不限扫描/持锁：大量保留行每天重复加锁，可能超时回滚、阻塞客户端结算 | L11 改为集合式无锁分类 + 仅可操作行加锁、每调用 ≤1000；保留行只聚合计数，不加锁；测试 3000 条 `unknown` 不加锁且不挡后面（§4.2） |
| 2 | P3 | `changes` 在 failed 时也递增，定义与伪代码不一致 | 伪代码改为迭代预算（≤1000 可操作行），`failed` 说明为不会发生的告警信号 |
| 3 | P3 | retention 重定义缺属性/授权/两个计数/回滚的回归断言 | §4.2 保留期条目补全：ACL、`prosecdef`、`proconfig`、`provolatile`、两个计数、回滚后可删、再应用后受保护 |
| 4 | P3 | §2 两处论证过强（"未提交 24 小时"、"被保护的行有界"） | §2.3、§2.8 改写：不依赖不可能性；承认容量增长 |
| — | 说明 | `candidates` 定义、`released_*_micro_cny` 非真实花费、busy 行不保证被处理 | 已在 §3.1 与 L8 明示 |

### r1（gpt-6.1-sol low）：0 P1 / 3 P2 / 2 P3

| # | 级别 | 结论 | 吸收 |
|---|---|---|---|
| 1 | P2 | 用量保留期（180 天）会把仍 `reserved` 的 `unknown` 变成"无证据"，悄悄落入 L3 | 迁移同时重定义 `llm_usage_retention()`：仍对应 `reserved` 账本行的用量行不删（§2.8、§3.1）；测试：保留期前后 `unknown` 不变 |
| 2 | P2 | 固定"最老 1000 条"窗口会被长期保留的行饿死后面的可操作行 | L11 改为写入预算：候选全部访问，状态变化累计 1000 次才停；保留行不消耗预算；测试 1000 条 `unknown` + 后续可操作行 |
| 3 | P2 | 24 h 不是证据终结屏障；"错误上界=预留"未证明；`total` 下释放会重开额度 | §2 改写为"豁免政策"：明示假设（提供方寿命）、迟到证据不提供补记路径、代价口径（正常定价下 ≤ 上界之和；overrun 在对账之外）、`total` 窗口重开额度是直接效果并上报总量；测试固定迟到证据/overrun/total 行为 |
| 4 | P3 | L8 "不阻塞调用方"与事务锁生命周期不符 | L8 改写：客户端可能短暂等待；加写入预算；测试持锁 >2 s 的 `lock_timeout` 路径 |
| 5 | P3 | `busy` 的二次查询只是近似 | 改为按主键不带状态过滤地 `SKIP LOCKED`，取锁后再判状态，`busy` 精确 |
| — | 事实 | §0.1 把"超过 SETTLEMENT_WAIT_MS"当作未结清不准确（`keepAlive` 会让 RPC 继续） | 已改正 §0.1 |

