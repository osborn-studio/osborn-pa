# P6-a 执行计划：账号删除（PA 部分）

依据：`docs/superpowers/specs/2026-10-09-second-user-design.md` v14 §8（账号删除）、§2 I7、§3.8（第 0 阶段验收"删除流程可在本地 PG 对合成用户完整执行"）、§10 风险 3、§11（P6-a）。Brain 部分（`hold`/`erase`、双份 tombstone）是 P6-b，本包只实现 PA 侧，并对"该用户曾进入 Brain"的情况**拒绝继续**（fail closed），不跳过。

本包一个 PR、一个迁移 `20261012100000_account_deletion.sql`（+ 回滚）、一个编排脚本、一组 DB 与 HTTP 测试。不改变任何现有用户的行为：没有 `user_deletion` 行时，所有新分支都不生效。

## 0. 生产事实（2026-10-10，从完整迁移链建库盘点）

- 117 张应用表；106 张有 `user_id/owner_id/actor` 列或指向 `auth.users` 的外键。
- 指向 `auth.users` 的外键：56 条 `ON DELETE CASCADE`，17 条 `NO ACTION`（`brain_machine_private.{authorization_request,claim,feedback,jev_grant,job}`、`brain_reading_private.{account,action_draft,event,plan}`、`public.{app_state,knowledge_goal_receipt,pa_bridge_grant,pa_bridge_outbox,pa_bridge_rejection,pa_bridge_scope,pa_source_link,pa_source_version}`），1 条 `SET NULL`（`brain_reading_private.policy.operator_id`）。
- 32 张表有归属列但没有外键（`llm_private.usage`、`knowledge_*` 多张、`pa_lh_private.*`、`strategic_radar_*` 等），删 `auth.users` 不会带走它们。
- 4 张表没有归属列，经父行归属：`brain_machine_private.{execution,result}`（→ `job`）、`feedback_receipt`（→ `feedback`）、`jev_revocation`（→ `jev_grant`）。
- DELETE 触发器：无条件拒绝 `brain_machine_private.immutable()`（8 张表）、`public.pa_bridge_immutable()`（`pa_bridge_outbox/pa_bridge_rejection/pa_source_version`）、`llm_private.reject_change()`（`config_version`，不属于用户，不删）；有条件拒绝 `app_state_fence_private.guard_write()`、`knowledge_fence_private.guard_write()`（`saved_urls/articles_queue`，有写策略时拒绝无许可的 DELETE）；清理型 `withdraw_daily_action`（AFTER，不阻断）、`channel_identities_unverify`（AFTER）。

## 1. 数据模型

```
public.user_deletion(
  user_id uuid PRIMARY KEY,            -- 无外键：auth.users 删除后记录保留
  requested_at timestamptz NOT NULL DEFAULT now(),
  requested_by uuid NOT NULL,          -- 发起的 admin（access_admin_actor）
  step text NOT NULL CHECK (step IN ('fenced','drained','brain_cleared','pa_erased','auth_erased','ledger_tombstoned','completed')),
  brain_state text NOT NULL DEFAULT 'unknown' CHECK (brain_state IN ('unknown','never_enrolled','erase_required')),
  ledger_target_epoch bigint,          -- 写账本之前持久化的目标 epoch
  ledger_operation_id uuid,            -- 与目标 epoch 一起持久化的 UUID（账本合同要求 operation_id 为 UUID）；重放用同一对值
  ledger_epoch bigint,                 -- 账本确认后的 epoch
  completed_at timestamptz,
  detail jsonb NOT NULL DEFAULT '{}'   -- 每步的计数（表名→删除行数），不含内容
)
```
RLS 开、无策略、RPC-only。读取进度用 service 专用的 `account_erase_status(p_user) RETURNS jsonb`（`step`、`brain_state`、`ledger_target_epoch`、`ledger_operation_id`、`ledger_epoch`、`detail` 计数；不含内容），编排脚本的 `--resume` 只用它与 `account_erase_step` 等 RPC，不直接读表。`requested_by = user_id` 被拒绝（不能删除自己；A 是唯一 admin）。A（`OWNER_USER_ID`/唯一 admin）被拒绝：`ACCOUNT_ERASE_OWNER_FORBIDDEN`。

## 2. 窄授权删除通道（风险 3）

`public.account_erasure_permits(p_owner uuid) RETURNS boolean`（STABLE，SECURITY DEFINER，search_path=''）：
`current_setting('pa.erasure_user', true) = p_owner::text AND EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = p_owner AND d.step IN ('brain_cleared','pa_erased','auth_erased','ledger_tombstoned'))`（覆盖 `pa_erased`、`auth_erased` 与 `completed` 前复查三处的删除）。

两个条件缺一不可：GUC 任何会话都能设置，但 `user_deletion` 行只有 service 通过 `account_erase_begin` 能写，且只放行**该行归属用户**的行。所以"把 GUC 设成自己/别人"既删不掉 A 的行，也删不掉未进入删除流程的用户的行。

触发器函数改写（`CREATE OR REPLACE`，原逻辑原样保留，只在最前面加 DELETE 分支）：
- `brain_machine_private.immutable()`：`IF TG_OP='DELETE' AND public.account_erasure_permits(brain_machine_private.row_owner(TG_TABLE_NAME, to_jsonb(OLD))) THEN RETURN OLD; END IF;`。`row_owner` 按表列出归属路径：`job/claim/authorization_request/feedback/jev_grant → user_id`；`result/execution → job_id → job.user_id`；`feedback_receipt → event_id → feedback.event_id → feedback.user_id`；`jev_revocation → grant_id → jev_grant.user_id`；未知表返回 NULL（→ 照旧拒绝）。
- `public.pa_bridge_immutable()`：三张表都有 `user_id`，同样分支。
- `app_state_fence_private.guard_write()`、`knowledge_fence_private.guard_write()`：DELETE 且 `account_erasure_permits(OLD.user_id)` 时 `RETURN OLD`（在加锁之后、策略判断之前，保持锁顺序不变）。
- `app_state_fence_private.guard_policy()`、`knowledge_fence_private.guard_policy()`（策略表 `app_state_write_policies`、`knowledge_legacy_write_policies` 的守卫，今天只在 `auth.users` 行已不存在时放行 DELETE）：同样加 `account_erasure_permits(OLD.user_id)` 分支，使 `pa_erased` 能删除已激活围栏的用户的策略行。测试覆盖两种围栏都已激活的用户。
- `llm_private.reject_change()` 不改（`config_version` 不属于用户）。

