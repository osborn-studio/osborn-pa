# 第二位用户设计：让另一个账号使用完整知识闭环

日期：2026-10-09。状态：草案 v14（已按 Codex `gpt-6-astra` 十三轮审计共 54 条修订），待 owner 审阅。涉及仓库：osborn-pa、osborn-brain、ima-to-obsidian，以及 Mac mini 上的本机任务。

生产状态证据（只读导出，只有计数与名称，无内容、无凭据）：`docs/reviews/2026-10-09-second-user-evidence/production-catalog.txt`。下文标 **[prod]** 的事实来自该文件；标 **[code]** 的来自 `origin/main b1f3bd3b`；其余仓库按调研结论给出。Supabase Auth 控制台设置（`disable_signup`、OAuth 提供方）无法导出，由 owner 在控制台核对。

## 0. Owner 的决定（2026-10-09）

1. 她的数据与 owner 的数据**默认完全隔离**。
2. Brain 用**方案 A**：一套云端运行时服务多个用户，按用户隔离队列、预算与数据。
3. 她的 IMA 采集跑在**同一台 Mac mini 上的第二个实例**。
4. 分阶段：先注册登录、手动剪藏、Reader 阅读；再接她的 IMA；再接她的 Brain；最后每日精选与学习。

第一位受邀用户：`rubebunjadeem@gmail.com`（下文"用户 B"；owner 为"用户 A"）。

本文在四个决定之上加了一个前置阶段（第 0 阶段：隔离地基）。调研发现今天即使 B 正常登录，也有路径会把她的内容送进 A 的 Notion、Obsidian 和 Telegram，让她在 A 的浏览器里看到 A 的缓存，或花 A 的钱而没有上限。第 0 阶段不改变四个决定，只是它们的前提。

## 1. 现状

### 1.1 已经做到的

- Supabase Auth 登录、邮箱确认、改密、重置已上线 **[code]**（doc 37 第 1 阶段）。
- `profiles` 表由 `auth.users` 插入触发器自动创建 **[code]** `20260904090000_account_profiles.sql:81-105`；**[prod]** 现有 1 个 profile，`role='user'`。**A 今天不是 admin**。
- **[prod]** `auth.users` 共 1 个用户；B 的邮箱不存在（按邮箱计数为 0）。
- **[prod]** 带 `user_id` 的表全部开启 RLS。public 下 68 张；其中 44 张有 `auth.uid() = user_id` 策略，24 张开启 RLS 但无策略，即只有服务端角色能访问。私有 schema（`brain_machine_private`、`brain_reading_private`、`knowledge_grain_private`、`llm_private`）的表同样只有服务端能访问。
- **[prod]** public 里 `authenticated`/`anon` 可调用的 SECURITY DEFINER 函数只有 `my_workspace_ids`、`my_writable_workspace_ids`、`update_own_profile`。其余 RPC 只授 `service_role`。
- `MULTI_TENANT_READS` 在 Vercel 生产环境存在（**[prod]** 变量名可见，值未读取）；`knowledge-briefing/route.js:72` 注释写"now that MULTI_TENANT_READS is on" **[code]**。第 0 阶段第一步确认其值为 `on`。
- IMA 导入 RPC 已按 `p_user` 隔离并去重 **[code]**。
- 删除账本 subject 按用户 HMAC 派生 **[code]** `brain-reading/ledger.js:16`：B 用同一命名空间即可。
- Brain 侧：feedback 回放游标按 owner 存储，ingest key 含 `user_id`。

### 1.2 还是单主人的地方

**注册与身份**
- `/register` 只在 `SIGNUPS_ENABLED=true` 时可达，生产未设 **[code]** `lib/supabase/middleware.js:27-32`；Supabase 侧 `disable_signup` 开启（doc 37 §8，owner 核对）。
- `/login`、`/register` 渲染 OAuth 按钮；只有 Supabase 的 `disable_signup` 能挡住 OAuth 新建用户 **[code]**。
- **[prod]** `user_id` 仍默认为 A 的 UUID 的表：`saved_urls`、`goals`、`calendar_events`、`app_state`（均 NOT NULL）。`articles_queue` 的默认值已由 `20260703191800` 删除。
- 写入帮助函数在没有 `userId` 时省略 `user_id` 字段，于是落到默认值 **[code]** `lib/knowledge/supabase.js:121,180`。

**浏览器侧**（第二轮审计新增）
- `components/TideCalendar.jsx:287` 用全局 localStorage 键 `humaner_notion_goals_cache` 缓存目标，`:446` 在请求返回前先渲染缓存；`lib/local/db.js:19` 的 Dexie 库 `osborn_pa_local_v1` 各 store 无用户维度；`settings/account/page.js:166` 的退出只 `signOut` 并跳转，不清缓存。**B 在 A 用过的浏览器里登录，会先看到 A 的目标与本地数据，即使所有 API 都正确拒绝。**

**请求如何变成 A**（`lib/auth/resolve-user.js`，约 53 处 **[code]**）
- `INTEGRATION_TOKEN`、`INBOX_TOKEN`、`CRON_SECRET` 映射到 A；无法解析时兜底为 A（`owner_fallback`）。
- `resolveUserIdOrOwner` 23 个调用点。
- `privilegedAuth`（`integration-auth.js:77-90`）只接受 A 的会话或 `INTEGRATION_TOKEN`，约 26 条路由由它把门。`privilegedBearerAuth`（:65）只认 `INTEGRATION_TOKEN`，knowledge-sync（:16）用它；`legacy-vault-client.js:38` 把这个 token 发给 obsidian-write。**`INTEGRATION_TOKEN` 是 A 的服务凭据，有现存的特权消费者。**
- 直接比较 owner 的用户路由：knowledge-read:49、knowledge-content:15、knowledge-digest-article:10、knowledge-translate:63、`brain-cloud/http.js:28`、`brain-reading/http.js:20`。
- 入库入口 `capture-entry.js:63` 只接受 `source ∈ {session, integration_token}`。

**即使身份正确，仍会越界的路径**
- **inbox**：`lib/services/inbox.js` 全局 Redis 键 `humaner:inbox`（:3），取出即删整个队列，用 A 的 `NOTION_TOKEN` 写 A 的 Notion（:30-31）。
- **旧保存路径**：`knowledge-save.js:173` 写库后调用 `tryDirectVaultWrite(path, markdown)`，不带用户；`legacy-vault-client.js:30` 用部署级 writer URL 与 A 的凭据直接写 A 的 vault；写不进去时进 `articles_queue`；`knowledge-sync/route.js:33` 的 `dequeue(10)` 不按用户过滤（`supabase.js:195`）。
- **每周摘要**：`knowledge-digest/route.js:51-60` 把标题发到全局 `TELEGRAM_CHAT_ID`。
- **花钱的路径**：旧保存路径同步调分类/标题 LLM（`classify.js:30`）；搜索对查询做嵌入（`search.js:89`）；翻译直接调 `complete`（`knowledge-translate/route.js:131`），摘要同理；保存后自动入队 grain 任务，`knowledge_grain_jobs_claim` 的日上限是部署级（`20261008100000:81-100`）。
- **物化传输**：`materialization-http.js:22-44` 只接受一个 owner/设备/token/epoch，全部来自环境变量。

**功能开关**
- 已有 `owner | allowlist`：`KNOWLEDGE_READER_V2`、`KNOWLEDGE_CAPTURE_V2`/`KNOWLEDGE_LEGACY_INGEST_V2`、`KNOWLEDGE_SOURCE_SETTINGS`、`LIFE_COMPLETION_COMMANDS`、`PA_SHELL_V3`。
- 只有 `'owner'`：`BRAIN_MACHINE_ENABLED`、`BRAIN_READING_ENABLED`、`BRAIN_DAILY_LOOP_ENABLED`、`BRAIN_DAILY_AUTOMATION`、`BRAIN_AUTO_ANALYSIS`、`BRAIN_POLICY_CONTROL_ENABLED`、`BRAIN_JEV_GRANTS_ENABLED`、`KNOWLEDGE_DIGEST_V2`。
- `BRAIN_MACHINE_ENABLED` 在 knowledge-list:95、list-badges:6、knowledge-briefing:25 是全局开关，在 `brain-cloud/http.js:28` 又要求 owner。

