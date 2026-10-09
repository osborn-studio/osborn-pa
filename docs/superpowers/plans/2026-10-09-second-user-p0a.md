# P0-a 执行计划：第二位用户的数据库访问模型

依据：`docs/superpowers/specs/2026-10-09-second-user-design.md` v14 §3.1、§3.5、§11（P0-a）。Owner 2026-10-09 批准开始。

P0-a 拆成四个可独立合并、独立部署的 PR。每个 PR：spec 引用 → 失败测试先行 → 实现 → 本地 PG 全量测试 → `vitest` 全量 + `next build` → Codex 审计（`gpt-6-astra`，medium）到无 P1/P2 → PR → owner 合并 → 单事务应用迁移 → 部署。所有迁移幂等（测试里应用两次）并带回滚文件。**本阶段不改任何路由的授权行为，不邀请任何人**；A 的功能必须与今天一致。

## P0-a1 访问模型（本 PR）
迁移 `20261010100000_access_model.sql`：
1. `public.feature_grant(user_id uuid references auth.users on delete cascade, feature text check ~ '^[a-z_]{2,40}$', granted_at timestamptz default now(), granted_by uuid, primary key(user_id, feature))`；RLS 开、无策略；`revoke all` from anon/authenticated/service_role（只经 RPC）。
2. `public.has_feature(p_user uuid, p_feature text) returns boolean` SECURITY DEFINER STABLE，service_role 可执行；供 JS 的 `featureEnabled` 与后续 RESTRICTIVE 策略使用。
3. `public.service_principal(id uuid pk default gen_random_uuid(), kind text check in ('owner_integration','brain_worker','materializer_device','scheduler'), token_hash text unique check ~ '^[0-9a-f]{64}$', tenant_scope jsonb not null check jsonb_typeof='object', label text, created_by uuid, created_at, revoked_at, last_used_at)`；RLS 开、无策略；只经 RPC。
4. `api_tokens` 收权：`revoke insert, update, delete on public.api_tokens from authenticated`；保留 select 自己的行但**吊销 `token_hash` 列的 select**（列级 `revoke select (token_hash)`）；加列 `kind text check in ('clipper','ima_connector','bot')`（若已有 `scopes` 列保留不用）、`label`、`revoked_at`、`last_used_at`（已存在的列跳过）。
5. RPC（SECURITY DEFINER，`set search_path=''`）：
   - `public.issue_api_token(p_kind text, p_label text) returns jsonb`：`auth.uid()` 必须非空；生成 32 字节随机 token（base64url，43 字符），存 sha256，返回 `{id, token, kind, label, created_at}`（明文只此一次）；`authenticated` 可执行。每用户每 kind 最多 10 个未吊销 token，否则 `TOKEN_LIMIT`。
   - `public.revoke_api_token(p_id uuid) returns jsonb`：只能吊销自己的；`authenticated` 可执行。
   - `public.resolve_api_token(p_hash text) returns jsonb {user_id, kind}`：未吊销才返回；更新 `last_used_at`（节流到每分钟一次）；只 service_role。
   - `public.resolve_service_principal(p_hash text) returns jsonb {id, kind, tenant_scope}`：同上；只 service_role。
   - `public.admin_grant_feature(p_user uuid, p_feature text)` / `admin_revoke_feature` / `admin_register_service_principal(p_kind, p_token_hash, p_tenant_scope, p_label)` / `admin_revoke_service_principal(p_id)`：要求 `auth.uid()` 的 `profiles.role='admin'`，或由 service_role 带 `p_actor` 调用且 `p_actor` 为 admin；写 `audit_log`；`authenticated` 可执行（内部自检 admin）。
6. **admin 引导**：`update public.profiles set role='admin' where id = <OWNER_USER_ID 常量>`；断言 `count(*) filter (where role='admin') = 1`。常量用现有迁移里的 owner UUID `9f250d89-20be-47bc-9e69-2d8e64ee88e9`（与 `articles_queue_user_id_part_a` 一致）。
7. **A 的 grant 引导**：为 owner 写入 §3.1 清单的 18 个 feature；断言集合恰好相等。
8. 回滚文件：删函数、删表、恢复 `api_tokens` 权限与列（新加列 drop）、admin 置回 `user`。

JS（本 PR 不改任何现有授权判断，只新增库函数与测试）：
- `apps/web/app/api/lib/auth/feature-grant.js`：`featureEnabled(db, userId, feature)`（调用 `has_feature`），带 60 秒进程内缓存与 `__reset`。
- `apps/web/app/api/lib/auth/api-token.js`：`hashToken(token)`、`resolveApiToken(db, token)`、`resolveServicePrincipal(db, token)`、`issueApiToken(db, kind, label)`（经 session client）。
- 不接入 `resolve-user.js`（那是 P0-b）。

测试：
- `apps/web/scripts/test-access-model-db.mjs`（本地 PG 55439）：两用户 A（admin）、B；签发/吊销/解析/上限；B 不能读 `token_hash`、不能 insert；B 调 `admin_*` 被拒；A 调成功并写 `audit_log`；`has_feature`；admin 唯一断言；A 的 18 个 grant；迁移应用两次幂等；回滚后对象消失。
- `apps/web/__tests__/feature-grant.test.js`、`api-token.test.js`。
- CI：加入 `knowledge-reader.yml` 的 PostgreSQL 任务。

## P0-a2 按用户花费记账
迁移 `20261010110000_user_spend.sql`：`user_spend_limit(user_id, meter check in ('llm_text','embedding','brain_analysis'), window check in ('day','total'), limit_micro_cny bigint check >0, primary key(user_id, meter))`、`user_spend_ledger(reservation_id uuid pk, user_id, meter, request_id uuid, attempt_no int, reserved_micro_cny bigint, settled_micro_cny bigint, state check in ('reserved','settled','released','overrun'), window_start date, created_at, settled_at)`；RPC `spend_reserve(p_user, p_meter, p_upper_bound, p_request_id, p_attempt_no)`（对 `user_spend_limit` 行 `FOR UPDATE`；无行 → `SPEND_LIMIT_MISSING`；超限 → `SPEND_LIMIT`）、`spend_settle(p_reservation, p_actual)`（超预留标 `overrun`）、`spend_release(p_reservation)`；A 的限额引导（`llm_text` 50 元/日、`embedding` 10 元/日、`brain_analysis` 记账行）；并发测试（两次首次预留合计超限恰好一次成功）。JS：`lib/llm/spend.js`，本 PR **不接入** `client.js`（接入是 P0-d）。

## P0-a3 默认值观测
迁移 `20261010120000_owner_default_observe.sql`：`owner_default_audit(table_name, at)`；四个表各自的 `owner_default_<table>()` 函数替换常量默认值；回滚恢复常量。JS：`supabase.js:121,180` 等写入方的 `user_id` 改为必填（缺失抛 `USER_REQUIRED`），写入边界清单文档 `docs/operations/2026-10-10-user-id-writers.md`。观察 7 天后另开 P0-h 做 `DROP DEFAULT`。

## P0-a4 跨用户引用约束
迁移：`content_item(id, user_id)` 唯一约束；`grain(content_item_id, user_id)` 复合外键；其余父子表逐一列出；预检查断言生产无跨用户引用；`knowledge_search`/`knowledge_semantic_search`/`knowledge_briefing_sources`/`knowledge_activity` 对每个 JOIN 表加 `user_id = p_user`。测试：预置 B 所有、指向 A 文章的 grain（约束前），断言搜索不返回 A 的元数据；约束后插入被拒。