测试（必须）：GUC=A 且 A 无 `user_deletion` 行 → 删 A 的 `result` 失败；GUC=B、B 在删除中 → 删 A 的 `result` 失败、删 B 的成功；GUC=B 但 B 的 step 仍是 `fenced` → 失败；authenticated 角色设置 GUC 后直接 DELETE → 失败（RLS/权限）。

## 3. 围栏（`account_erase_begin`，一个事务）

`public.account_erase_begin(p_user uuid, p_actor uuid DEFAULT NULL) RETURNS jsonb` — admin（`access_admin_actor`），authenticated + service_role 可执行，幂等（已有行返回当前状态）。同一事务内：
0. **前置检查（工作区）**：设计 §3.2 规定 B 不拥有、不属于任何工作区，但工作区的数据库边界限制（RESTRICTIVE 策略）尚未落地。所以 begin 显式拒绝 `ACCOUNT_ERASE_WORKSPACE_UNSUPPORTED`，只要该用户拥有任何 `workspace`、是任何 `workspace_member`、或任何其他用户的行（`content_item`/`grain` 等的 `workspace_id`）引用了该用户拥有的工作区——删除这类工作区会级联删除 A 的成员关系并清空 A 内容的 `workspace_id`，绕过按行归属的放行判断。工作区所有权转移不在本包。测试：A 引用 C 的工作区时 begin 被拒、A 的行一行未变；C 没有任何工作区关系时正常。
1. 插入 `user_deletion(step='fenced')`。
2. 吊销该用户所有 `api_tokens`（`revoked_at=now()`）；`service_principal`：**所有**主体的 `tenant_scope.users` 中移除该用户（`tenant_scope` 是 JSON，没有外键，删 `auth.users` 不会带走它）；移除后 `users` 为空的主体同时吊销；删除该用户的 `feature_grant` 与 `user_spend_limit`（`spend_reserve` 因此按 `SPEND_LIMIT_MISSING` 拒绝；另加显式检查，见 5）。`completed` 前的复查断言没有任何主体的 `tenant_scope` 含该用户。
3. 删除 `channel_binding`/`channel_link_nonce`（交付立即停止）。
3b. 其余凭据一并撤销：`pa_materializer_private.device_grant`（`revoked_at=now()`）；`brain_machine_private.jev_grant` 中未过期且未撤销的，插入 `jev_revocation`（追加型，不触碰不可变行）。`pa_bridge_grant` 没有撤销列，由下面的服务路径围栏挡住。**凭据清单**（`api_tokens`、`service_principal`、`feature_grant`、`user_spend_limit`、`channel_binding`、`channel_link_nonce`、`device_grant`、`jev_grant`、`pa_bridge_grant`）写在迁移注释里；CI 断言 begin 后该用户在清单每张表都没有"有效"的行（按各表的有效条件），并断言名字匹配 `grant|token|device|credential|secret|session|binding|nonce|principal|invite` 的新表必须加入清单或显式排除。
4. auth：`auth.users.banned_until = now() + interval '100 years'`（**有限**时间戳：Supabase Auth 用 Go `*time.Time` 读取该列，pgx 拒绝把 infinity 赋给 `time.Time`，写 infinity 会让加载该用户报错），删除 `auth.sessions`（`user_id uuid`，比较 `user_id = p_user`）与 `auth.refresh_tokens`（Supabase 定义为 **`user_id varchar`**，比较 `user_id = p_user::text`）中该用户的行（存在才执行，`to_regclass` 判断）。已签发的 access token 在过期前仍可解码，由 RESTRICTIVE 策略与 pre-request 兜底。生产验证（部署后只读）：`auth.users.banned_until` 列类型为 `timestamptz`；真实 Auth 的封禁行为在第 1 阶段对 B 的删除演练里验证。
5. 作业租约（每张表按各自的状态 CHECK 选择目标状态，租约字段**一起置空**）：`knowledge_grain_job` → `queued`；`public.knowledge_job`（抽取与覆盖作业，状态只允许 `ready/leased/retry_wait/succeeded/dead/cancelled`）的 `ready/leased/retry_wait` 行 → `cancelled`；评分作业表按其 CHECK 同样处理（实现时逐表核对约束并在测试里覆盖每种持租约状态，确保 begin 不会因 CHECK 失败整体回滚）。worker 的完成调用随后得到租约丢失，不会写回。