**共享凭据**
- `INBOX_TOKEN` / `NEXT_PUBLIC_INBOX_TOKEN`：剪藏器、Telegram bot 兜底、`/clip`、`/summary`、`/settings/clipper` 书签（`settings/clipper/page.js:23` 读服务端 `INBOX_TOKEN` 展示给任何登录用户）。**已分发在扩展与书签里，无法召回**。
- `IMA_CONNECTOR_TOKEN`：单一值 → A。`BRAIN_MACHINE_WORKER_TOKEN`：`authorizeWorker` 返回 A。
- `api_tokens`、`channel_identities` 存在但无代码使用；两表的 RLS 都允许用户对自己的行做任何操作（`20260703191700:44,60,81`），包括 `scopes`、`external_id`。

**全局单例与不可变表**
- `brain_reading_private.policy`（`operator_id`）、`learning_config`：一个运营者。策略 RPC 用同一个 `p_actor` 既做运营者校验又选数据（`20260924080000:63,80`）。
- `llm_private.config_version` 全局；`llm_private.usage` 无用户。
- **[prod]** 17 张表没有 `user_id`（含 `brain_machine_private.result/execution/feedback_receipt/jev_revocation`，它们通过 `job_id` 间接归属用户）。
- **[prod]** 18 个触发器附着在 DELETE 上。按函数行为分三类：无条件拒绝（`immutable_*`、`config_version_append_only`，覆盖 `brain_machine_private.result/execution/feedback/feedback_receipt/jev_*`、`pa_source_version/pa_bridge_outbox/pa_bridge_rejection`、`llm_private.config_version`）；有条件拒绝（`knowledge_legacy_write_guard`、`knowledge_legacy_policy_guard`，按写围栏许可放行）；清理触发器（`withdraw_daily_action` 是 AFTER DELETE，不阻断）。**今天对无条件拒绝的表没有任何合法删除途径。**删除流程按每个触发器函数的行为归类，不按数量。
- `brain-reading/service.js:31` 的 `clear` 只推进阅读 epoch、清阅读状态，不是账号删除。
- 定时任务按单人：brain-reading-daily、brain-policy-learning、brain-machine-health、knowledge-digest、auto-shift、notify、auto-gantt。

**Brain 云端运行时**（osborn-brain `a44aec5`）
- 一个 `cloud_machine.owner`；`validatePaSource` 要求 `job.user_id === owner`。
- 一份预算绑定整个运行时；调用记录不含用户；一次违规或迁移暂停所有人。`max_jobs` 终身上限，journal 硬上限 2002。
- 同时一个任务；worker 发一个 claim，PA 只按 A 回答。
- 出网中继 `pa-machine` 一个凭据、白名单无用户字段。
- `brain.sqlite` 只追加，没有按用户的清除路径。
- PA 侧 `recipe` 列约束为 `'pa-brain-machine/1'`（`20260923180000:9`），分析校验要求 `result.protocol === recipe`（`contract.js:28`；SQL :108）。

**IMA 采集**（ima-to-obsidian）
- KB id/name、凭据目录、vault 根、状态/锁/日志、launchd 标签写死为 A 的；`scrape.mjs` 支持 `--kb-id/--kb-name`，`ima_api.cjs` 支持 `IMA_CLIENT_ID/IMA_API_KEY`。连接器 `ima-connector.mjs` 支持 `--sync-dir/--state-dir/--token-file/--endpoint`。
- Mac 只有 `osborn` 一个系统账号，没有 B 的 vault。B 的文章可落在不被 Obsidian Sync 覆盖的暂存目录，**不能放进 A 的 vault**。
- IMA 凭据必须由 B 本人在 https://ima.qq.com/agent-interface 生成并在交互终端输入；运维人员不能替她获取或输入。

### 1.3 如果今天直接开放注册

1. B 在 A 用过的浏览器里登录，先看到 A 的目标缓存与本地库。
2. B 的内容经 inbox 进 A 的 Notion；经旧保存路径写进 A 的 vault；标题进 A 的 Telegram 摘要。
3. B 在 `/settings/clipper` 拿到 A 的 token，剪藏进 A 的账号。
4. 放宽 `privilegedAuth` 却仍调 `resolveUserIdOrOwner` 的路由把 B 当成 A。
5. 服务端角色绕过 RLS：约 60 个带用户参数的 RPC 调用点任一处传错即泄露。
6. OAuth 注册绕过 `SIGNUPS_ENABLED`。
7. B 花 A 的钱且无上限。
8. B 一旦存在就**无法删除**：`brain_machine_private` 与 `pa_*` 的无条件拒绝触发器挡住删除，`saved_urls` 的写围栏还需要许可。

## 2. 不变量（每个阶段都要守住）

- I1 **没有 owner 兜底。** 解析不出用户就拒绝；`resolveUserIdOrOwner` 与 `owner_fallback` 从用户路由退场。
- I2 **数据库不替任何人猜用户。** 所有 `user_id` 列无默认值；缺 `user_id` 的插入失败。
- I3 **凭据只属于一个人或一个明确的服务主体。** 个人 token 哈希存储、映射唯一 `user_id`、按 `kind` 限定可调用的路由；服务主体单独登记并限定租户范围。
- I4 **功能开关有名单**，名单在数据库。
- I5 **信任边界测试是 CI 门禁**：HTTP 层、直连表层、服务端 RPC 层三层（第 3.6 节）。
- I6 **定时任务按已开通用户迭代，交付目标按用户绑定**；没有已验证的个人渠道就跳过。
- I7 **清除即清除**：账号删除有独立、可恢复中断的流程；Brain 密钥销毁对在线库、备份、托管副本同时生效，且恢复流程先验证 tombstone 新鲜度。
- I8 **花钱的事按用户准入**：每次向模型供应商发起调用前做按用户的原子预留，结果未知时保留预留。
- I9 **一个请求只属于一个租户**：HTTP 身份、RPC 用户参数、任务/授权所有者、计费归属、交付目标必须相同。
- I10 **浏览器只显示当前账号的数据**：所有本地缓存与离线存储按已验证的用户 id 隔离；账号切换与退出清空。

## 3. 第 0 阶段：隔离地基（前置，不面向 B）

目标：不邀请任何人的情况下，把系统改成"多用户也不会串数据、不会串钱、能删除"。完成后 A 的使用体验不变。

### 3.1 数据库
- **去默认值**（**[prod]** 4 张表）。行触发器看到的是默认值已经填好的 `NEW.user_id`，分不清"显式传了 A"与"没传而默认成 A"，所以审计不能用触发器。做法：
  1. 把 4 张表的常量默认值换成每表一个**记录调用的默认函数**，例如 `ALTER TABLE saved_urls ALTER COLUMN user_id SET DEFAULT public.owner_default_saved_urls()`。该函数向 `owner_default_audit(table_name, at)` 追加一行并返回 A 的 UUID；只有在列被省略时才会被调用。
  2. 同时把所有写入方改为显式 `user_id`（`supabase.js:121,180` 改为必填，缺失即抛错），包括 Telegram bot、剪藏器、cron、物化、IMA 连接器、PowerSync/本地优先同步等所有写入边界，列成清单逐一核对。
  3. 部署后观察 7 天；`owner_default_audit` 为空后一次迁移 `DROP DEFAULT` 并删除函数与审计表。
  4. 回滚：B 存在之前可恢复常量默认值；**B 存在之后禁止恢复默认值**，只能修复写入方。
