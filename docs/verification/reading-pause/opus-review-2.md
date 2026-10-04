# 审查结论：2 个阻断项

以下分析基于提供的源码静态推演，我没有运行测试。

---

## 阻断 1：本地暂停失败后，`pauseRequested` 一直保持 `true`，页面处于空白且不可自愈的状态

**位置**：`emergencyPause` 的 `catch` 分支

**触发步骤**
1. 点击"紧急暂停推荐"，`/api/brain-policy-pause` 返回 503 或网络失败。
2. 此时 `pauseRequested.current` 仍为 `true`，`plan`、`actions` 和 `loop` 都已清空，但 `snapshot.policy_enabled` 仍为 `true`。
3. 用户不切换标签页，而是点击"换一批"、调整预算，或提交一次反馈（`request` 成功路径会 `setPlan(null)` 后调用 `loadPlan`）。
4. 结果如下：
   - `loadPlan` 在开头因 `pauseRequested` 直接 `return`。
   - `loadActions` 在取回数据后也因 `pauseRequested` 直接 `return`。
   - 推荐与行动不会重新出现，也没有任何错误提示。
   - `DailyActionPanel` 仍然可见，但显示"今日清单尚未准备"。这与服务端实际状态（推荐仍启用）不一致。

**为什么现有测试没覆盖**：新增测试只验证了"失败后触发 `visibilitychange` 能恢复"。它没有覆盖页面一直可见、用户直接操作的路径。

**修复建议**：在 `catch` 中执行 `pauseRequested.current=false`，然后触发一次全新的状态对账，例如 `setLoadAttempt(n=>n+1)`。这样做是安全的，原因是：
- 进入 `emergencyPause` 时已经执行过 `actionFence.current++`。
- 暂停前启动的加载器都会因 fence 不匹配而被丢弃，不需要依赖 `pauseRequested` 来挡住它们。

**建议补充测试**：暂停失败后不切换可见性，直接点击"换一批"，断言 `Synthetic article` 重新出现。

---

## 阻断 2：服务端已确认成功的响应被 fence 当作"未确认"处理。`clear` 因此跳过同设备广播，其他标签页继续显示已清除的个人数据

**位置**：`request()` 中 `r=await api(body)` 之后的 `operationFence!==actionFence.current` 分支

**触发步骤**
1. 点击"确认清除"，`clear` 请求正在进行中。
2. 在响应返回前，fence 被推进。有两种常见途径：
   - 用户点击"紧急暂停推荐"。该按钮只受 `pauseBusy` 控制，在 `busy` 期间仍然可以点击。
   - 一次 `visibilitychange` 对账看到 `clearing` 后执行了 `invalidate()`。
3. 服务端返回 `ok`，但代码走进 fence 不匹配分支，只执行了 `setRetry(true)` 就返回。由此产生三个问题：
   - 没有执行 `BroadcastChannel.postMessage({kind:'cleared'})`。
   - 没有执行 `setConfirmClear(false)`。
   - `pending` 没有清空。
4. 同一设备上另一个保持可见的窗口（例如并排显示）收不到 `visibilitychange`，会继续展示已被清除的问题、偏好和行动内容。这属于隐私层面的回归。

另一个后果是：同一路径下，已成功的 `event`、`actions` 等写入也会被显示为"重试未确认的操作"。新增的反馈测试（`events[1]` 与 `events[0]` 相同）实际上把这个错误语义固化成了预期行为。

**修复建议**：把"服务端已确认"和"UI 已过期"这两件事分开处理。当 `r` 成功但 fence 已推进时：
- 照常执行副作用：`pending.current=null`、`setRetry(false)`、`setUndo(null)`；如果是 `clear`，还要发送广播并执行 `setConfirmClear(false)`。
- 只跳过本次的重新渲染和 `loadState`/`loadPlan`。

"可重试"只应保留给抛出异常且属于 transient 的情况。

**建议调整测试**：
- 在反馈测试中，响应为 `ok` 时断言不出现重试按钮。
- 另加一个用例：`clear` 进行中点击暂停，`clear` 返回 `ok` 后，断言 `BroadcastChannel` 收到 `cleared` 消息。

---

## 未列为阻断的观察（仅供参考）

以下两点不在本次修复范围内，或者用户可以自行恢复，因此不构成阻断：

1. **过期的限制性回复会把 `snapshot` 置为 `null`**。这会让"清除个人数据"入口暂时消失，需要点击"重新检查阅读服务"才能恢复。该行为符合"清空显示但不应用过期快照"的既定设计。
2. **暂停进行中，用户可以继续发起写操作**。服务端会以 `POLICY_DISABLED` 兜底，不会泄露数据。