**直连写闭合**：
- 两个**零参数**判定函数（不接受任意用户 id，避免成为"某人是否在删除中"的探测接口）：`public.account_deletion_self_pending() RETURNS boolean`（`auth.uid()` 在 `user_deletion` 中）与 `public.account_deletion_request_guard() RETURNS void`（同一判定，命中时 `RAISE SQLSTATE 'PT410'`）。二者 SECURITY DEFINER、STABLE、search_path=''，**EXECUTE 授予 anon、authenticated、service_role**（策略与 pre-request 在角色切换之后以调用者身份执行，见 PostgREST 文档"pre-request 在 impersonation 之后"）。`rpc-registry.json` 登记为 `audience: authenticated, anon_allowed: true`，reviewed 注明"零参数，只读 auth.uid() 自身的删除状态"。
- 对每一张 `authenticated` 有 INSERT/UPDATE/DELETE 权限且开启 RLS 的表，迁移用 `DO` 循环加一条 RESTRICTIVE 策略 `account_deletion_fence`（FOR ALL TO authenticated USING/WITH CHECK `NOT public.account_deletion_self_pending()`）。
- **PostgREST pre-request**：覆盖 authenticated 可调用的所有 SECURITY DEFINER RPC（它们绕过 RLS）。迁移里在 `authenticator` 角色存在时 `ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.account_deletion_request_guard'` + `NOTIFY pgrst, 'reload config'`（`DO` 块判断角色存在；本地 harness 没有该角色）。本地测试用 PostgREST 的 `PGRST_DB_PRE_REQUEST` 配置项启动真实 PostgREST，验证 A、B、anon、service_role 四种请求：只有 B 得到 HTTP 410，其余照常。
- **唯一的 hold 函数 `account_erase_inner.hold(p_user)`**（SECURITY DEFINER，放在不经 PostgREST 暴露的 schema，EXECUTE 授予 anon、authenticated、service_role，所有包装——DEFINER 与 INVOKER——与显式改写的写入方都调用它）：总是先取该用户删除锁的**共享**模式；然后**只在调用者有权知道目标用户状态时**检查 `user_deletion` 并在删除中时 `RAISE 'ACCOUNT_DELETION_PENDING' USING errcode='42501'`——调用者是 service_role、或目标就是 `auth.uid()`、或调用者是 admin（`profiles.role='admin'`）。普通 authenticated/anon 调用者以别人的 uuid 调用时**只加锁、不检查**，由 inner 原有的授权（`ACCESS_ADMIN_REQUIRED`）或 RLS（返回空）给出与"任意无权访问的 uuid"完全相同的结果，不形成删除状态探测口。测试：A 以外的普通用户用 B 的 uuid 调用搜索与 admin 函数，在 B 删除前、删除中、删除后得到逐字节相同的响应。
- **与授予/签发串行（一把锁、两种模式，避免死锁）**：按用户的删除锁键 `hashtextextended('account-erase:'||p_user,0)`。**只有** `account_erase_begin` 以排他模式取（`pg_advisory_xact_lock`），并且它在事务里**第一件事**就取这把锁，之后才更新任何行；begin 不再取其他已有的锁。所有其他参与者只以**共享**模式取（`account_erase_inner.hold(p_user)`：`pg_advisory_xact_lock_shared` 后检查 `user_deletion`，命中则 `ACCOUNT_DELETION_PENDING`），且必须在**取任何行锁或自身 advisory 锁之前**调用：通用包装函数在调用 inner 之前调用它（见下）；不带用户参数、按 `auth.uid()` 或令牌解析用户的写入方——`issue_api_token`、`channel_link_begin`、`channel_link_complete`（先无锁解析出目标用户）、`knowledge_materialization_device_access`（先**无锁**按令牌哈希查出 `user_id`，调用 hold，再按原逻辑 `FOR SHARE` 锁定并重新校验授权行）——改写为同样的顺序。共享锁之间互不阻塞，所以写入方彼此之间不新增等待；同一事务里重复取同一把共享锁（嵌套包装）是可重入的。竞争测试用两条连接、取锁后暂停的交错事务，覆盖：每类写入方 vs begin（两种先后）、写入方 vs 写入方、设备访问（持有授权行时）vs begin，断言无死锁、无超时、结束后该用户没有有效凭据。
- **`admin_register_service_principal` 的目标用户**：它的目标用户在 `p_tenant_scope.users`（JSON）里，通用包装只会 hold `p_actor`，所以显式改写：先解析 `p_tenant_scope.users`，要求每个元素是存在于 `auth.users` 的 uuid，按升序逐一 `account_erase_inner.hold`（删除中或不存在即拒绝），然后才插入主体与审计。测试：单租户与多租户登记 vs begin 两种先后（取锁后暂停）、`completed` 之后以已删除用户登记被拒且不产生指向该用户的审计行。
- **凭据解析感知删除**：`resolve_api_token`、`resolve_service_principal` 的查询加 `NOT EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = …)`，所以无需新增每请求查询；命中删除中的用户时等同于无效凭据（401）。HTTP 测试覆盖个人 token 与服务主体两种凭据。
- CI 覆盖测试（同 rpc-registry 思路）：枚举 authenticated 可写表，断言每张都有 `account_deletion_fence`；新增表没有该策略即失败。