- `feature_grant(user_id, feature, granted_at, granted_by)`：RLS 开、无策略、服务端只读；只经 `ownerAdmin` RPC 写。环境变量白名单保留为兼容，第 1 阶段后移除。
- **A 的 grant 引导（P0-a，先于任何按 grant 的授权与 cron 枚举）**：A 不经过邀请流程，所以 P0-a 的迁移按**当前生产配置的审阅清单**为 A 写入 grant：`knowledge_reader`、`knowledge_capture`、`pa_shell_v3`、`knowledge_source_settings`、`life_completion`、`brain_machine`、`brain_reading`、`brain_daily_loop`、`brain_daily_automation`、`brain_auto_analysis`、`brain_policy_control`、`brain_jev_grants`、`knowledge_digest`、`semantic_search`、`workspaces`、`article_quality`、`translate`、`digest`（以 **[prod]** 环境变量名单与 `KNOWLEDGE_*_V2` 的当前值为据，逐项核对后入迁移）。迁移末尾断言 A 的 grant 集合恰好等于该清单；P0-d 的限额前置检查同时断言"至少一个用户有 grant"，不能因为没有 grant 而空通过。测试：删除环境变量兼容层后，A 的每个 cron（brain-reading-daily、brain-policy-learning、brain-machine-health、knowledge-digest）与每条按 grant 授权的路由仍对 A 正常工作。
- `api_tokens` 改造：
  - 收回 `authenticated` 的 INSERT/UPDATE/DELETE；SELECT 自己的行但不含 `token_hash`（列级权限或视图）。
  - 签发只经 SECURITY DEFINER RPC `issue_api_token(p_kind, p_label)`（`auth.uid()` 为所有者，返回明文一次）与 `revoke_api_token(p_id)`。
  - **每个 kind 允许的路由**（服务端解析后按 kind 校验，不符即 403）：`clipper` → knowledge-save/capture；`ima_connector` → knowledge-save 且 `channel='ima'`；`bot` → knowledge-save/capture。个人 token 不能调用任何管理面、读取路由或 inbox。
  - **`calendar_feed` 暂不作为可签发的 kind**：`calendar.ics/route.js:191,256,271` 读的是 A 的 Notion 日程库、全局 KV 缓存与 A 的时区，与 token 的用户无关；在日历数据源、缓存键、时区与授权都按租户改造之前，B 不能拿到任何日历订阅凭据。A 继续用现有 `CALENDAR_FEED_TOKEN`。多用户日历不在本项目范围。
  - `capture-entry.js:59-63` 的身份解析与 `source` 校验改为接受 `session`、`api_token:{clipper,ima_connector,bot}`，以及 `service_principal:owner_integration`（只解析为 A），保持 A 现有协议入库不中断。
- `service_principal(id, kind, token_hash, tenant_scope jsonb, created_by, revoked_at, last_used_at)`，只经 `ownerAdmin` RPC 写。kinds：`owner_integration`（今天的 `INTEGRATION_TOKEN`，`tenant_scope={users:[A]}`）、`brain_worker`、`materializer_device`。`resolve_service_principal(p_hash) → (kind, tenant_scope)`。
- `user_spend_limit(user_id, meter, limit_micro_cny, window)`、`user_spend_ledger(user_id, meter, reservation_id, reserved, settled, state)`（第 3.5 节）。
- **跨用户引用的数据库约束**：带 `user_id` 的子表若引用另一张带 `user_id` 的父表（`grain → content_item`、`knowledge_content_revision → content_item`、`knowledge_rule_score → revision`、`saved_urls ↔ content_item` 等），父子行的 `user_id` 必须相同。今天 `grain` 的策略只看 `grain.user_id`，外键不校验归属：B 可以直接插入一条指向 A 文章与修订的 B 所有 grain，`workspace_id` 为空也能通过。做法：逐表加复合外键 `(item_id, user_id) REFERENCES content_item(id, user_id)`（父表加对应唯一约束），不便加复合外键的表用 BEFORE INSERT/UPDATE 触发器断言归属一致。迁移前先扫描生产库，断言现有数据没有跨用户引用。
- **服务端查询的双重过滤**：所有以 `p_user` 为参数、且会 JOIN 到其他带 `user_id` 表的 RPC（`knowledge_search`、`knowledge_semantic_search`、`knowledge_briefing_sources`、`knowledge_activity` 等），每一个被 JOIN 的表都要带 `x.user_id = p_user`，不能只过滤起点表。第 3.6 节的 RPC 层测试增加这一场景：以 service_role 预置一条 B 所有、却指向 A 文章的 grain（在加约束之前的测试库里构造），断言搜索不返回 A 的标题、URL、canonical id。
- **admin 引导**：迁移把 `OWNER_USER_ID` 对应的 profile 置为 `role='admin'`，并断言 admin 恰好一行；此后所有 `ownerAdmin` 判定用 `profiles.role='admin'`，不再比较环境变量。

### 3.2 身份解析与路由分类
- `resolve-user.js`：
  - 会话优先，不受 `MULTI_TENANT_READS` 门控；确认该变量为 `on` 后，`buildScope.scopeReads` 恒为 true，再删除变量。
  - 同一请求同时带会话与 bearer 且解析到不同用户 → 409。
  - **统一的主体表示**：解析结果一律是 `{principal_type ∈ {session, api_token, service_principal}, kind, user_id, provenance}`。各路由的允许名单只看 `principal_type` 与 `kind`；`provenance ∈ {native, legacy_inbox, legacy_ima, legacy_integration}` 只用于审计与下线统计，**不参与授权判断**。入库入口（`capture-entry.js:63`）的名单因此是 `session`、`api_token:{clipper,ima_connector,bot}`、`service_principal:owner_integration`，与第 3.1 节一致；迁移后的 A 现有凭据必须有"经入库入口成功"的测试。
  - 个人 token 查 `api_tokens`；服务主体查 `service_principal`。
  - **legacy 凭据的处置**：`INBOX_TOKEN` 只授予 capture，且在第 3.3 节轮换；`IMA_CONNECTOR_TOKEN` 迁入 `api_tokens(kind='ima_connector')` 归 A；**`INTEGRATION_TOKEN` 不降级**，登记为 `service_principal(kind='owner_integration')`，继续服务 `privilegedBearerAuth` 的现有消费者（knowledge-sync、obsidian-write 的 writer 调用、legacy-vault-client），只能解析为 A。三者的 `provenance` 分别为 `legacy_inbox`、`legacy_ima`、`legacy_integration`，并在 P0-c 列出每个消费者与其切换顺序。
  - 删除 `owner_fallback`；`resolveUserIdOrOwner` 改为 `resolveUserOrReject`，23 处逐一迁移并加测试。
- `privilegedAuth` 的 26 条路由分类：
  - **保持 `ownerAdmin`**：inbox、notion.js 全部路由、obsidian-write、vault-image、portal-*、voice-*、calendar-feed-urls、knowledge-sync、knowledge-extract、knowledge-tts、LLM 设置、Brain 策略控制、worker 合同、物化传输。
  - **改为 `authenticatedUser` + feature_grant**：knowledge-list、knowledge-stats、knowledge-search、knowledge-briefing、life/tasks、life/priorities、life/commands。
  - **workspaces**：路由改为 `authenticatedUser`，但 B 在本项目内**不授予** `workspaces` grant。工作区策略允许成员跨用户读写（`20260802094000:60,73`），A 与 B 之间的共享属于另一个设计。HTTP 层的 grant 挡不住直连 PostgREST：现有策略允许任何登录用户创建自己的工作区（`20260802094000:52`）并给自己的 `content_item` 赋 `workspace_id`。因此在**数据库边界**加 RESTRICTIVE 策略，覆盖所有进入工作区的路径：`workspace` 的 INSERT 要求 `public.has_feature(auth.uid(), 'workspaces')`；`workspace_member` 的 INSERT/UPDATE 要求**被加入的目标用户** `has_feature(new.user_id, 'workspaces')`（防止 A 把没有 grant 的 B 拉进工作区）；`content_item` 与 `grain` 的 `workspace_id` 非空写入要求调用者有 grant；`my_workspace_ids()`/`my_writable_workspace_ids()` 在没有 grant 时返回空集，使读策略也闭合；HTTP 层 `knowledge-list/route.js:82-86` 的工作区读取对无 grant 用户返回空。`has_feature` 为 SECURITY DEFINER，读 `feature_grant`。B 没有该 grant，所以她不拥有、不属于任何工作区，`workspace_id` 恒为 null，第 8 节的删除不涉及工作区。
