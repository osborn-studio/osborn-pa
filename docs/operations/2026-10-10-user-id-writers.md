# `user_id` 写入边界清单与默认值观测（P0-a3）

依据：第二用户设计稿 §3.1「去默认值」四步法与不变量 I2（`docs/superpowers/specs/2026-10-09-second-user-design.md`），
计划 `docs/superpowers/plans/2026-10-09-second-user-p0a.md` 的 P0-a3。
生产事实来自只读导出 `docs/reviews/2026-10-09-second-user-evidence/production-catalog.txt`：
`public.saved_urls`、`public.goals`、`public.calendar_events`、`public.app_state` 四张表的 `user_id`
仍默认为 owner 的 UUID `9f250d89-20be-47bc-9e69-2d8e64ee88e9`（均 NOT NULL）；`articles_queue` 的默认值已由
`20260703191800_articles_queue_drop_owner_default.sql` 删除。

本包只做两件事，**不改变任何请求解析成谁**（那是 P0-b），也不改路由鉴权：

1. 迁移 `supabase/migrations/20261010120000_owner_default_observe.sql`：把四个常量默认值换成每表一个
   **记录调用的默认函数** `public.owner_default_<table>()`，每被求值一次就向 `public.owner_default_audit(table_name, at)`
   追加一行并返回 owner UUID。列默认值只在 INSERT **省略**该列时求值，所以审计行 = 「有写入方仍依赖默认值」。
   行触发器做不到这一点：BEFORE INSERT 看到的 `NEW.user_id` 已被默认值填好，分不清「显式传了 A」与「没传而默认成 A」。
2. 所有 JS 服务端写入方改为**显式** `user_id`；没有可用身份时抛 `USER_REQUIRED`（fail closed），不再静默省略字段。

## 1. 写入方清单

状态含义：
- **changed** — 本 PR 改为显式 `user_id` / 缺失即抛 `USER_REQUIRED`。
- **already explicit** — 之前就显式传 `user_id`，本 PR 未改。
- **retired** — 代码在写入前即退出，不会触达数据库。
- **read/update only** — 只读或只 UPDATE/DELETE 已存在的行，不会触发列默认值。

### 1.1 JS 写入方（INSERT / UPSERT）

| 位置 | 表 | `user_id` 来源 | 状态 |
| --- | --- | --- | --- |
| `apps/web/app/api/lib/knowledge/supabase.js:111` `recordSavedUrl()` | `saved_urls` | `scope.userId`，否则入参 `userId`；都没有 → 抛 `USER_REQUIRED`（原来是省略字段落到默认值） | changed |
| `apps/web/app/api/lib/knowledge/supabase.js:170` `enqueue()` | `articles_queue` | `scope.userId`，否则 `article.userId`；都没有 → 抛 `USER_REQUIRED` | changed |
| `apps/web/app/api/lib/services/canonical-goals.js:180` `createGoal()` | `goals` | `requireUserId(scope.userId)`；缺失 → 抛 `USER_REQUIRED`（原来 `if (scope.userId)` 可省略） | changed |
| `apps/web/app/api/lib/services/canonical-schedule.js:90` `createScheduleItem()` | `calendar_events` | `requireUserId(scope.userId)`；缺失 → 抛 `USER_REQUIRED` | changed |
| `apps/web/scripts/notion-to-supabase-backfill.mjs:174,236` goals / calendar_events upsert | `goals`, `calendar_events` | 环境变量 `OWNER_USER_ID`（必填，脚本启动即校验 uuid 格式）显式写入每一行；此前完全依赖列默认值 | changed |
| `apps/web/app/api/app-state/route.js:244` CAS create insert | `app_state` | `authorizedUserId(request)`（无 owner 兜底，401） | already explicit |
| `apps/web/app/api/app-state/route.js:255` legacy upsert | `app_state` | 同上 | already explicit |
| `apps/web/app/api/app-state/route.js` `cas-v2` → RPC `app_state_apply_operation(p_user_id, …)` | `app_state` | 路由解析的 `userId` 作为 `p_user_id` | already explicit |
| `apps/web/app/api/lib/services/canonical-life-links.js:26` → `createScheduleItem(..., { userId })` | `calendar_events` | `requireUser(scope)`（缺失 401）后显式传入 | already explicit |
| `apps/web/scripts/import-document.mjs:202` `saved_urls` insert | `saved_urls` | 无（代码在 `main()` 开头以 `KNOWLEDGE_LEGACY_WRITER_RETIRED` 退出，insert 不可达） | retired |