**服务路径围栏（通用规则，不按函数族列举）**：规则——public 中**所有** service_role 可执行、**SECURITY DEFINER**、带用户参数（与信任边界 `USER_PARAMS` 相同：`p_user`/`p_actor`/`p_user_id`/`p_owner`，类型 `uuid`）的函数，一律加外层包装；函数带多个用户参数时（如 admin 函数的 `p_actor` 与 `p_user`），外层按 uuid 升序对每一个都调用 hold。**SECURITY INVOKER 函数也包装，但保持 INVOKER**：它们依赖调用者的 RLS（`search_grains`/`search_grains_vector` 信任传入的 `p_user_id`，靠 RLS 保护），而应用实际以 **service_role** 调用它们（`knowledge/search.js:66,93`，绕过 RLS），所以同样需要按目标用户检查删除状态。外层与 inner 都保持 SECURITY INVOKER；INVOKER 外层以调用者身份执行，所以 hold 函数本身放在**不暴露 schema** 里（见下），EXECUTE 授予 authenticated、anon、service_role（API 无法直接调用它）；inner 的 EXECUTE 授权与原函数相同（调用者以自身权限执行它，RLS 照旧生效）。测试：迁移后 **authenticated 与 service_role 的本人搜索都成功**（返回预期行，不只是"未报错"）、跨用户与匿名搜索仍被拒；service_role 对删除中的用户搜索得到 `ACCOUNT_DELETION_PENDING`。其余**除非**在迁移的 `account_erase_private.service_exception(fn regprocedure, reason text)` 中显式豁免并写明理由。豁免只给"删除期间必须照常运行或已自带处理"的函数：`account_erase_*` 自身、`llm_usage_record`（丢弃该用户的行）、`account_erase_inner.hold` 本身、`spend_*`（自带拒绝）、各 worker 的 `*_jobs_claim`（不带用户参数，自带跳过删除中的用户）、`knowledge_coverage_enqueue`（由 `current_revision_id` 更新的触发器调用，此时调用方事务已持有行锁；所以它**只检查、不加锁**：删除中则不入队，漏网的入队行由删除扫描删掉）、`resolve_*`/`has_feature`/`feature_grant_users`（返回空/false）等，实现时逐个核对。
包装方式（不复制函数体，**可重复执行**）：迁移把每一对包装记录在元数据表 `account_erase_private.wrapped(public_fn regprocedure, inner_fn regprocedure, security text, user_args text[])`。`DO` 块按上述规则从目录选出函数；在 `wrapped` 中已有记录的，校验配对（inner 存在、同签名、外层安全模式与记录一致、外层定义调用 `account_erase_inner.hold`）后跳过，绝不再移动外层；只移动未包装的并写入记录。迁移测试把整个迁移连续应用两次，第二次无变化。其余步骤：对每个 `ALTER FUNCTION … SET SCHEMA account_erase_inner`（新建的**不经 PostgREST 暴露**的 schema，inner 因此无法被直接 RPC 调用来绕过外层检查）。DEFINER 函数的 inner 撤销全部 EXECUTE（外层与其同一属主，可调用）；INVOKER 函数的 inner 保留与原函数相同的 EXECUTE，并给同样的角色 `account_erase_inner` 的 USAGE（只用于外层以调用者身份调用；schema 不在 API 暴露列表中）。然后再按 `pg_get_function_arguments`/`pg_get_function_result` 生成**同签名**外层：先 `PERFORM account_erase_inner.hold(<用户参数>)`，然后调用 inner 并原样返回（SETOF/TABLE 用 `RETURN QUERY`），外层继承原授权。`account_erase_begin` 取同一把锁的**排他**模式，所以在途的包装调用（例如 `brain_jev_access` 的 `shadow_authorize` 正在插入新授权）先完成、begin 再撤销；begin 提交之后的调用都被拒绝。所有参与者都先取删除锁、再取各自的锁，顺序一致。这同时是 PA 侧的 `hold`：该用户停在 `BRAIN_ERASE_REQUIRED` 期间，Brain（机器分析、JEV、阅读、每日、策略）、bridge、reader 与本地物化都拿不到她的数据。`knowledge_materialization_device_access` 按上节改写（先解析用户、再 hold、再锁行），同时 begin 撤销 `device_grant`。
CI 断言（从目录枚举，不靠名单）：满足规则的函数要么在 `wrapped` 中有记录且通过同样的配对校验，并断言 `account_erase_inner` 不在 PostgREST 暴露的 schema 中，要么在 `service_exception` 中；新增函数两者都不是即失败。另：以 `p_actor` 写入用户数据的 service 函数（如 `llm_test_reserve(p_actor)` 写 `llm_private.test_reservation`，`actor` 无外键）同样被包装，测试在 `completed` 之后以已删除用户调用 `llm_test_reserve` 被拒绝、不重建任何行。回归测试：每个包装函数对 A 的调用结果与包装前一致（复用信任边界 rpc 层的探针调用），对删除中的用户返回 `ACCOUNT_DELETION_PENDING`；`brain_jev_access` 的 `shadow_authorize` 与 begin 两种先后交错（取锁后暂停）各测一次。

**worker/准入（所有 service 路径，不受 authenticated 策略约束）**：
- 领取：`knowledge_grain_jobs_claim`、`knowledge_extract_jobs_claim`、`knowledge_score_jobs_claim`、`knowledge_coverage_jobs_claim` 跳过 `user_deletion` 中的用户；`knowledge_coverage_enqueue` 对其不入队。
- 完成：`knowledge_grain_job_complete(p_user, …)` 带用户参数，按通用规则包装；`knowledge_extract_job_complete`、`knowledge_score_job_complete`、`knowledge_coverage_job_complete` 的签名是 `(p_job_id, p_lease_token, p_result)`、**没有**用户参数，所以显式包装（同样移入 `account_erase_inner`）：外层先**无锁**按 `p_job_id` 查出作业归属用户（`knowledge_job`/评分作业表的 `user_id`；查不到则直接交给 inner 走原有的"作业不存在"路径），调用 `account_erase_inner.hold(user)`，再调用 inner 走原有的加锁与重新校验路径。四个完成函数都因此在 inner 取账户/条目/作业行锁之前先取共享删除锁，避免"完成持有作业行锁、begin 持排他锁等该行、完成再等共享锁"的死锁；删除中则得到 `ACCOUNT_DELETION_PENDING`（worker 把它当作该作业的终止结果，不重试）。**规则**：被豁免、不先取删除锁的顶层函数，不得在取行锁之后再调用任何被包装的函数；豁免表逐条注明是否满足。交错测试：完成事务在取得作业行锁后暂停，begin 进入并等待，完成继续——断言无死锁、begin 成功、无写回。
- 计费：`spend_reserve` 返回 `ACCOUNT_DELETION_PENDING`；`llm_usage_record` 对 `user_id` 在 `user_deletion` 中的行**丢弃**（返回计数 `dropped_deleted`，不报错，避免晚到的计费回写重建该用户的数据）。
- CI 断言：public 中 service 可执行的 `*_jobs_claim` 与 `*_enqueue` 定义引用 `user_deletion`（只检查）；`*_job_complete` 是外层包装（定义引用 `account_erase_inner.hold`，`account_erase_inner` 中有同签名 inner）；新增 worker 函数未处理即失败。测试覆盖三个按作业 id 的完成函数的真实签名。