- 6 处直接比较 owner 的用户路由改为 `featureEnabled(feature, userId)`；8 个 `'owner'` 开关统一走共享 `featureEnabled`。

### 3.3 旧路径与共享凭据收口
- **非 owner 一律走 canonical 入库**：`knowledge-save` 解析用户后，若不是 A，强制 canonical 路径；`tryDirectVaultWrite`、`articles_queue.enqueue`、分类/标题 LLM 只在 `userId === A` 时执行。`knowledge-sync` 的 `dequeue` 加 `user_id = A` 过滤并断言队列无非 owner 行。
- **轮换并作废 A 的公共 token**：发出任何邀请之前，生成新的 `INBOX_TOKEN`，A 把剪藏器与书签换到新值或换到自己的个人 `api_tokens`，旧值从环境删除。验收项。
- `/settings/clipper`（:23 读服务端 `INBOX_TOKEN`，:25 用它生成书签）：数据库只存哈希，明文只在签发时返回一次。页面因此分两种状态：**签发动作**（按钮"生成新的剪藏凭据"→ 调 `issue_api_token('clipper')` → 本次响应里展示明文并一次性生成书签与扩展配置，页面提示"离开后不再显示"）；**之后的访问**只显示元数据（标签、创建时间、最近使用）与"吊销"按钮，要重新拿到书签必须再签发一次（旧的可同时吊销）。`/clip` 与 `/summary` 是登录用户在浏览器里使用的页面，改为**用会话鉴权**调用入库接口，不再内嵌任何 bearer；删除 `NEXT_PUBLIC_INBOX_TOKEN`。
- 自动分析改为按用户 `feature_grant('brain_auto_analysis')`，默认关。

### 3.4 定时任务与交付绑定
- brain-reading-daily、brain-policy-learning、brain-machine-health：按 `feature_grant` 用户逐个执行，单个失败不影响其他人。
- knowledge-digest：保持 owner-only，直到有**服务端专属**的已验证绑定：新表 `channel_binding(user_id, channel, external_id, verified_at, verified_by_nonce)`，RLS 开、无策略，只由 Telegram webhook 的验证 RPC 写入。`channel_identities` 收回 `authenticated` 的写权限，改经 RPC；`external_id` 变更触发器清空对应 `channel_binding.verified_at`。有已验证绑定的用户发到自己的 chat，否则跳过。
  - **绑定流程与 webhook 调度**：用户在 PA 会话页生成一次性码（随机 ≥ 128 bit，10 分钟过期，服务端只存哈希）；在 bot 私聊发送 `/link <码>`。`webhook/route.js` 在现有的 `isAllowedChat` 检查（:140）**之前**增加一个只匹配私聊 `/link` 命令的分支：原子地消费一次性码（`UPDATE … WHERE hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`），写 `channel_binding`，回复确认。所有其他消息仍走原有 owner 白名单；非白名单 chat 的非 `/link` 消息仍静默忽略；`/link` 分支绝不调用 `callUnderstand`（:57，使用部署凭据）或任何 owner 管线。
- **外部聊天机器人适配器**（Discord `discord/interactions`、Feishu `feishu/webhook`、Facebook、voice-* 等）：它们只校验平台签名或 webhook 口令，不校验**发起消息的人**是否是 A，然后用 A 的集成凭据调用下游并返回 A 的数据（Discord `/unread` 返回 A 的最近标题，`discord/interactions/route.js:49,60,141,151`；Feishu 返回 owner 统计，`feishu/webhook/route.js:173,222,387`）。任何能触达这些 bot 的人今天都能以 A 的身份读写。处置（第 0 阶段验收项）：每个适配器要么**停用**（删除平台侧 webhook 注册并在路由返回 410），要么在任何下游调用之前校验**发送者身份与会话/频道都绑定到 A**（服务端专属的 `channel_binding`，与 Telegram 相同机制），并以真实平台签名的消息、由非 A 身份发出，做拒绝测试。第 1 阶段邀请前，所有未完成绑定改造的适配器一律停用。
- **Telegram webhook：按发送者授权，不按 chat，且 fail closed**。今天 `webhook/route.js:39-46` 只比较 `chatId`，且两个白名单变量都缺失时放行所有 chat；普通消息随后用 A 的凭据调下游（:58,:70），语音直接付费转写（:155）；回调也只看所在 chat（:105,:121），`lib/brain-today.js:88` 解析回调时不看 `query.from.id`。在允许的**群**里，任何群成员都能以 A 的身份操作，A 的回复也对全群可见。改为：
  - 所有 owner 操作（文字、语音、回调）在任何下游调用之前，要求 `message.from.id` / `callback_query.from.id` 命中服务端的 A 发送者绑定（`channel_binding(user_id=A, channel='telegram', external_id=<A 的 user id>)`，由第 3.4 节的 `/link` 流程建立；迁移期可用 `TELEGRAM_ALLOWED_SENDER_IDS` 作为启动前的初始绑定来源）；匿名发送者、频道身份、`from` 缺失一律拒绝；
  - owner 操作与回复只接受**私聊**（`chat.type === 'private'`）；群聊消息除 `/link` 外全部静默忽略，不再向群里回复任何内容；
  - 发送者绑定或 chat 白名单任一为空时，拒绝一切普通消息（只保留 `/link` 分支）；
  - **下游凭据**：webhook 把 `INBOX_TOKEN` 发给 `/api/understand`（`webhook/route.js:58,70`），而 `/api/understand` 走 `privilegedAuth`（`understand/route.js:35`、`lib/notion.js:11`），只接受 A 的会话或 `INTEGRATION_TOKEN`。`INBOX_TOKEN` 被限定为只能 capture 之后，这条内部调用必须改用 `service_principal(kind='owner_integration')` 的凭据，并列入 P0-c 的 `INTEGRATION_TOKEN` 消费者清单（与 knowledge-sync、legacy-vault-client、Discord/Feishu 适配器同列）。所有"服务端代 A 调用自己"的内部请求都走这一个主体，`INBOX_TOKEN` 不再出现在任何服务端到服务端的调用里。
  - 测试：合法 webhook 签名下，B 在被允许的群里发文字、语音、回调，断言零下游调用、零花费、零回执；配置缺失与空字符串两种情况下 A 的消息也被拒绝；A 在私聊里的消息正常，且下游请求携带的是 `owner_integration` 凭据。
- notify / auto-shift / auto-gantt：A 的个人集成。它们今天由 `CRON_SECRET` 鉴权（`auto-shift:83`、`notify:176`、`auto-gantt:26`），不是会话。处置：`CRON_SECRET` 登记为 `service_principal(kind='scheduler', tenant_scope={users:[A]})`，这三条路由同时接受该调度凭据与 admin 会话，两条路径都有测试；调度凭据只能解析为 A，绝不进入用户路由的解析链。

