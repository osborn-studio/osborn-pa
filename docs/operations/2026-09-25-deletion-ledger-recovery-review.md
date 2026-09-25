# 独立删除账本恢复边界复核 / Independent deletion ledger recovery boundaries

日期：2026-09-25。范围：交接文档第 9 节工作包 D 的本地部分。基线：`origin/main` `acadd96`（PR #73 合并）。仅使用合成假账本与假 PA 账户；未连接、未复位任何现用账本，未运行真实 PostgreSQL 账本或托管同步演练。

## 已核对的边界 / Boundaries reviewed

| 边界 | 机制（代码） | 已有证据 | 本轮补充 |
|---|---|---|---|
| 账本从旧备份恢复（同命名空间） | PA `restore` RPC 在 `epoch < account.epoch` 时返回 `LEDGER_BEHIND`；`service.sync` 重查一次账本后仍落后则失败，不读不写状态 | PA PostgreSQL harness 直接调 RPC 断言 `LEDGER_BEHIND` | 服务层单元测试：恰好两次 `latest`、两次 `restore`，之后没有 `state`/`event`/`apply` |
| PA 从旧备份恢复 | `restore` 在 `epoch > account.epoch` 时清空事件、计划与状态到账本 epoch | harness 用真实 `pg_dump` 恢复验证 PITR 对账 | 服务层单元测试：首次接触即清空，旧事件 `EPOCH_STALE`，已清除偏好不复活 |
| 慢请求/结果未知：advance 已持久但回复丢失 | `clear` 抛 `LEDGER_UNAVAILABLE`，账户保持 `clearing`；重试同一 clear 时账本已领先，`sync` 先 `restore` 清空再报 `EPOCH_STALE`，不调用 `clear_finish`，不开启第二次 clear | 无 | 新增 |
| 结果未知：advance 未持久即失败 | 同一 `event_id` 重试可继续（`clear_begin` 回放），不同 `event_id` 得 `CLEARING` | harness 用抛错的假账本覆盖 | 服务层单元测试补齐 `CLEARING` 反例与账本墓碑唯一 |
| 旧实例拒绝 | 账本 SQL 对 `namespace_id`/`runtime_generation` 不符抛 55000 → 客户端 `LEDGER_UNAVAILABLE`；PA `restore` 对更低 `runtime_generation` 返回 `RUNTIME_STALE` | Brain `verify-deletion-ledger.ts` 真实 PostgreSQL 覆盖 55000/23505/HTTP 409；harness 覆盖 generation bump | 服务层：账本 generation 不符时任何 RPC 都不发出；客户端：格式正确但 HTTP 409 的回复不能变成可用 epoch |
| 客户端回复校验 | `ledger.js` 校验 protocol、subject、namespace、generation、durable、retention、receipt，advance 回显 epoch/operation_id，4 KB 上限，redirect 拒绝，5 秒超时 | 单元测试覆盖 namespace/generation/retention 类型/durable/epoch 回显/空对象/抛错 | 补充 subject 不符、operation_id 回显不符、超大回复、retention 低于窗口、非 2xx、`LH_LEDGER_*` 共享命名空间/密钥冲突、非 https、generation 0 |
| 持久 epoch 与开始 epoch 不符 | `clear` 在 `persisted !== begin.epoch` 时 `CLEAR_CONFLICT` | 真实客户端已在回显校验处拒绝，此处为纵深防御 | 直接注入不同 epoch 的假账本，断言不调用 `clear_finish` |

突变检查：去掉 clear 前的账本对账、去掉 `sync` 的重查、去掉客户端 subject 校验、去掉 advance 回显校验、接受非 2xx 状态，各自使对应新测试失败后已恢复。

## Brain 侧结论 / Brain side

`ops/deletion-ledger/functions.sql` 的 `call` 以命名空间行锁串行化，`advance` 按 `operation_id` 幂等、按 `expected_prev_epoch` CAS，generation/namespace 不符抛 55000；`scripts/verify-deletion-ledger.ts` 在真实 PostgreSQL 上验证幂等回放、epoch 冲突、双会话行锁竞争、generation 推进不可重放、HTTP 409 映射，并可选用真实 PA 客户端做跨仓验收。托管同步模式的“结果未知”由 `managed.ts` 在 4.5 秒截止后关闭自有连接并报通用不可用，不把未证明的冲突伪装成 409。本轮未改动 Brain 账本代码。

## 未处理 / Out of scope

- 生产账本的实际恢复演练、托管 PostgreSQL 切换与 HTTPS 隔离演练属于已有 Brain 文档记录的运维项，本轮未重跑。
- `recover-managed.sql` 明确不重建丢失的墓碑，也不授权账本 PITR；账本旧备份恢复后仍需运维推进 generation，代码层无法替代这一步。

## 变更 / Changes

- 新增 `apps/web/__tests__/brain-reading-ledger-recovery.test.js`（6 个场景）。
- 扩展 `apps/web/__tests__/brain-reading-http.test.js` 的账本客户端校验用例。
- 无运行时代码改动。

Service-level tests now pin the ledger recovery contract PA relies on: fail closed when the ledger is behind, wipe to the ledger epoch when PA is behind, complete a persisted-but-unacknowledged clear through reconciliation instead of rolling it back, resume an unpersisted clear only under the same event_id, and reject old instances on both sides before any state is touched.