**HTTP 层**：会话已被吊销/封禁，`getUser()` 失败 → 401；个人 token 与服务主体已吊销且解析感知删除 → 401；直连 PostgREST → 410（pre-request）。**偏离说明**：设计 §8(c) 写"HTTP 层对该用户返回 410"。本包只有直连 PostgREST 返回 410；Next 路由对会话与凭据两条路径都返回 401——请求在被识别为该用户之前就已失败（会话被 auth 作废、凭据解析为空），要返回 410 必须先识别出"这是正在删除的用户"，那需要保留已吊销凭据到用户的映射并为每个请求多一次查询，收益只是状态码不同。两种状态码对客户端都是"不可再用"。

## 4. 步骤（`account_erase_step(p_user, p_step)`，service_role 专用，每步幂等）

| step 之后 | 动作 |
|---|---|
| `fenced` → `drained` | 两个条件都满足才推进：(1) 距 `requested_at` 已过**独立的排空下限 15 分钟**（大于路由最长执行时间与 LLM 单次超时之和，覆盖 begin 之前已被接纳、仍在途的请求与模型调用）；(2) 该用户没有任何持有租约的作业行。否则返回 `{ok:false, code:'DRAIN_WAIT', retry_after}`，编排脚本按 `retry_after` 等待重试 |
| `drained` → `brain_cleared` | Brain 判定，**只有持久证据都表明"从未开通"才推进**，否则停下：该用户没有任何 `brain_machine_private.job`、`brain_reading_private.account`、`pa_bridge_grant` 行；begin 时的 grant 快照（存于 `detail`）不含 `brain_*`；且 `audit_log` 中**从未**出现 `event='access.feature_granted' AND payload->>'user_id'=p_user AND payload->>'feature' LIKE 'brain\_%'`（`admin_grant_feature` 是除 owner 引导外唯一的授予途径，且每次授予都写这条审计；`admin_revoke_feature` 物理删除 grant，但审计保留，所以"授予后又撤销"仍会被识别）。满足则 `brain_state='never_enrolled'` 并推进；否则 `erase_required`，返回 `BRAIN_ERASE_REQUIRED`（P6-b 前一律停在这里，不删任何内容数据）。审计表缺失或查询失败一律视为"不明"，停下 |
| `brain_cleared` → `pa_erased` | 一个事务：`set_config('pa.erasure_user', p_user, true)`；按 `account_erase_private.plan`（迁移写入的有序清单）逐表 `DELETE ... WHERE <归属谓词>`，记录每表行数到 `detail`；最后断言：对清单里每张表，归属谓词计数为 0。重复执行幂等（再次删除得到 0 行） |
| `pa_erased` → `auth_erased` | 一个事务、GUC 同样设置：**先按清单再扫一遍**（排空期之后晚到的行，包括会挡住 `auth.users` 删除的 NO ACTION 子行，如晚到的 `pa_bridge_outbox`），计入 `detail.late_rows`；然后 `DELETE FROM public.profiles WHERE id=p_user`、`DELETE FROM auth.users WHERE id=p_user`（级联剩余 56 条 CASCADE 外键与两张策略表）。中断后从 `pa_erased` 重跑时同样先扫后删 |
| `auth_erased` → `ledger_tombstoned` | 编排脚本：若 `ledger_target_epoch` 为空，先 `latest(user)` 得到 N，调用 `account_erase_ledger_intent(p_user, N+1)` **持久化**目标 epoch 与一个新生成的 UUID `ledger_operation_id`（同一事务；已持久化则原样返回，不覆盖）；然后以**同一** `(ledger_target_epoch, ledger_operation_id)` 调用 `advance`（已有协议，`LEDGER-CONTRACT.md` 要求 operation_id 为 UUID，同一 operation 重放幂等）；成功后 `account_erase_record_ledger(p_user, epoch)`（要求 `epoch = ledger_target_epoch`）。中途崩溃（账本已持久、回执丢失，或回执已到、PA 记录前崩溃）后重跑，用同一目标重放，不会请求 N+2。账本不可用时停在 `auth_erased`，可重试 |
| `ledger_tombstoned` → `completed` | 先**复查**清单内每张表与 `auth.users` 中该用户计数为 0（捕获排空期之后仍晚到的写入；有残留则在同一事务按清单再删一遍并记入 `detail.late_rows`），再置 `completed_at=now()`；`user_deletion` 行永久保留（不含内容） |

`account_erase_private.plan(ord int, relation regclass, predicate text, note text)`：迁移写入，按外键拓扑序（子先于父）。**环的处理**：(1) **同表自引用边**（如 `pa_source_version.supersedes_version_id` 及其同表复合外键）不参与表级拓扑排序；这类表的该用户行由**一条** `DELETE` 语句整体删除（同一语句内的行级外键在语句结束时检查，同属该用户的版本链一起删掉不违反），夹具包含多条互相链接的版本。(2) 拓扑排序忽略 `DEFERRABLE INITIALLY DEFERRED` 的外键边——当前唯一的环是 `content_item.current_revision_id → knowledge_content_revision`（延迟约束）与 `knowledge_content_revision.item_id → content_item`；同一事务内先删 revision 再删 item，延迟约束在提交时检查，两者都已删除，不违反。迁移把被忽略的延迟边逐条写在注释里，CI 断言拓扑序在忽略同表自引用边与这些延迟边后无环，且新增的跨表非延迟环会失败。清单包含 106 张归属表中除下列外的全部：`user_deletion` 本身、`feature_grant/user_spend_limit/api_tokens/service_principal/channel_binding/channel_link_nonce`（围栏已处理或保留吊销记录——`api_tokens` 行在 `pa_erased` 一并删除）、`llm_private.config_version`（不属于用户）、`owner_default_audit`/`principal_observation`（无用户字段）。归属谓词对经父行归属的表写成 `job_id IN (SELECT id FROM brain_machine_private.job WHERE user_id=$1)` 形式。删除顺序满足设计要求：`feedback_receipt` → `feedback` → `result/execution/claim` → `job`。

