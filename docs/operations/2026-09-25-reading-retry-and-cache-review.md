# 阅读反馈重试、列表缓存与 worker 退避复核 / Reading retry, list cache and worker backoff review

日期：2026-09-25。范围：交接文档第 9 节工作包 B。基线：`origin/main` `acadd96`（PR #73 合并）。全部使用本地合成数据，未连接生产库。

## 结论 / Findings

1. **修复：阅读 RPC 没有传输超时。** `apps/web/app/api/lib/brain-reading/runtime.js` 通过 `getServiceSupabase().rpc()` 调用 `brain_reading_access` / `brain_daily_access` / `brain_learning_access`，此前既无 `abortSignal` 也无全局 fetch 超时；`knowledge-list` 各查询已限 8 秒，三个 worker 的 fetch 已限 10 秒，唯独阅读路径会在数据库停滞时一直挂到平台杀死函数。浏览器端 fetch 30 秒后放弃并保留同一 `event_id` 供重试，但服务端连接仍占着已不健康的数据库。现在每次 RPC 附加 10 秒 `AbortSignal.timeout`，超时按既有路径报 `READING_UNAVAILABLE` 503；`readingRuntime(env,{rpcTimeoutMs})` 可注入，默认值以 `readingRuntime.defaults` 导出。RPC 在客户端放弃后仍可能提交，这正是同 `event_id` 重放要覆盖的情形（见第 2 条）。
2. **确认：结果未知后同 ID 重试的契约成立。** SQL 侧 `apply` 先锁账户行、再按 `event_id` 查已提交事件、最后才比较 `write_revision`，所以并发重试得到 `replayed:true` 而不是 `REVISION_CONFLICT`；JS 侧 `service.event` 先查 `prior`、按 jsonb 键序无关方式比较输入。原本只有 17 分钟的真实 PostgreSQL harness 覆盖此契约；现补充快速单元测试 `brain-reading-event-retry.test.js`，用镜像 SQL 顺序的内存假库覆盖：提交后传输失败再重试、同 ID 不同载荷、键序差异、同 ID 并发、未提交且版本已前进后的重试、并发不同事件、runtime/epoch 栅栏。通过逐一破坏重放短路、规范化比较、runtime 栅栏做了突变检查，对应测试均失败后恢复。
3. **确认：列表缓存授权隔离。** 缓存键包含用户、scope 模式、工作空间、当前共享 ID 集合、lifecycle 探测结果与全部筛选条件；成员关系每次请求重新校验。补充路由级反例：5 个相同请求并发只发一次精确计数与一次筛选扫描、行查询逐请求实时；失败期间并发请求一起 500 且只查一次、不缓存失败、恢复后正常；`status` / `q` 等筛选各自独立计数键。突变检查：从计数键去掉 `status` 后新测试失败。
4. **确认：worker 退避已有覆盖。** `createWorkerPacing` 的失败/空队列指数退避、上限与成功重置，以及 claim 失败后 worker 层 `[10000,20000]` 间隔，均已在 `load-control.test.js` 与三个 worker 测试中断言，本轮未改动。
5. **已核对并排除的疑点：** 缓存淘汰“先淘汰过期项”无需实现，单一 TTL 下插入顺序即过期顺序；UI `request()` 在瞬时失败时保留原请求体，重试按钮复用同一 `event_id`，并拒绝在未决期间发出不同请求体。

## 未处理但需记录 / Out of scope, recorded

- `hasLifecycleColumns` 冷启动探测在并发首批请求下会各自探测一次（每进程仅一次性成本），未合并。
- `knowledge-list` 的 `q` 直接拼入 `ilike`，未转义 `%`/`_`；仅影响匹配范围，不影响授权，属既有行为。
- `apps/web/app/api/lib/knowledge/` 下自 2026-04-04 初始备份起跟踪着两个与代码无关的个人文件（健康系统 V4 的 PDF/XLSX，约 480 KB），无任何引用。是否从仓库移除及是否清理历史，需仓库所有者决定。

## 变更与证据 / Changes and evidence

- 修改：`apps/web/app/api/lib/brain-reading/runtime.js`。
- 新增测试：`apps/web/__tests__/brain-reading-runtime-timeout.test.js`、`apps/web/__tests__/brain-reading-event-retry.test.js`；扩展 `apps/web/__tests__/knowledge-list-load-control.test.js`。
- Node 22：`npm test --workspace human-calendar` 基线 252 文件 / 5226 测试通过；改动后 254 文件 / 5238 测试通过。`npm run build --workspace human-calendar` 结果见 PR 记录。
- 未运行真实 PostgreSQL / 浏览器 harness、生产探测或任何模型加工；未改动 SQL、账本、worker 或发布脚本。

The reading RPC path now shares the bounded-timeout discipline of the list route and workers. Same-event_id replay after an unknown result is asserted both in the PostgreSQL harness and in the fast unit suite; list-cache key isolation and worker backoff were re-verified with counterexamples and mutation checks. No production, ledger or schema behavior changed.
