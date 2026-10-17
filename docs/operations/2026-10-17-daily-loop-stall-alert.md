# 每日阅读循环停摆告警（2026-10-17）

## 起因

2026-10-14 05:19 UTC，Daoplatform 门户重新部署覆盖了共享 Caddy 的配置并重建了容器，`ledger.osbornpa.com`（删除账本）的站点块和网络接入一起丢失。PA 对账本的每次调用都 fail-closed（`LEDGER_UNAVAILABLE` 503），`/api/brain-reading-daily` 因而连续三天（10-15、10-16、10-17）没有写入任何 `brain_reading_private.daily_run` 行，而现有的 Telegram 停摆告警只盯云端 Brain 作业，没有人知道。10-17 06:57 UTC 修复（重新 apply 站点并把 Caddy 接回账本网络）；门户仓库 `osborn-studio/Daoplatform#1` 让站点以独立文件方式随部署保留。

## 这次加了什么

同一条 cron `/api/brain-machine-health`（每天 01:20 / 07:20 / 13:20 / 19:20 UTC）多跑一遍"每日循环"检查，结果放在响应的 `daily` 字段里：

| 项 | 说明 |
|---|---|
| 对象 | 与调度器完全相同的资格：`BRAIN_DAILY_AUTOMATION` / `BRAIN_DAILY_LOOP_ENABLED` / `BRAIN_READING_ENABLED` 三个开关全局开启（否则 `daily: {status:'disabled'}`，不查库），`feature_grant_users('brain_daily_automation')` 里每个用户再逐一通过三个开关（owner 模式下只有 owner）；不合格的计入 `not_eligible` |
| 数据 | 新 RPC `public.brain_daily_health(p_user)`（service 专用，P6-a 删除围栏包装）：最后一次 `daily_run` 的日期、更新时间、状态，近 7 天次数，以及 `policy_enabled`（阅读策略是否暂停）和 `clearing`（账号是否在清理）。只有时间、状态词和两个布尔值，不含计划内容；不经过外部账本 |
| 判定 | 最后一次运行距今 ≥ 30 小时 → 停摆。00:10 UTC 的 cron 漏掉一次，次日 07:20 槽位（30.7 小时）就会告警；从未运行过的用户不告警（没有基线）；策略已暂停或账号在清理时调度器本来就跳过，计入 `paused`，不告警 |
| 投递 | 与云端告警相同：每个用户发到自己已验证的 Telegram 绑定；未绑定的非 owner 计数跳过 |
| 失败语义 | 这一遍是尽力而为且独立：在云端判定之前执行，云端健康 RPC 全部失败时仍然运行并随 503 响应一起返回；自身的授权名单或健康读取失败只计数 |
| 关闭 | `BRAIN_STALL_ALERT=off` 同时关闭两遍 |

告警文案：先查 `curl -sI https://ledger.osbornpa.com/` 应返回 404（连接失败即账本不可达），再看 Vercel cron `/api/brain-reading-daily` 的日志。

## 账本不可达时的处理

1. 外部探测：TLS `alert internal error` + 80 端口 308 跳转 = Caddy 在，但没有这个 host 的站点。
2. 主机（Daoplatform，tccli TAT）：`docker exec daoplatform-public-portal-caddy-1 grep -c ledger.osbornpa.com /etc/caddy/Caddyfile`；`docker inspect` 看 Caddy 是否在 `brain-ledger-rehearsal` 网络里。
3. 门户仓库 #1 合并并部署后：站点文件在 `CADDY_SITES_DIR`（`/opt/brain-ledger-personal/sites/ledger.caddy`），网络 `CADDY_SITES_NETWORK=brain-ledger-rehearsal` 由 compose 管理，重新部署不再丢失。此前的 `apply-site.py` 流程只在旧布局下使用。
4. 漏掉的日子不会补：每日计划只在当天 00:10 UTC 生成。

## 验证

- `apps/web/__tests__/brain-daily-stall-alert.test.js`（判定、文案、路由第二遍的 6 种情形）
- `apps/web/scripts/test-brain-daily-health-db.mjs`（真实 PostgreSQL：权限、围栏包装、最新一次语义、7 天计数、形状、幂等应用与回滚）
- `test-account-erase-db.mjs` 覆盖检查（新函数已被围栏包装）；信任边界门 baseline 新增 4 条 `brain_daily_health` 条目