**审计记录里的主体数据（脱敏）**：`audit_log` 中**归属于该用户**的行随清单删除；**归属于其他用户（admin）但内容指向该用户**的行不删除（审计属于操作者），而在 `pa_erased` 同一事务里脱敏：`payload->>'user_id' = p_user` 的行把 `user_id`、`external_id` 等标识字段替换为 `"erased"`（保留 `feature`、`channel`、`event` 等不识别个人的字段）；`payload->'tenant_scope'->'users'` 含该用户的行从数组中移除该用户。涉及事件：`access.feature_granted/revoked`、`access.spend_limit_set`、`access.principal_registered`、`channel.admin_bound` 等（实现时以 `grep "INSERT INTO public.audit_log"` 逐个核对 payload 结构并列入迁移注释）。唯一保留该用户 UUID 的是删除记录本身：`user_deletion` 行与 begin 写入的 `account.erase_begun` 审计（payload 只有 `user_id`），二者明确排除在脱敏之外。CI 断言：脱敏后 `audit_log` 中除 `account.erase_begun` 外没有任何行的 payload 文本包含该用户 UUID 或其曾绑定的 external_id。

**清单完整性 CI 测试**：枚举"归属表"的**传递闭包**——有归属列或指向 `auth.users` 的表，加上（递归地）有外键指向任何归属表的表（这样 `result/execution/feedback_receipt/jev_revocation` 这类只经父行归属的表也会被发现）。每张必须在 `plan` 或迁移里的显式排除表 `account_erase_private.exclusion(relation, reason)` 中；否则失败（新表必须被归类）。

## 5. 编排脚本

`apps/web/scripts/account-erase.mjs --user <uuid> [--resume]`：读 `user_deletion.step`，依次调用 `account_erase_step` 直到 `completed` 或遇到需要人工处理的代码（`BRAIN_ERASE_REQUIRED`、`DRAIN_WAIT` 超时、账本不可用）。只打印步骤名、表名与行数，不打印内容。`account_erase_begin` 由 admin 在 PA 里发起（本包提供 RPC 与脚本参数 `--begin --actor <admin uuid>`；UI 入口留给 P1 邀请管理页）。Mac 侧 IMA 暂存与连接器状态的清理写入运维文档，由 A 手工执行。

## 6. 测试与验收

- `scripts/test-account-erase-db.mjs`（加入 `knowledge-reader.yml`，紧接 "Principal observation PostgreSQL gates"）。三个用户、三组测试，互不混用：
  - **C（只用过 PA，完整删除）**：没有任何 Brain grant/作业/bridge 行，审计里也从未被授予 `brain_*`。夹具包含填好 `current_revision_id` 的 `content_item`（覆盖延迟外键环），以及 A 作为 admin 对 C 执行过的授予、限额设置、多租户主体登记、渠道绑定（产生指向 C 的审计行，验证脱敏）。为 C 在清单里**每一张**非 Brain 关系写入合成行（信任边界 `seedUsers` 的通用夹具 + 本测试补充的显式夹具；夹具跳过任何一张清单表即测试失败，除非该表在测试里的"允许为空"名单并写明原因），另加受写策略保护的 `saved_urls`、持租约的 grain/抽取/评分作业。完整执行 begin → completed：断言 C 在清单每张表计数为 0、`auth.users` 无 C、A 与 B 的每张表行数与执行前完全相同、`user_deletion` 行保留且 `detail` 只有计数。
  - **E（授予后又撤销，拒绝）**：经 `admin_grant_feature` 授予 `brain_machine` 再经 `admin_revoke_feature` 撤销，没有任何 Brain 行 → 仍停在 `BRAIN_ERASE_REQUIRED`。
  - **B（进入过 Brain，拒绝）**：`seedUsers` 的 B（有 Brain grant 与作业）。执行到 `drained` 后停在 `BRAIN_ERASE_REQUIRED`；断言围栏已生效（grant、限额、绑定、token 已撤）而 B 的**内容数据**（知识、阅读、Brain、bridge 行）一行未删。
  - **删除通道机制（特权构造）**：为 D 构造完整的 Brain 链（job → claim/result/execution → 已回执的 feedback → feedback_receipt；jev_grant → jev_revocation；pa_source_link → pa_source_version/pa_bridge_outbox/pa_bridge_rejection），测试以超级用户把 D 的 `user_deletion` 构造成 `step='brain_cleared'`、`brain_state='never_enrolled'`（模拟 P6-b 完成后的状态；正常转换会因 D 的 Brain 作业而拒绝），再请求 `pa_erased`：断言这些不可变行全部删除、顺序正确；同一事务把 GUC 设为 D 时删不掉 A 的同类行。
  - 通道负面测试（第 2 节四条）。
  - 围栏：begin 后以该用户的 JWT 直连写任意 authenticated 可写表被 RESTRICTIVE 策略拒绝；真实 PostgREST（`PGRST_DB_PRE_REQUEST`）对该用户的 RPC 返回 HTTP 410、对 A、anon、service_role 照常；该用户的 api_token 与单租户服务主体失效（`resolve_*` 返回空）；多租户主体只移除该用户。
  - auth：本地 harness 的 `auth.users` 补 `banned_until timestamptz` 列，补与 Supabase 真实定义**同列类型**的桩表 `auth.sessions(id uuid, user_id uuid)` 与 `auth.refresh_tokens(id bigserial, token varchar, user_id varchar, revoked boolean, session_id uuid)`，begin 测试必须在这两张表都有该用户行的情况下执行（类型不匹配会使整个 begin 回滚，测试即失败）；本地 `/auth/v1/user` 桩按 `banned_until` 拒绝；断言 begin 后该用户会话行被删、`banned_until` 为**有限的未来时间**（不是 infinity）、`getUser` 失败。生产上的真实 Auth 行为在第 1 阶段对 B 的删除演练里验证（§4.3）。
  - worker 并发：该用户的 grain/抽取/评分/覆盖作业在 begin 前被 claim，begin 后 worker 的 complete 得到租约丢失、无写回；各 claim 不再返回该用户的作业；`spend_reserve` 拒绝。
  - 晚到写入：begin 之前接纳的 LLM 调用在 completed 之后才回写 `llm_usage_record` → 行被丢弃；排空下限未到时 `drained` 返回 `DRAIN_WAIT`；两个独立的晚到写入夹具：(1) 在 `pa_erased` 与 `auth_erased` 之间以超级用户插入一条 NO ACTION 子行（`pa_bridge_outbox`），`auth_erased` 的预扫删掉它、`auth.users` 删除不被卡住；(2) 在 `auth_erased` 之后插入一条真正无外键的行（`strategic_radar_signals`），`completed` 前的复查删掉它。
  - 账本：用一个按 `LEDGER-CONTRACT.md` 校验请求（operation_id 必须是 UUID、同一 operation 不同 epoch 拒绝、同一 operation 同一 epoch 幂等）的本地账本桩，模拟"账本已持久、回执丢失"与"回执已到、PA 记录前崩溃"两种中断，重跑后以同一 epoch 与同一 UUID 重放并完成，不请求 N+2。
  - 恢复：编排脚本 `--resume` 以 **service_role** 身份（不是超级用户）在 `auth_erased` 之后中断再续跑，只经 `account_erase_status`/`account_erase_step` 等 RPC 完成。
  - 中断恢复：在 `pa_erased` 事务中途注入失败（回滚），重跑从 `brain_cleared` 继续并成功；每步重复调用幂等。
  - 凭据竞争：两事务交错执行 `issue_api_token` 与 `account_erase_begin`（两种先后），结束后该用户没有有效 token；`channel_link_complete` 同理。
  - Owner 保护：对 A 调用 begin → `ACCOUNT_ERASE_OWNER_FORBIDDEN`；非 admin 调用 → `ACCESS_ADMIN_REQUIRED`。
  - 清单完整性与围栏覆盖两条 CI 断言。
