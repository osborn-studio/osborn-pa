# 审计结论：F1 远端暂停后的可见性对账修复

**结论：暂不建议合入。** 主路径修复方向正确：远端暂停后隐藏旧推荐和执行结果，迟到的 plan 不再重绘。三个合成测试也覆盖了主路径。但 `pauseRequested` 只能置位、无法复位，这会让页面在两种常见场景下永久失效，属于阻断项。另有两个竞态问题建议在同一 PR 内修复。

说明：我没有运行测试，以下结论都来自对所给源码的静态推演。

---

## 阻断项

### B1. `pauseRequested` 只置位、从不复位：本地暂停失败或远端恢复后页面永久"静默失效"

**触发方式 A：本地暂停失败**
1. 用户点击「紧急暂停推荐」，`/api/brain-policy-pause` 返回 5xx 或网络失败。
2. 此时状态如下：
   - `pauseRequested.current = true`，不会复位；
   - plan、actions、loop 已被清空；
   - `snapshot.policy_enabled` 仍为 `true`。
3. 页面表现：
   - `DailyActionPanel` 仍然渲染，显示「今日清单尚未准备」。
   - 点「检查/重试今日准备」或「换一批」时，`loadActions` 拉取完数据后在 `pauseRequested` 检查处直接 return，`loadPlan` 在开头就 return。
   - 结果是推荐和行动永远为空，且**没有任何错误提示**。
4. 服务端实际并未暂停，但前端在这次会话内无法恢复。「重新检查阅读服务」按钮只在 `!current` 时出现，因此也救不回来。

**触发方式 B：远端恢复**
1. 另一设备暂停，本页通过 visibility 进入暂停态，`pauseRequested = true`。
2. 之后任意设备恢复了推荐。
3. 本页再次触发 `refreshFence`：
   - `s.policy_enabled === true`，不进入第一个分支；
   - 若 generation 和 epoch 都没变，也不进入 else 分支。
4. 结果：`snapshot` 仍保留 `policy_enabled:false`，`pauseRequested` 仍为 `true`。即使手动 refresh 拿到新 snapshot，行动和推荐也永远不会显示，只能整页刷新。

**修复建议**
- 把 `pauseRequested` 绑定到"已确认的服务端状态"，而不是只做单向置位：
  - `emergencyPause` 失败时：`pauseRequested.current=false; actionFence.current++`，然后重新 `loadState`，或提示用户后重新加载。在请求进行期间保持置位即可，仍能拦住在途加载器。
  - `refreshFence`、`loadState` 观察到 `policy_enabled !== false` 且 `pauseRequested.current` 为真时：复位为 `false`，执行 `invalidate()` 和 `setSnapshot(s)`，再触发一次完整加载（例如 `setLoadAttempt(n=>n+1)`）。
- `refreshFence` 的 else 条件应补上 `old?.policy_enabled===false && s.policy_enabled!==false` 这一变化。
- **补测试**：
  - 暂停接口返回 500 后，「换一批」能恢复推荐，或出现明确错误；
  - 远端暂停 → 远端恢复 → visibility 事件后，推荐和执行面板恢复。

---

## 建议同 PR 修复

### R1. 栅栏会丢弃"收紧型"的迟到对账结果，存在隐私泄露窗口

**原因**：`refreshFence` 只要发现 `fence !== actionFence.current` 就整体丢弃结果。而以下操作都会推进 fence：
- 任意 `request()`；
- `emergencyPause`；
- `loadActions` 的对账分支。

**触发方式**：
1. 用户切回标签页，`refreshFence` 发出 state 请求。此时服务端已因另一设备的清除而返回 `clearing`，或 epoch 已变化。
2. 响应返回前，用户点击了「紧急暂停推荐」。
3. 该响应被丢弃。
4. 本地 snapshot 只被改成 `{...s, policy_enabled:false}`，`current.profile.questions`、屏蔽来源等**已被清除的旧画像仍然显示**，直到下一次切换标签页。

测试 3 只断言了"迟到的、更宽松的响应不应重绘"，没有覆盖"迟到的、更严格的响应必须生效"。

**修复建议**：让迟到响应只能单调收紧。
- 如果响应过期，但其中包含 `clearing`、`policy_enabled===false` 或 epoch/generation 变化：执行 `invalidate()`，并重新拉一次 state。**不要**直接 `setSnapshot(stale)`，否则测试 3 中 generation 为 2 且 `policy:true` 的响应会把面板重新带回来。
- 只有可能放宽可见性的过期响应才直接忽略。
- **补测试**：pause 之后才返回的、带 `clearing` 的旧响应，必须让问题列表消失。

### R2. 暂停打断在途 `request()` 后，`pending` 卡死，后续操作被静默拒绝

**原因**：「紧急暂停推荐」按钮只受 `pauseBusy` 禁用，不受 `busy` 禁用，因此可以在 `request()` 进行中被点击。

**触发方式**：
1. `request()` 在途时用户点击暂停，`actionFence++`。
2. `request()` 发现栅栏不匹配，于是 `setBusy(false); return false`，但**没有清空 `pending.current`**。
3. 此后除 `clear` 外的所有 `request()` 都在第一行 `pending.current!==body` 处返回 `false`，没有任何提示。
4. 暂停态下页面仍允许修改问题和偏好，这些操作会全部失效。

**修复建议**：在两个栅栏不匹配的 return 前，先执行 `if(pending.current===body)pending.current=null;`，或者在 `emergencyPause` 里同时清空 `pending`。这个问题可能早已存在，但本次新增的暂停路径让它更容易触发。

---

## 非阻断（可后续处理）

- **N1. 暂停提示被覆盖。** `refresh()` 在途时遇到远端暂停，`loadState` 会抛出 `RUNTIME_STALE`。结果「推荐已暂停」被替换成「服务已恢复或升级，旧操作已丢弃」，提示有误导性。建议在 catch 中判断 `pauseRequested.current`，为真时不覆盖错误信息。
- **N2. 对账分支缺少提示。** `loadActions` 和 `loadPlan` 的对账分支发现 `policy_enabled===false` 时只隐藏内容，没有设置暂停提示，也没有置位 `pauseRequested`。这会导致提示和 `refreshFence` 路径不一致。
- **N3. 重复清空待重试状态。** 暂停态下每次切换标签页都会执行 `invalidate()`，清空 `pending`、`retry`、`undo`。如果之前有一次因网络瞬断未确认的 `clear`，且请求没有到达服务端，那么"重试未确认的操作"入口会消失，用户只能重新点「清除」。这与原有 clearing 分支的行为类似，但暂停让它变得更频繁。建议当 `pending.current?.action==='clear'` 时保留 `pending` 和 `retry`。
- **N4. 页面不切换标签就无法感知远端暂停。** 只要页面一直处于可见状态，就收不到远端暂停。这是设计上的局限，不要求本次处理，但应在发布说明中注明。

---

## 测试评价

- 三个测试都使用合成数据，与描述的修复对应。
- 测试 1 断言只发出一次 `state` 请求，能防止暂停后继续拉取个人数据，这点很好。
- 测试 3 在没有栅栏时会失败（迟到的 `policy:true` 响应会重新渲染面板），说明它是有效的回归测试。
- 缺口在于：**没有任何测试覆盖"退出暂停"**（暂停失败、远端恢复），也没有覆盖"迟到的收紧型响应"和"暂停打断在途请求"。B1、R1、R2 对应的测试应作为合入条件。