`recordSavedUrl` / `enqueue` 的所有调用方都经 `createKnowledgeRepository(scope)`（`lib/repositories/knowledge-supabase.js`）
或 `services/knowledge-save.js` 传入 `userId`；`createGoal` / `createScheduleItem` 的调用方
（`life/goals`、`life/calendar`、`life/commands`、`notion-goals`、`notion-schedule`、`knowledge-actionize`、
`life-horizon-actions`、`understand`）均先走 `resolveUserIdOrOwner` / `resolveAuthorizedUser` 再 `buildScope({ userId })`。
`resolveUserIdOrOwner` 的 owner 兜底**原样保留**（改解析是 P0-b）；本 PR 只保证它的结果被显式写进行里，而不是靠列默认值补。
唯一会触发 `USER_REQUIRED` 的生产情形是 `OWNER_USER_ID` 环境变量未设——这本来就是配置错误，之前被默认值静默掩盖。

### 1.2 只读 / 只 UPDATE 的触点（不触发默认值，列出以示核对完毕）

`knowledge-bridge`、`knowledge-briefing`、`knowledge-content`、`knowledge-list`、`lib/bridge/repository.js`、
`lib/knowledge/canonical-store.js`、`lib/knowledge/channel-import.js`、`lib/knowledge/reader-queries.js`、
`lib/repositories/knowledge-supabase.js`（`replaceOwned` / `update` 为 UPDATE）、`canonical-goals.js` 其余函数、
`canonical-schedule.js` 其余函数、`canonical-life-links.js` 的 DELETE、`completion-sync.js`（UPDATE）、
`notion-goals` / `notion-schedule` 的 id 解析、`sync/upsert-from-vault`（UPDATE）、
`scripts/sync-queue.mjs`（UPDATE）、`scripts/knowledge-vault-backfill.mjs`（SELECT）。

`apps/bot-telegram`、`apps/knowledge-mcp`、两个剪藏器、`packages/*` 不直连 Supabase，全部经 `/api/knowledge-save` 等路由写入。

### 1.3 SQL RPC 写入方（全部显式传 `p_user`，本 PR 未改）

| 迁移 | 表 |
| --- | --- |
| `20260913165000_knowledge_capture.sql:350`、`20260921010000_knowledge_legacy_write_fence.sql:477`（capture 投影） | `saved_urls` |
| `20260928120000_knowledge_ima_import.sql:113`（IMA 入库） | `saved_urls` |
| `20261006130000_knowledge_channel_import.sql:122`、`20261006140000_knowledge_channel_import_hardening.sql:151` | `saved_urls` |
| `20260921050000_knowledge_goal_command.sql:134` | `goals` |
| `20260917050000_app_state_operation_receipts.sql:74`、`20260919010000_app_state_write_fence.sql:223` | `app_state` |

统计：JS 写入触点 11 处（含 1 处 retired）；本 PR 改动 5 处；原本已显式 5 处；SQL RPC 已显式 7 处。

## 2. 迁移内容与权限

- `public.owner_default_audit(id bigserial, table_name text, at timestamptz default now())`：RLS 开、无策略，
  对 `anon` / `authenticated` / `service_role` 全部 REVOKE（含序列）。只有 postgres / 迁移角色能直接读。
- `public.owner_default_record(text)`：SECURITY DEFINER、VOLATILE；审计 INSERT 包在 `BEGIN … EXCEPTION WHEN OTHERS THEN NULL`
  里——观测永远不能让被观测的写入失败。对所有应用角色 REVOKE。
- `public.owner_default_saved_urls()` / `_goals()` / `_calendar_events()` / `_app_state()`：各自调用上面的记录函数并返回 owner UUID。
  **列默认值以执行 INSERT 的角色的权限求值**，所以必须让今天能向这些表 INSERT 的角色拥有 EXECUTE，否则省略 `user_id` 的写入
  会从「落到 owner」变成「permission denied for function」——这是观测阶段不允许引入的行为变化。
  因此：REVOKE PUBLIC / anon，GRANT EXECUTE 给 `authenticated`（浏览器端在 RLS 下写，`WITH CHECK auth.uid() = user_id`
  本来就只允许 owner 自己的会话用上这个默认值）和 `service_role`（全部 PA 服务端写入）。DB 测试用两种角色各验证了一次。