- 信任边界门禁：新 RPC 登记 `rpc-registry.json`（`account_erase_begin`: authenticated/ownerAdmin；`account_erase_step`、`account_erase_status`、`account_erase_ledger_intent`、`account_erase_record_ledger`: service；`account_erase_inner.hold(p_user uuid)`: authenticated + `anon_allowed`，reviewed 注明"不暴露 schema，只由包装调用；对无权知道目标状态的调用者只加锁不检查"；`account_erase_inner.*`（被移动的 inner，按签名逐个登记）：DEFINER 的 inner 为 internal（无任何 API 角色 EXECUTE），INVOKER 的 inner（`search_grains*`）为 authenticated，reviewed 注明"INVOKER inner，schema 不经 PostgREST 暴露，只由同名外层以调用者身份调用"；`account_deletion_self_pending`、`account_deletion_request_guard`: authenticated + `anon_allowed`；`account_erasure_permits`、`brain_machine_private.row_owner`: internal，EXECUTE 不授予任何 API 角色——只在 SECURITY DEFINER 触发器函数内部调用），刷新 baseline。
- 全量 vitest、`next build`。
- 应用迁移前（生产，只读）：查询 `information_schema.columns` 确认 `auth.users.banned_until` 为 `timestamptz`、`auth.sessions.user_id` 为 `uuid`、`auth.refresh_tokens.user_id` 为 `character varying`，与迁移中的比较一致；不一致则停止应用。
- 部署后（生产）：只读确认策略与 pre-request 已生效、`user_deletion` 为空、A 的功能不变；**不对生产用户执行删除**。删除演练按 §4.3 在第 1 阶段对 B 做。

## 7. 不在本包

- Brain `hold`/`erase`、tombstone 日志、恢复新鲜度（P6-b + P3-c/P3-d）。本包对曾进入 Brain 的用户停在 `BRAIN_ERASE_REQUIRED`。
- `policy_operation.user_id` 目标租户列（第 7 节，第 4 阶段）。在那之前该表按 `actor` 删除 B 自己发出的回执，并在清单 note 里标明。
- 管理 UI（P1）。

## 实现说明（与上文的差异，均在实现与测试中发现）

- 排除表名为 `account_erase_private.exclusion`（`excluded` 与 `ON CONFLICT` 的伪表名冲突）。
- 包装函数**复制 inner 的 search_path 设置**，inner 没有设置时外层也不设置：部分函数（如 `search_grains`）依赖调用者的 search_path，外层的函数级 `SET` 会被 inner 继承而导致找不到表。
- 包装函数创建后先 `REVOKE ALL … FROM PUBLIC, anon, authenticated, service_role` 再按原授权逐个授予：Supabase 的默认权限会把每个新建函数直接授予三个 API 角色（不经 PUBLIC），只撤销 PUBLIC 会让 service 专用函数暴露给匿名与登录用户（信任边界门禁发现）。`account_erase_private.wrapped.grants` 记录原授权，配对校验同时核对授权。
- 信任边界夹具（`fixtures.mjs`）不再为 `public.user_deletion` 生成通用行：一行就意味着"该账号正在删除"，会把 A、B 整体围栏。
- 本地 harness：`bridge/local-schema.mjs` 补 `auth.users.banned_until`、`auth.sessions`、`auth.refresh_tokens`（与 Supabase 同列类型）；`supabase-local.mjs` 的 PostgREST 配置 `db-pre-request`，`/auth/v1/user` 对已封禁或不存在的账号返回 403。
- 删除 `brain_machine_private.job` 本身不经过不可变触发器（只有其子表有），通道的负面测试因此针对 `authorization_request` 等不可变子表。

## 修订记录