### 3.5 按用户准入与限额（I8）
- 预留点放在**模型调用的统一客户端**（`lib/llm/client.js` 的 `complete`/`callLLM` 共同入口）与**嵌入的统一入口 `callEmbeddings`**（`embed.js`；`embedText` 与 `embedBatch` 都经过它，grain-worker 的批量嵌入 `grain-worker.js:48` 由此覆盖，并把 `job.user_id` 作为租户传入）。
- **预留粒度是每次供应商尝试**：一个逻辑请求 id 下，`client.js:90-134` 的每次尝试（最多 3 次、可跨供应商回退）各自 `spend_reserve(p_user, p_meter, p_estimate, p_request_id, p_attempt_no)`；成功的尝试 `spend_settle(actual)`；失败但可能已计费（超时、网络、5xx）的尝试**保留预留**，由对账任务按供应商用量核销；明确被拒（4xx 认证/参数）的尝试释放预留。幂等只用于"同一尝试的重复记账"，不用于合并不同的供应商执行。超限返回 `SPEND_LIMIT`，不调用。
- **预留金额是上界，不是估计**：每次尝试预留 `输入 token 数 × 输入单价 + 该尝试的 max_output_tokens × 输出单价`（单价与输出上限来自 `client.js:20-25` 的模型配置；嵌入按输入 token 数 × 单价；Brain 按预算文件的单篇上限）。无法计算安全上界（缺单价、缺输出上限）时拒绝调用。
- **限额用尽不是失败**：`spend_reserve` 超限返回独立错误码 `SPEND_LIMIT`，调用方把它与供应商失败区分开。grain worker 收到 `SPEND_LIMIT` 时不计入 `attempts`，把任务的 `next_run_at` 推到该用户额度窗口重置之后再回到 `queued`；`knowledge_grain_jobs_claim` 对额度已尽的用户直接跳过其任务。其他调用方（搜索、翻译）向用户显示"今日额度已用完"。测试：B 当日额度用尽后入队 10 篇，断言 10 篇都在次日窗口恢复并完成，`attempts` 不增长、没有任何一篇变成 `failed`。
- **核销规则**：成功 → 按实际用量核销，实际超过预留时按实际记账并标记 `overrun`（计入限额，触发告警，不回滚调用）；供应商拒绝但已计费（内容拒绝、格式错误输出）→ 按供应商报告的用量核销，无报告则保留全额预留；取消/超时/网络失败 → 保留全额预留，由对账任务按供应商用量核销或释放。并发：`spend_reserve` 先对该用户、该计量项、该窗口在 `user_spend_limit` 中的**那一行** `SELECT … FOR UPDATE`（没有行即拒绝），在同一事务内计算"已核销 + 未核销预留"的总额并插入新预留；锁在那一行上，而不是在新插入的预留行上，所以两次并发的首次预留必然串行。测试：两次并发预留，各自单独不超限、合计超限，断言恰好一次成功。
- 计量项与缺省行为：`llm_text`（分类、标题、翻译、摘要、grain 抽取）、`embedding`（**搜索查询与 grain 索引向量共用**）、`brain_analysis`。用户没有对应 `user_spend_limit` 行时**拒绝**，不是无限。
- **A 的限额引导（P0-a，先于 P0-d 的强制执行）**：A 已经存在，不经过邀请流程，所以 P0-a 的迁移为 A 预置每个计量项的 `user_spend_limit` 行，数值由 A 确认（本文建议：`llm_text` 每日 50 元、`embedding` 每日 10 元；`brain_analysis` 的上限继续由 Brain 预算文件决定，PA 侧行只做记账）。窗口按 UTC 日，窗口切换时未核销的预留保留到核销为止；迁移前已发生的用量不回填、不计入。P0-d 的部署前置检查：对每个已开通 `feature_grant` 的用户、每个其功能会触发的计量项，都存在限额行，否则部署拒绝。测试除"邀请 B"外必须包含"升级已有安装"：A 的现有 grain 抽取与嵌入（`grain-worker.js:39,48`）在升级后不中断。grain 抽取与索引是"文章可被语义搜索"的前提，所以凡是开通 `semantic_search` 的用户，必须同时有 `llm_text` 与 `embedding` 两行限额；邀请流程写 grant 时一并写入这两行（第 9.2 节给默认值）。
- 覆盖的直接调用点：`knowledge-translate/route.js:131`、digest 的 `generateDigest`、`classify.js:30`、`search.js:89`、`grain-worker.js:48`。
- `knowledge_grain_jobs_claim` 加按用户日上限并按用户轮转；部署级上限保留为总闸。
- `llm_private.usage` 加 `user_id`；设置页按用户展示。模型与价格配置保持部署级。

### 3.6 信任边界测试（I5）
- **HTTP 层**：以 B 的真实会话对全部 `app/api/**/route.js` 发请求，参数填 A 的标识：断言拒绝或空；写/删后 A 的行计数与内容哈希不变；付费动作后 A 的 `user_spend_ledger` 不增加；B 自己的正常操作成功。
- **直连表层**：以 B 的 `authenticated` PostgREST 客户端直接读写每张有策略的表，用 A 的主键：断言 0 行、写入失败；对 `api_tokens`、`channel_identities` 断言不能写。
- **服务端 RPC 层**，分两个独立断言：(1) 以 B 的 `authenticated` 角色直接调用每个 service_role 专用 RPC，断言权限拒绝（这只证明授权，不证明隔离）；(2) 以 `service_role` 调用，`p_user = B`，其余参数**故意传 A 的对象 id**（job、grant、saved、device、request），断言返回 NOT_FOUND/拒绝且 A 的行不变；同时以 `p_user = B` 传 B 自己的对象 id 断言成功（对照组）。从 `pg_proc` 枚举 public 与各私有 schema 下**所有**可被服务端调用的函数，**不论 `prosecdef`**（SECURITY INVOKER 的函数以 service_role 调用同样绕过 RLS，例如 `knowledge_grain_jobs` 迁移里的普通 SQL 搜索函数）；带用户类参数（`p_user|p_actor|p_user_id|p_owner`）的全部进入 (2)；不带用户参数的逐个人工审阅并在测试里登记，新增未登记函数时测试失败。
- **浏览器层**（I10）：同一浏览器 A 登录 → 退出 → B 登录，包括离线与慢响应场景，断言页面任何时刻不渲染 A 的数据。
- 加入 `knowledge-reader.yml` CI。

### 3.7 浏览器侧隔离（I10）
- 区分两类本地数据：**缓存**（可从云端重建：目标缓存、知识列表缓存）与**待发送的变更**（`lib/local/outbox.js`：IDB 事务成功即是对用户的持久确认，可能是唯一副本）。两类处置不同。
- 所有 localStorage/sessionStorage 键与 Dexie 库名加用户 id 后缀（`osborn_pa_local_v1:<uid>`、`humaner_notion_goals_cache:<uid>`）；读取前先取已验证的会话用户，没有会话不读。
- **legacy 数据迁移（只发生在 A 的浏览器里）**：升级后 A 首次登录时，先在 A 已验证的会话下**回放 legacy outbox 里的全部待发送变更**直到为空或全部失败；失败项整体复制到 `osborn_pa_local_v1:<A>` 的隔离区并提示 A 导出；之后才删除不带后缀的缓存。没有已验证会话时不碰 legacy 数据。
- 退出登录：清空当前用户的**缓存**与内存状态；**待发送变更保留在该用户的命名空间里**，停止回放、对其他账号不可见；该用户再次登录时继续回放。绝不静默删除待发送变更。
- 待发送变更带创建时的用户 id，回放时与当前会话不一致则不发送（留在原命名空间）。

