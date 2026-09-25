# PA 数据库减负与事故恢复 / Database load control

## 本次变更 / Changes

- 文章行实时查询；精确总数按用户、scope 模式、工作空间当前共享 ID 集合和筛选条件缓存 30 秒；待审数量和筛选项按同一授权范围缓存 30 秒。分页不重复统计。每次请求先鉴权、重新确认工作空间成员关系。响应 private/no-store，缓存仅存在当前进程，最多 256 项；相同缓存键的并发请求合并。冷启动或不同实例仍会分别查询，不承诺全局请求限流。
- 标签与目录合为一次最多 1000 行的查询，返回 `filters_complete:false` 表示只是筛选建议，不保证全库穷尽。保留准确计数语义，返回 `counts_as_of` / `metadata_as_of` / `metadata_ttl_seconds`；计数失败不伪装成零，不缓存失败；各数据读取使用 8 秒超时。行读取保持实时，但数量可能滞后 30 秒。
- score/extract/coverage 连续 worker 默认并发 1、每批领取 1。成功处理后等待 5–6.25 秒；空队列、批次失败、失败/重试结果使间隔指数增加，最多 240–300 秒。租约续期规则不变；单次运行仍显式报告失败。实际领取量不超过并发槽位，避免待处理任务空等租约。CLI 显式配置仍可提高受限并发/批大小；多个进程不共享全局额度，生产只运行一个指定实例。
- Vitest 收集测试前拒绝继承远程数据库 endpoint。此检查不检查所有自定义脚本，也不是网络沙箱。开发使用本地 Supabase/PostgreSQL 和合成样例，不加载生产 `.env`，Preview 不复用生产库。
- 新版加密备份及 pinned migration 入口使用同一台机器、同一用户的项目级 `flock`，覆盖所有工作树。并发调用立即失败；异常退出释放锁。保留锁文件，禁止通过删锁文件“解锁”。新增 helper 也计入恢复验收工具哈希。

Article rows remain live; only auxiliary metadata/counts have a bounded 30-second process-local cache. Authentication and workspace authorization precede cache access. Worker polling uses capped exponential backoff with jitter. The production guard coordinates updated tools on one host/account only; it is not a distributed lock.

## 事故暂停 / Incident hold

```sh
python3 scripts/pa_production_guard.py hold --project pmdexudremfmsanuvnze
python3 scripts/pa_production_guard.py status --project pmdexudremfmsanuvnze
```

`HOLD` prevents the updated backup/release entrypoints from making production connections. It does not stop a running operation, older code, raw CLI commands, cloud workers or other machines. A hold can be placed while an operation is busy and prevents the next launch; the running operation is not interrupted. Remote subprocesses inherit the lock descriptor so parent termination does not release it before those children finish. Use the current checkout as the sole production entrypoint. Other sessions may continue local development; production operations must be routed to the designated release operator.

Do not clear browser outboxes, ambiguous write receipts or event IDs. This change does not modify those queues or retry writes under new IDs. Do not restart/pause/transfer the database or weaken RLS as an automatic response to IO warnings.

## 恢复顺序 / Recovery sequence

1. 停止非必要备份、压力测试及密集探测，确认云端 worker/cron 的实际归属后再暂停生产任务，保留待处理队列。多个开发 session 不自行尝试生产连接。
2. 用低频、有限次数的健康检查和控制台趋势确认恢复。当前 IO 告警、Unhealthy/TCP 超时并不能归因到某个 session。低负载仍不可达则提交供应商支持调查。
3. 恢复后由发布负责人一次性读取连接、锁等待和查询统计；不要在故障期间执行 EXPLAIN ANALYZE、VACUUM FULL 或大规模索引维护。根据真实执行计划再决定索引，本次不加迁移。
4. 最终代码及迁移包稳定后，确认恢复窗口，再由同一负责人解除 hold：`python3 scripts/pa_production_guard.py resume --project pmdexudremfmsanuvnze`。依次做一次新加密备份、隔离恢复演练、hash-pinned release。备份仍须符合原有一小时有效期，不为减少 IO 绕过恢复保障。
5. 验收：真实读取恢复；反馈刷新/重启后保持；失败仍可见；同一事件不重复落库；IO 预算趋势稳定。持续超过基线时，免费减负不保证足够容量，另行评估资源或迁移。

This implementation is not evidence that production has recovered. Deployment and production acceptance remain separate. No credentials or private data belong in this document or external model audits.

## 验证记录 / Validation

- Node22: 252 Web test files, 5226 tests passed.
- Production Next.js build passed with isolated dependencies; no production env loaded.
- Python: 5 production-guard, 11 backup-tool, 6 release-evidence, 6 release-reconciliation tests passed.
- Claude CLI Opus5.5 reviewed source and synthetic tests; see [audit and disposition](2026-09-25-database-load-control-audit.md).
- Local incident HOLD activated and verified to block updated production entrypoints before any network request. No production migration, backup, restart, configuration update or deployment was performed.