- r15（无 P1；1 P2 / 1 P3）：begin 前置拒绝任何工作区关系（`ACCOUNT_ERASE_WORKSPACE_UNSUPPORTED`），防止级联改动 A 的成员关系与内容；审计事件名改正为 `access.principal_registered`。
- r14（无 P1；2 P2，核对后修订）：合并为唯一的 `account_erase_inner.hold`，对无权知道目标状态的普通调用者只加锁不检查（由 inner 的授权或 RLS 给出与任意无权 uuid 相同的结果），补"删除前/中/后响应相同"的测试；包装识别改用元数据表 `account_erase_private.wrapped`，迁移重复执行与 CI 都按记录校验配对与安全模式。
- r13（1 P1 / 1 P2，核对后修订）：INVOKER 外层改为调用不暴露 schema 中的 `account_erase_inner.hold_for_invoker`（授予 API 角色但 API 不可达），并要求 authenticated 与 service_role 的本人搜索都返回预期行；三个按作业 id 的完成函数显式包装（无锁解析归属用户→hold→inner），worker CI 断言与之对齐。
- r12（无 P1；2 P2 / 1 P3，核对后修订）：worker 完成函数改为按通用规则包装（先取共享删除锁再取行锁），`knowledge_coverage_enqueue` 改为只检查不加锁，并规定豁免函数不得在行锁之后调用被包装函数，补完成在持锁时暂停的交错测试；包装迁移识别已包装配对、可重复执行并测试两次应用；registry 登记 `account_erase_inner.hold` 与 `account_erase_inner.*`。
- r10/r11（无 P1；2 P2，同一问题在 r11 复现因上一版修订未写入，核对后修订）：`admin_register_service_principal` 显式解析并 hold `tenant_scope.users` 中的每个目标用户；INVOKER 函数也包装但保持 INVOKER（应用以 service_role 调用搜索），inner 移入不经 PostgREST 暴露的 `account_erase_inner` schema，防止绕过外层直接调用。
- r9（1 P1 / 3 P2，核对后修订）：只包装 SECURITY DEFINER 函数，INVOKER 函数（`search_grains*`）豁免并测试 RLS 仍生效；删除锁改为"begin 排他、其余一律共享"，begin 第一件事取锁且不再取其他锁，写入方在任何行锁之前取共享锁；`knowledge_materialization_device_access` 先无锁解析用户再 hold 再锁行；用户参数名与信任边界一致（含 `p_actor`），多参数逐一 hold，补 `llm_test_reserve` 删除后负面测试与写入方对写入方的并发测试。
- r8（无 P1；2 P2——`brain_jev_access` 可在 begin 后重新授权、`brain_reading_access`/`brain_daily_access` 未被 hold）：服务路径围栏从"按函数族列举"改为**通用规则**（所有 service 可执行、带用户参数的函数都包装，只有登记理由的豁免），包装内取删除锁的共享模式再检查、begin 取排他模式，从而与在途授权串行；CI 从目录枚举断言。
- r7（无 P1；1 P2，核对后修订并主动排查同类）：begin 撤销 materializer 设备凭据与未过期的 JEV 授权，凭据清单 + 名称规则 CI 断言；materializer/bridge/reader/Brain 机器的 service RPC 改为同签名外层包装（改名 inner、外层先断言再调用），作为 PA 侧的 hold，并以 CI 断言新增同族函数必须包装。
- r6（无 P1；1 P2 / 1 P3，核对后修订）：晚到写入夹具拆成两段——NO ACTION 子行插在 `pa_erased` 与 `auth_erased` 之间、真正无外键的 `strategic_radar_signals` 行插在 `auth_erased` 之后，分别验证两次扫描；D 的特权夹具直接构造 `step='brain_cleared'`。
- r5（无 P1；2 P2，核对后修订）：同表自引用边（`pa_source_version` 版本链）不参与拓扑排序、由单条 DELETE 删除并补多版本夹具；auth 桩表采用 Supabase 真实列类型（`refresh_tokens.user_id` 为 varchar，比较用 `p_user::text`），应用迁移前在生产只读核对列类型。
- r4（新发现 1 P1 / 2 P2 / 1 P3，逐条核对后修订）：Brain 判定改为依据持久证据（作业/账户/bridge 行 + begin 快照 + 审计中从未授予 `brain_*`），证据不明即停，补"授予后又撤销"夹具；admin 名下指向该用户的审计行在 `pa_erased` 脱敏（标识字段替换、主体范围移除），只保留删除记录本身；拓扑排序明确忽略延迟外键边并以 CI 断言；auth 测试改断言有限的未来时间。
- r3（新发现 2 P1 / 2 P2，逐条核对后修订）：统一加锁顺序（所有参与者先取删除锁再取各自的锁），竞争测试改为取锁后暂停的交错事务；账本 operation_id 改为与目标 epoch 一起持久化的 UUID，并用按合同校验的账本桩测试；`banned_until` 改为有限时间戳（Auth 的 Go 模型无法读取 infinity）；新增 service 专用的 `account_erase_status`，`--resume` 以 service_role 测试。
- r2（4 项 r1 修订已确认生效；新发现 2 P1 / 4 P2，逐条核对后修订）：两张策略表的 `guard_policy` 纳入删除通道；`knowledge_job` 的租约作废改为 `cancelled`（逐表按 CHECK 选择状态）；`auth_erased` 事务内先按清单预扫再删 `auth.users`，删除通道放行到 `ledger_tombstoned`；`admin_grant_feature`/`admin_set_spend_limit`/`admin_register_service_principal` 与按用户删除锁串行并拒绝删除中的用户，`feature_grant_users`/`has_feature` 排除删除中的用户；所有服务主体（含单租户）的 `tenant_scope` 移除该用户；凭据路径明确为 401 并写入偏离说明。
- r1（Codex gpt-6-astra medium 计划审计，4 P1 / 4 P2，逐条核对后修订）：判定函数改为零参数并授予 anon/authenticated（策略与 pre-request 以调用者身份执行）；排空改为独立的 15 分钟下限 + 晚到的计费回写丢弃 + completed 前复查；begin 与 token/绑定签发共用锁，签发在锁后检查删除状态，`resolve_*` 感知删除；账本先持久化目标 epoch 再以同一 operation 重放；抽取/评分/覆盖 worker 纳入围栏并加 CI 断言；本地 harness 补 auth 列/桩表与真实 PostgREST pre-request 配置；测试拆成 C 完整删除 / B Brain 拒绝 / D 特权通道机制三组；完整性检查改为归属表的传递闭包，夹具跳过即失败。