### 3.8 第 0 阶段验收
- A 的全部功能与今天一致（全量 vitest、浏览器测试、生产冒烟）。
- **[prod]** 4 张表无默认值，审计函数与表已移除；`MULTI_TENANT_READS` 变量已删除；A 的 profile 为 admin 且唯一。
- 旧 `INBOX_TOKEN` 已轮换；A 的剪藏器已切换；`INTEGRATION_TOKEN` 已登记为服务主体且其消费者冒烟通过。
- 外部聊天机器人适配器逐个处置完毕（停用或已绑定发送者），Telegram 白名单 fail closed 已部署并测试。
- 四层信任边界测试在 CI 通过。
- 账号删除流程（第 8 节 PA 部分）可在本地 PG 对合成用户完整执行。
- 注册仍关闭。

## 4. 第 1 阶段：B 注册登录、手动剪藏、Reader 阅读

### 4.1 邀请流程
- 不开 `SIGNUPS_ENABLED`，Supabase `disable_signup` 保持开启（owner 在控制台核对）。
- 新表 `user_invite(email, invited_by, invited_at, expires_at, user_created_at, accepted_at, grants jsonb, status ∈ {pending, created, accepted, expired, revoked})`。
- `ownerAdmin` 路由 `POST /api/admin/invite {email, grants}`：
  1. 写 `user_invite(pending)`，24 小时过期；
  2. Supabase Auth Admin `inviteUserByEmail(email, {redirectTo: /auth/callback?next=/auth/set-password})`；
  3. `auth.users` 插入触发 `handle_new_profile`（幂等）；新触发器按邮箱匹配 `user_invite`，写 `feature_grant`，状态置 `created`；grant 写入失败则触发器失败、用户创建回滚、邀请保持 `pending`。
  4. **`accepted` 只在 B 设好密码并首次登录时**由 `/auth/set-password` 完成后的服务端调用置位。
- 重发：`pending` 或 `created`（账号已建但未完成设密）且过期的邀请可重发；`accepted` 拒绝。
- 回调：邀请链接带 `token_hash&type=invite`，当前回调只处理 `code`（`callback/route.js:14`）；增加 `verifyOtp({token_hash, type})` 分支，再重定向 `/auth/set-password`（复用 reset 页逻辑）。
- 在全新浏览器里端到端测试。
- `/login`、`/register` 隐藏 OAuth 按钮，仅 `OAUTH_PROVIDERS_ENABLED=true` 时显示。

### 4.2 B 能做什么
- 用 `issue_api_token('clipper')` 生成剪藏 token，剪藏进自己的账号（canonical 入库）。
- 在 `/knowledge` 阅读、搜索自己的文章（`knowledge_reader`、`semantic_search` grant，搜索嵌入受限额）。
- 评分 worker 按 `feature_grant('article_quality')` 迭代（可选）。
- 不开通：Brain 分析、每日精选、学习、IMA、翻译、摘要、本地物化。

### 4.3 验收
- B 登录后看到空资料库；剪藏一篇后只在她的库出现；A 的库、Notion、vault、Telegram 无变化；A 的浏览器退出后 B 登录看不到 A 的缓存。
- 四层信任边界测试以 B 的真实账号再跑一遍。
- 对 B 执行一次完整账号删除演练（在预览环境或本地），再重新邀请。

## 5. 第 2 阶段：接她的 IMA

### 5.1 ima-to-obsidian（M）
- profile：`~/.config/ima-profiles/<name>.env`，由 `IMA_PROFILE=<name>` 选择：`IMA_KB_ID`、`IMA_KB_NAME`、`IMA_CONFIG_DIR`、`IMA_VAULT_ROOT`、日志/锁/状态前缀。四个脚本读 profile；`configure-auth.py --profile <name> --kb-id <id>`；`ima_api.cjs` 增加 `IMA_CONFIG_DIR`。
- 第二个 launchd `com.osborn.ima-kb-sync.<name>`，北京时间 03:00，与 A 错峰。
- 输出目录 `/Volumes/AIMATE_WORK/<name> knowledge/IMA-KB-<她的KB名>/`，不在 A 的 vault 内。

### 5.2 连接器（S）
- 包装脚本与 plist 参数化：`com.osborn.ima-connector.<name>`，独立 `--sync-dir/--state-dir/--token-file`。
- token 由 B 用 `issue_api_token('ima_connector')` 生成，并由她决定是否交给 A 放到 Mac 上（第 9 节）。台账先播种。

### 5.3 PA（S）
- `knowledge-save` 按 `api_tokens.kind='ima_connector'` 解析用户（第 0 阶段完成）。

### 5.4 本地物化：本阶段明确不做
- 物化传输是单 owner、环境变量配置（`materialization-http.js:22-44`）。给 B 物化需要 `service_principal(kind='materializer_device', tenant_scope={user})` 与路由改造，列为可选包 P5。

### 5.5 验收
- 两个导入器互不阻塞；她的文章只进她的账号；A 的 IMA 照常；她的日志只含计数与标题。

## 6. 第 3 阶段：她的 Brain（方案 A）

### 6.1 PA 侧合同
- Brain worker 的 token 登记在 `service_principal(kind='brain_worker', tenant_scope={users:[A,B]})`；`authorizeWorker` 返回该 `tenant_scope`。
- **传输协议与产物配方分离**：`recipe` 保持 `'pa-brain-machine/1'`；传输版本用请求头 `X-PA-Machine-Protocol: 2`。
- **协议 2：每个 worker 操作都带 `user_id`**（claim、job、start、publish、report、shadow_check、feedback_pending、feedback_replay、feedback_outbox、feedback_ack）。PA 校验 `user_id ∈ tenant_scope`，以该用户作所有 RPC 的 `p_user`；带 `job_id/grant_id` 的操作在 SQL 再校验所有者 = `p_user`（I9）。`http.js:5` 字段白名单同步。
- 协议 1 在过渡期只对 A 有效；Brain 升级确认后下线。

### 6.2 Brain 侧
- 配置 `cloud_machine.owners: [{user, max_jobs, budget}]`；schema、`configure_machine.py`、`install_release.py` 同步；新增 owner 后保持硬暂停直到对账。
- **租户绑定（I9）**：每次 claim 记录本轮用户 U；`validatePaSource` 要求 `reply.job.user_id === U`；处理、授权检查、发布、计费都用 U；不等即 `validation` 搁置。成员检查在此之上。
- 公平调度：按 owners 轮转 claim，单活任务规则不变。
- 按用户预算：绑定键 `runtime:<user>`；调用记录加 `user`；`canStart/reserve/settle` 带 user；一个用户的违规只停该用户；迁移 CLI 加 `--user`；启动对账逐预算。`max_jobs` 按用户；journal 2002 运行时硬上限写入文档。
- 中继与 transport 白名单加 `user_id` 与协议头。
- **按用户可清除（I7，方案 A 的上线条件）**：
  - 含用户内容的字段按用户密钥加密存储；
  - 用户密钥**不进入** `brain.sqlite` 与 `.cms` 备份；托管副本以 owner 的备份证书加密，存于 Mac `~/.osborn/brain-cloud-backup/user-keys/`；
  - **tombstone 日志**是带单调序号与哈希链的追加文件，Brain 主机与 Mac 托管各一份；
  - `erase {user}` 的完成条件（四者齐备才向 PA 回执）：主机密钥已销毁；Mac 托管副本已由脚本销毁并返回签名确认；tombstone 已追加并同步到两份日志；**删除账本已持久确认**一条 `brain_tombstone` 记录（见下）。PA 随后把 tombstone 序号写入 `user_deletion`；
  - **账本合同扩展（前置工作包 P3-d，osborn-brain `ops/deletion-ledger`）**：今天的账本客户端只按 subject 推进/读取 epoch（`brain-reading/ledger.js:19-27`）。扩展：新增记录类型 `brain_tombstone {subject, seq, log_head_hash}` 的写入端点（PA 以现有 token 写，幂等）和一个**不按 subject** 的读取端点 `brain_tombstone_head → {max_seq, log_head_hash}`（恢复手册用）。账本的 schema、API、测试与部署记录都随 P3-d 入库；P3-c 依赖 P3-d。
  - **恢复新鲜度（独立于 PA 与 Brain 备份的水位）**：权威不是 PA 的表（PA 自己也可能被恢复到旧状态），而是**删除账本**（`ledger.osbornpa.com`，已经是擦除的独立权威）。PA 完成一次 Brain `erase` 时，向账本写一条 tombstone 记录，内容为 `{user_subject, brain_tombstone_seq, log_head_hash}`。恢复手册在**恢复会话内**（选定备份之后、启动之前，15 分钟内）从账本读取最新的 `(seq, log_head_hash)` 写入主机的 `/etc/osborn-brain/deletion-watermark.json`。Brain 启动时要求：该文件存在、取得时间在 15 分钟内、本机 tombstone 日志的最大序号 ≥ 水位序号且日志在该序号处的哈希等于 `log_head_hash`；任一不满足拒绝启动（fail closed）。不与备份自身记录的序号比较。
  - **托管副本不进任何备份**：Mac 上的 `user-keys/` 目录排除在 Time Machine 与一切备份作业之外（`tmutil addexclusion`，并在目录内放置说明文件），销毁即不可从 Mac 备份复活。
