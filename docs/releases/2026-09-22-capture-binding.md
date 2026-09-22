# Production snapshot / 生产发布快照 — 2026-09-22 UTC

This is a dated deployment record, not a promise that `main` equals production. / 本文是特定时间的发布记录，不代表主分支始终等于现网。

| Item / 项目 | Verified value / 已核验值 |
| --- | --- |
| Website / 网站 | https://www.osbornpa.com and https://osbornpa.com |
| Release commit / 发布提交 | `a45366c4b88f931002f8a26522304d75e0493e83` |
| Previous release / 前一版本 | `ae67ce9218c72ca770468c7ee4ade325a1caccea` |
| Vercel deployment | `dpl_C6mwUwXq289NFdP3VVLKv9NGH1qE`, READY |
| Included changes / 本批改动 | [PR #42](https://github.com/osborn-studio/osborn-pa/pull/42), [#43](https://github.com/osborn-studio/osborn-pa/pull/43), [#44](https://github.com/osborn-studio/osborn-pa/pull/44) |
| Release CI | [Node 22/24 database + browser](https://github.com/osborn-studio/osborn-pa/actions/runs/35685570281), [Monorepo Health](https://github.com/osborn-studio/osborn-pa/actions/runs/35685524142): passed |

The release was built from the previous live version with the three changes above. Other `main` changes and migrations were not included. No database migration, scheduler installation or worker activation occurred. Historical domains were left unchanged.

本次从原现网挑选上述三个提交发布，未携带主分支其余功能或迁移，未执行数据库迁移、安装调度器或激活 worker，也未改变历史域名指向。

## Verification / 验证

Seven HTTP smoke checks passed on both the candidate and live site: login 200; workspace and reader redirect to login; goals, items and source-policy APIs reject anonymous access with 401; capture-v2 returns the expected 503 `CAPTURE_DISABLED`. The live login page rendered in a real browser with zero observed console errors.

候选与现网各七项 HTTP 检查通过；真实浏览器登录页正常，观测到的控制台错误为零。回执写入、重放与去重在隔离 HTTP/PostgreSQL 和 CI 中验证，未冒充生产账号写入验收。

## Activation boundary / 开启边界

Production capture-v2 remains **off**. Deploying the receipt code does not activate the CLI, automatic IMA acquisition, scoring orchestration or Vault synchronization. These remain separate rollout tasks. Article scoring already available through existing paths must not be confused with a completed daily ingestion pipeline.

生产 capture-v2 仍**关闭**。部署回执代码不等于启动投递 CLI、IMA 自动采集、评分编排或 Vault 同步；既有评分能力不等于每日入库全链路已完成。

Rollback artifact: `https://tidecalendar-nunz8wjt6-gilosbornhellos-projects.vercel.app`. Operators must recheck current domain mappings before rollback. / 回滚前须重新核实当时的域名指向。
