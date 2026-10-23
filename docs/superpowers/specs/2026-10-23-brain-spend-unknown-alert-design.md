# Brain "未知预留"告警（`brain-machine-health` 第三段）—— 实施规格

2026-10-23。工作包 W3（`docs/superpowers/plans/2026-10-23-osbornpa-improvement-program.md` §3.3）。上位：`docs/superpowers/specs/2026-10-22-brain-spend-reconcile-design.md`（#155，其 §4 把告警推迟到健康检查 cron）。

## 1. 现状

- `brain_spend_reconcile(p_user)` 只返回计数：`unknown`（任务已执行但没有用量证据的预留，按设计永远保留）与 `unknown_oldest_hours`（最早一条的整小时年龄）。`brain_spend_reconcile_users()` 列出所有有未结 `brain_analysis` 预留的用户（不看授权）。
- `/api/brain-spend-reconcile` 每日汇总这些计数，只写日志；没有人会被告知"主机可能没在回报用量"。未知预留会一直占用该用户的限额。
- `/api/brain-machine-health`（cron，一天数次）已有两段：云端停滞（`brain_machine` 授权用户）与每日阅读环（`brain_daily_automation` 授权用户），都通过 `grantedUsers` + `telegramDestination` 向用户自己的已验证 Telegram 绑定告警；失败只计数，第二段不会把云端检查变成 503。

## 2. 不变量

- S1 对账语义不变：不改 SQL、不改 `/api/brain-spend-reconcile`；本段只**调用**既有幂等 RPC（`brain_spend_reconcile` 结清/释放的是同样的证据，重复调用安全）。
- S2 尽力而为：第三段任何失败（用户列表不可用、单用户 RPC 失败、Telegram 失败）只计数，绝不使响应变成 503，也不影响前两段。
- S3 只提醒自己：只对同时在 `brain_spend_reconcile_users()` 与 `grantedUsers('brain_machine')` 中的用户调用对账并告警；消息只发到该用户自己的已验证绑定（`telegramDestination`，owner 回退规则同现有）。无绑定者跳过并计数，不会发到别人的聊天。没有 `brain_machine` 授权的用户（授权被撤销）不在本段处理；其预留仍由每日对账 cron 处理并只写日志。
- S4 只含计数：消息、响应、日志只出现数量与小时数，不含任何 id、任务或文章信息。
- S5 删除保持：`ACCOUNT_DELETION_PENDING` 计 `deleting`，不算失败、不告警。
- S6 总开关：沿用 `BRAIN_STALL_ALERT=off`（整个路由已关闭）；另加 `BRAIN_SPEND_RECONCILE=off` 时第三段返回 `{status:'disabled'}`（对账被关闭意味着不应从这里再调用它）。

## 3. 变更

### 3.1 纯函数 `apps/web/app/api/lib/brain-cloud/spend-alert.js`
- `SPEND_UNKNOWN_ALERT_HOURS = 48`。
- `assessSpend(result, now)`：`result` 是 `brain_spend_reconcile` 的返回；`now` 当前保留为接口参数（与 `assessStall/assessDailyStall` 同形，便于以后加冷却）。要求 `result.ok === true`；`unknown` 与 `unknown_oldest_hours` 都必须是有限、非负数（`unknown` 需是安全整数），否则不告警。返回 `{ alert, unknown, oldestHours }`；`alert = unknown > 0 && oldestHours >= 48`。`oldestHours` 向下取整。
- `spendMessage(assessment)`：`有 N 笔 Brain 分析费用预留超过 M 小时未结清，请检查 Brain 主机是否在线`（M = `oldestHours`，纯文本，不含 id）。文案由 owner 指定；N 是全部未知预留数、M 是其中最早一笔的年龄（审计 r1 P3：措辞略有概括，按 owner 指定保留，不改）。

### 3.2 路由 `apps/web/app/api/brain-machine-health/route.js`
在日常阅读环之后、返回之前加 `spendPass(users)`（`users` 是第一段已取到的 `brain_machine` 授权用户；第一段 `grantedUsers` 失败时本就提前 503，沿用）。响应增加 `spend` 键，计数：`{ users, candidates, checked, unknown_users, alerted(=应告警的用户), notified, skipped_no_binding, deleting, failed }`：
1. `BRAIN_SPEND_RECONCILE=off` → `{status:'disabled'}`。
2. `rpc('brain_spend_reconcile_users')`；出错或非数组 → `{error:'spend_unavailable'}`。只接受 uuid 字符串，小写去重，与授权用户（小写）求交集。
3. 逐用户 `rpc('brain_spend_reconcile',{p_user})`：错误消息含 `ACCOUNT_DELETION_PENDING` → `deleting`；其他错误或 `ok<>true` → `failed`；成功 → `checked`。
4. `assessSpend`：`unknown>0` 计 `unknown_users`；`alert` 计 `alerted`，随后 `telegramDestination`（抛错 → `failed`）；无绑定 → `skipped_no_binding`；发送成功 → `notified`。
5. 日志一行，只含上述计数。

频率：cron 一天数次，持续满足条件时每次都会重复提醒（与云端停滞告警一致）；不引入冷却状态（需要持久化，另议）。

### 3.3 文档
`2026-10-22-brain-spend-reconcile-design.md` §4 的"不向用户发 Telegram 告警"改为指向本规格。

## 4. 测试（TDD）
- `apps/web/__tests__/brain-spend-alert.test.js`：`assessSpend` 单测——边界（47h 不告警 / 48h 告警 / 小数小时取整）、`unknown=0`、`ok:false`、缺字段/负数/NaN/非整数 unknown、`now` 不影响；`spendMessage` 文案与"不含 id"。
- 同文件的路由部分（模式同 `brain-stall-alert.test.js`）：告警发到该用户自己的绑定、owner 回退到 env chat；无绑定跳过并计数且不发 env chat 给非 owner；未授权 `brain_machine` 的用户不被对账；`ACCOUNT_DELETION_PENDING` → `deleting`；单用户失败不影响其他；用户列表 RPC 失败 → `spend.error` 且整体仍 200；`BRAIN_SPEND_RECONCILE=off`；云端检查 503 的既有语义不变；消息与响应不含用户 id；`unknown` 不足 48h 不发（r1 P3 吸收）；Telegram 发送返回失败/抛错与绑定查询抛错 → `failed` 且后续用户照常处理、状态码不变；候选列表非数组/含非 uuid 与大小写重复项 → 规范化；日志行不含任何 id。

## 5. 不做
不改 SQL/迁移/信任边界（无新路由、无新 RPC）；不向无 `brain_machine` 授权的用户告警；不做冷却/去重持久化；不改对账语义；不按时限释放未知预留。

## 6. 文件所有权
`apps/web/app/api/lib/brain-cloud/spend-alert.js`、`apps/web/app/api/brain-machine-health/route.js`、`apps/web/__tests__/brain-spend-alert.test.js`、`docs/superpowers/specs/2026-10-22-brain-spend-reconcile-design.md`（§4 一行）、本文件。

## 7. 审计记录
- r1（gpt-6.1-sol low）：NO_P1_P2；2 P3：(1) 文案"超过 M 小时"对 N 笔全体略过度概括 → 文案为 owner 指定，保留并在 §3.1 注明；(2) 失败隔离/隐私测试不全 → 已补进 §4。

- 实现评审（codex review，gpt-6.1-sol low）：无回归。