- 备份、恢复演练、主机重建文档同步更新（CI 演练：两个 owner、两份预算、销毁一方密钥后恢复备份读不出其内容、日志过旧拒绝启动）。

### 6.3 操作顺序
1. 排空、对账、硬暂停。
2. 部署 PA（接受协议 2，兼容协议 1 仅对 A）。
3. 安装 Brain 新版本（含中继更新）。
4. `configure_machine.py` 加入 B 与她的预算；`service_principal.tenant_scope` 加 B。
5. 逐预算对账，恢复准入与运行。
6. B 在 Reader 授权第一篇；确认任务只在她的队列、费用只记她的预算、A 的预算不变。

### 6.4 费用
- B 的分析走同一 DeepSeek 凭据，钱从 A 的账户出；按用户预算是记账与限额，不是付款分离（第 9 节）。

## 7. 第 4 阶段：她的每日精选与学习

- `brain_reading_private.policy`、`learning_config` 加 `user_id`，主键 `(user_id)`；现有行归 A。
- **运营者与租户分离**：策略 RPC 增加 `p_user`（目标租户）并保留 `p_actor`（调用者）。`p_actor = p_user` 为用户自助（暂停/恢复自己的推荐、标注、看自己的报告）；`p_actor` 为 admin 且 `≠ p_user` 为运营者操作（配置 B 的策略开关、应用学习建议），写 `audit_log`；其他组合拒绝。admin 判定用 `profiles.role`（第 3.1 节已引导）。
- **操作回执归属租户**：`brain_reading_private.policy_operation` 今天按 `actor` 归属（`20260924080000:10`），A 对 B 的操作回执会算在 A 名下。加 `user_id`（目标租户）列，幂等键改为 `(actor, user_id, runtime_generation, id)`，现有行回填 `user_id = actor`；第 8 节按 `user_id` 删除回执，与 actor 无关。
- 策略包部署级共享；激活/回滚是运营者操作。
- cron 按 `feature_grant` 用户迭代；删除账本同一命名空间；标注与校准报告已按用户。
- 学习器只出建议；谁能看到针对 B 的建议见第 9 节。

## 8. 账号删除（I7）：与"清除阅读状态"分开

现有 `clear` 只重置阅读闭环。账号删除是独立流程，`user_deletion(user_id, requested_at, step, tombstone_seq, completed_at)` 记录进度，中断后从当前步骤继续。

**删除机制**：不可变与写围栏触发器是正确的日常保护，删除流程不绕过它们，而是走一条**窄授权通道**：SECURITY DEFINER RPC `account_erase_step(p_user, p_step)`（service_role 专用，只能由删除流程调用）在事务内设置 `set_config('pa.erasure_user', p_user, true)`；每个 `immutable_*`/`*_guard` 触发器函数增加一个分支：当 `current_setting('pa.erasure_user', true)` 等于该行归属用户（直接 `user_id`，或经 `job_id → job.user_id` 等已定义的归属路径）时允许 DELETE，否则照旧 `RAISE`。归属路径在迁移里逐表列出（`result/execution/claim/authorization_request → job.user_id`；`feedback_receipt → feedback.event_id → feedback.user_id`；`jev_revocation → jev_grant`；`pa_* → pa_source_link/user_id`；`llm_private.usage → user_id`；`policy_operation → user_id`（第 7 节新增的目标租户列）；`config_version` 不属于用户、不删除）。删除顺序：`feedback_receipt` 先于 `feedback` 先于 `result/execution/claim` 先于 `job`。测试数据集必须包含一个已回执（acknowledged）的 feedback。

**围栏（含直连写）**：`user_deletion` 一旦有行，(a) 吊销该用户所有 `api_tokens`，从所有 `service_principal.tenant_scope` 移除，删除 `feature_grant`；(b) 对**每一张** `authenticated` 可写的表（含工作区策略覆盖的 `content_item`、`workspace_member`、`workspace`）增加一条 **RESTRICTIVE** 策略 `NOT EXISTS (SELECT 1 FROM user_deletion WHERE user_id = auth.uid())`，而不是改写现有宽松策略；`authenticated` 可调用的 definer RPC（`update_own_profile`、`my_*`）开头同样检查并拒绝；(c) HTTP 层对该用户返回 410；(d) Brain 发 `hold {user}`，等待在途任务结束或搁置；(e) **grain worker**：`knowledge_grain_jobs_claim` 与 `spend_reserve` 对 `user_deletion` 中的用户直接跳过/拒绝；该用户已发出的租约全部作废：按 `knowledge_grain_job` 的 CHECK 约束（租约字段要么全空、要么全有），把 `lease_until` 与其余租约字段**一起置空**并把状态回到 `queued`，而不是只改到期时间；这些行随后被删除流程一起删掉；等待正在执行的 grain 任务结束或超时后才进入第 3 步；加入"删除与 worker 并发"的测试（worker 在删除中途持有租约，断言不会写回已删除用户的 grain）；(f) IMA 导入器/连接器实例停用（Mac 手工，文档列路径）。B 在本项目内没有工作区，所以不涉及工作区所有权转移。

**步骤**：
1. 围栏并排空（上文）。
2. Brain：若该用户曾被加入 owners，发 `erase {user}` 并等待第 6.2 节的四项完成条件全部满足的回执（主机密钥销毁、Mac 托管副本销毁确认、双份 tombstone 已追加、账本 `brain_tombstone` 持久确认）；从未加入的用户跳过此步。
3. PA 数据：经 `account_erase_step` 按依赖顺序删除 `brain_reading_private.*`、`brain_machine_private.*`（含经 job 归属的 `result/execution/feedback_receipt`）、`knowledge_reading_outcome`、`knowledge_grain_*`、`pa_source_version/pa_bridge_*/pa_source_link`、`knowledge_*`、`content_item/revision/source_asset`、`saved_urls`、`app_state`、`goals`、`calendar_events`、`user_settings`、`channel_identities/channel_binding`、`llm_private.usage`、`audit_log`（保留删除记录本身）、`profiles`，最后 `auth.users`（级联）。每步幂等，FK 与触发器清单随迁移入库。
4. 账本：按 subject 写 tombstone（已有）。
5. Mac：她的 IMA 暂存目录、连接器状态、评分状态由 A 删除。
6. 备份：PA 每日导出（30 天）与 Brain `.cms`（7 天）到期后不再含她的内容；Brain 备份因密钥已销毁即刻不可读。

**阶段归属**：PA 部分（P6-a）在第 1 阶段邀请前完成并演练；Brain 部分（P6-b）随第 3 阶段 P3-c 一起落地，先于 B 的 Brain 开通。