- `ALTER TABLE … ALTER COLUMN user_id SET DEFAULT public.owner_default_<table>()`，并重申 `SET NOT NULL`。四张表的
  `pg_policy` 与 `relrowsecurity` 在迁移前后逐字节相同（测试断言）。
- `public.admin_owner_default_audit_summary()` → `(table_name, inserts, first_at, last_at)`：STABLE SECURITY DEFINER，
  只有 `service_role` 可执行。

DB 合同测试：`apps/web/scripts/test-owner-default-observe-db.mjs`（CI 步骤「Owner default observation PostgreSQL contract」）。
覆盖：显式 `user_id` 不产生审计行；省略 `user_id` 得到 owner UUID 且恰好一行、表名正确；summary 计数一致；
`authenticated` / `service_role` 省略 `user_id` 均正常；审计表被人为弄坏时写入照常；迁移应用两次；
回滚恢复常量默认值并删除函数与表、策略不变；回滚两次再重新应用均正常。

## 3. 部署与观测流程

1. 先对生产应用迁移 `20261010120000_owner_default_observe.sql`（按 `pa-prod-migration-apply` 记忆中的单事务流程 + `schema_migrations` 行），
   再部署本 PR 的应用代码。顺序颠倒也安全（新代码对旧默认值同样显式写入），但先迁移能让 7 天观测从部署那一刻起算。
   无环境变量变更。
2. 部署完成后记下时间 `T0`。
3. 每天（或至少在第 7 天）从**只读**路径读 summary——不要用应用的 anon key，也不要写任何东西：

   ```sql
   -- psql 连生产只读副本 / 或 Supabase SQL editor（postgres 角色）
   set role service_role;
   select * from public.admin_owner_default_audit_summary();
   -- 期望：0 行。若有行，table_name 告诉你是哪张表，first_at/last_at 给出时间窗。
   ```

   以 postgres 角色直接查原表可看逐条时间，用于与应用日志比对：

   ```sql
   select table_name, at from public.owner_default_audit order by at desc limit 50;
   ```

4. 出现审计行时：对照本文 §1 的清单与 `at` 时间点附近的请求日志找到遗漏的写入方，修复后重新计时。
   不要为了「清零」去删审计行。
5. **`T0 + 7` 天内 summary 始终为 0 行** → 开 P0-h：一次迁移对四张表 `DROP DEFAULT`，并删除四个默认函数、
   `owner_default_record` 与 `owner_default_audit`。P0-h 之后，缺 `user_id` 的 INSERT 在数据库层直接失败（I2）。

## 4. 回滚

- 迁移回滚：`supabase/rollbacks/20261010120000_owner_default_observe.sql` 恢复四个常量默认值
  `'9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid`，删除函数与审计表；策略不受影响。
- 代码回滚：回退本 PR 即可，与迁移是否已应用无关（两种默认值对显式写入都是透明的）。
- **设计稿 §3.1 第 4 步的硬限制**：常量默认值**只允许在第二个用户存在之前**恢复。一旦有第二个账号，
  任何「补默认值」都等于把别人的数据归到 owner 名下——此时只能修复写入方，禁止运行回滚脚本。

## 5. P0-h 已执行（2026-10-20）

观测窗口 2026-10-09 → 2026-10-20，`owner_default_audit` 为 0 行。迁移 `20261020100000_drop_owner_defaults.sql` 对四张表 `DROP DEFAULT`（保持 NOT NULL），删除四个默认函数、`owner_default_record`、`admin_owner_default_audit_summary` 与审计表；迁移开头会在审计表仍有行时拒绝执行。本地验证脚本 `apps/web/scripts/test-owner-defaults-db.mjs`（CI 的 database-and-browser 任务也跑）。
此后缺 `user_id` 的 INSERT 在数据库层直接失败（I2）。回滚脚本只在 `auth.users` 恰有一个账号时允许恢复常量默认值。