## 9. Owner 的决定（2026-10-09 已全部确认，按推荐）

1. 邀请机制：管理员邀请邮件，公开注册保持关闭。
2. 费用：A 付；B 的限额为 `brain_analysis` 累计 50 元、`embedding` 每日 1 元、`llm_text` 每日 2 元；翻译/摘要不开通；超限只停她。
3. B 的 IMA 凭据与连接器 token 放在 A 的 Mac、同一 macOS 账号下（接受）。
4. 针对 B 的学习建议只有 A 作为运营者可见。
5. 第 1 阶段为 B 开通评分 worker 与语义搜索。
6. Brain 用方案 A，按本文的"按用户密钥 + 密钥不入备份 + 双份 tombstone + 恢复先验新鲜度"方案。
7. inbox / Notion / Telegram 摘要保持 A 专用。

原问题清单保留如下，供追溯。


1. **邀请机制**：管理员邀请邮件（本文方案），还是开 `SIGNUPS_ENABLED` 加邮箱白名单？推荐前者。
2. **谁付 B 的费用与限额**：本文默认 A 付；B 的限额：`brain_analysis` 累计 50 元；`embedding`（搜索查询 + grain 索引）每日 1 元；`llm_text` 每日 2 元，第 1 阶段只用于 grain 抽取（翻译/摘要不开通，`feature_grant` 没有就不会走到计费）。超限只停她，并在 Reader 提示"今日额度已用完"。
3. **B 的凭据放在 A 的 Mac 上**：IMA 凭据与连接器 token 在同一 macOS 账号下。接受，还是为她建第二个 macOS 用户？
4. **B 能否看到针对她的学习建议**，还是只有 A 作为运营者看？
5. **评分 worker、搜索嵌入**是否在第 1 阶段就为她开通。
6. **Brain 可清除方案**：按用户密钥 + 密钥不入备份 + 双份 tombstone 日志 + 恢复先验新鲜度（本文）。接受其复杂度，还是改为同主机第二实例（B-lite）？B-lite 需要模板化 systemd 单元、第二个系统用户、第二套凭据与 socket，但隔离、预算、备份、清除的边界天然分开。
7. **inbox / Notion / Telegram 摘要**：按本文保持 A 专用，还是也为 B 多用户化？

## 10. 风险（高到低）

1. 第 0 阶段触及约 53 处身份解析与多条旧路径；遗漏即 A↔B 串数据。缓解：四层信任边界测试做 CI 门禁，先于任何邀请。
2. 旧公共 token 已散落；不轮换就永远有效。缓解：第 3.3 节轮换是验收项。
3. 不可变触发器与删除通道：窄授权通道若实现有误，会打开删除任意行的口子。缓解：GUC 只能由 `account_erase_step` 在事务内设置，触发器只放行归属匹配的行，测试覆盖"GUC 设为 A 时删不掉 B 的行"。
4. Brain 三方合同同窗口切换；缓解：协议头分离配方、协议 1 过渡期兼容、先部署 PA。
5. 按用户加密与双份 tombstone 是新机制；缓解：CI 演练覆盖销毁、恢复、过旧日志拒启。
6. 预算核心账本改动；缓解：沿用现有迁移设计加 `user` 维度。
7. 去默认值顺序；缓解：记录调用的默认函数计数为 0 再 DROP。
8. 浏览器缓存改键会让 A 的现有缓存失效一次；缓解：登录时整体删除 legacy 缓存，云端是权威数据源。
9. B 的凭据物理上在 A 的机器（第 9.3 节）。
10. 同 IP 两份微信抓取流量；缓解：错峰 + 失败退避。

## 11. 工作包与顺序

| 包 | 仓库 | 内容 | 规模 |
|---|---|---|---|
| P0-a | osborn-pa | 记录调用的默认函数 + 审计表、显式 `user_id` 写入清单、`feature_grant`、`api_tokens` 收权/签发/按 kind 授权、`service_principal`、`user_spend_*`、admin 引导迁移、跨用户引用的复合外键/触发器与 JOIN 双重过滤 | L |
| P0-b | osborn-pa | 身份解析重写、23 处迁移、`privilegedAuth` 分类、8 个开关统一、会话+bearer 冲突、`capture-entry` source 扩展 | L |
| P0-c | osborn-pa | 非 owner 强制 canonical；直写 vault/队列/分类仅 owner；`dequeue` 过滤；`INTEGRATION_TOKEN` 消费者清单与服务主体登记；`INBOX_TOKEN` 轮换；`/settings/clipper` 改造 | M |
| P0-d | osborn-pa | 统一客户端的按用户预留与核销（含翻译、摘要、分类、嵌入、grain、Brain enqueue）；LLM 用量加 `user_id` | M |
| P0-e | osborn-pa | cron 按用户迭代；`channel_binding` 与 Telegram `/link` 验证；digest 按已验证绑定交付 | M |
| P0-f | osborn-pa | 浏览器侧隔离：缓存与 Dexie 按用户键、退出清空、离线写入带用户 | M |
| P0-g | osborn-pa | 四层信任边界测试 + CI | L |
| P0-h | osborn-pa | `DROP DEFAULT` 迁移（审计为空后） | S |
| P6-a | osborn-pa | 账号删除：`user_deletion`、窄授权删除通道（触发器分支）、围栏策略、步骤实现与本地演练 | L |
| P1 | osborn-pa | `user_invite`、邀请 RPC、回调 `token_hash` 分支、`/auth/set-password`、accepted 置位、OAuth 隐藏、全新浏览器验收、删除演练 | M |
| P2-a | ima-to-obsidian | profile 机制、`configure-auth --profile/--kb-id`、plist 模板 | M |
| P2-b | osborn-pa + Mac | 连接器实例化、暂存目录、台账播种、文档 | S |
| P3-a | osborn-pa | 协议 2：协议头、全部操作带 `user_id`、worker 服务主体、SQL 所有者校验 | M |
| P3-b | osborn-brain | owners 配置、租户绑定、轮转 claim、按用户预算与迁移、中继/transport | L |
| P3-c + P6-b | osborn-brain | 按用户加密、密钥托管、双份 tombstone、`erase`/`hold`、恢复新鲜度检查、CI 演练 | L |
| P3-d | osborn-brain（ops/deletion-ledger） | 账本 `brain_tombstone` 写入与全局 head 读取端点、PA 客户端扩展、部署 | M |
| P4 | osborn-pa | policy/learning_config 按用户；运营者/租户分离；每日精选与学习按用户 | M |
| P5（可选） | osborn-pa | 按设备绑定租户的物化传输登记 | M |

每个包独立：spec → 计划 → TDD → 全量验证 → Codex 审计到无 P1/P2 → PR → owner 合并 → 应用迁移后部署。**第 0 阶段与 P6-a 全部完成并在生产验收后，才发邀请。**

## 12. 验证计划（跨阶段）

- 单元与集成：现有全量 vitest；每包新增测试。
- 数据库：本地 PG 17 + pgvector；四层信任边界脚本；每个迁移含回滚并应用两次；删除通道的"错误 GUC 删不掉他人行"测试。
- 浏览器：Playwright 以 A、B 两个真实会话走 Reader、设置、Today、邀请流程、同浏览器切换账号。
- Brain：`bun run verify`；CI 云端安装演练加"两个 owner、两份预算、销毁一方密钥后恢复备份读不出其内容、tombstone 过旧拒绝启动"。
- 生产：每次部署后以 B 的会话冒烟（看不到 A 的任何标题、分析、token、缓存；A 的 Notion/vault/Telegram 无变化），以 A 的会话冒烟（功能不变）。
- 证据：每个阶段验收后，用与 `production-catalog.txt` 相同的只读查询重新导出并入库。
