# P0-b 执行计划：身份解析重写

依据：`docs/superpowers/specs/2026-10-09-second-user-design.md` v14 §3.2（身份解析与路由分类）、§3.1（统一主体表示）、§2 I1/I3/I9、§11（P0-b）。前置：P0-a 四个包已于 2026-10-09 应用并部署（迁移 `20261010100000`–`20261010130000`）。

P0-b 触及约 53 处 owner 解析，是第 0 阶段风险最高的包。它分两步，中间隔一段生产观察期：**先把"今天谁被当成 owner"记录下来并接入新凭据表，但不改变任何解析结果；观察到零意外之后，再删除兜底并重分类路由。** 两步各自一个 PR，各自 Codex 审计到无 P1/P2。

## P0-b1 观察 + 新凭据接线（行为不变）

### 1. 统一主体表示
`apps/web/app/api/lib/auth/principal.js`（新）：
```
{ principal_type: 'session' | 'api_token' | 'service_principal' | 'legacy' | null,
  kind: string | null,          // api_token: clipper|ima_connector|bot; service_principal: owner_integration|brain_worker|materializer_device|scheduler; legacy: inbox|integration|cron|ima_connector
  user_id: string | null,
  provenance: 'native' | 'legacy_inbox' | 'legacy_integration' | 'legacy_cron' | 'legacy_ima' | 'owner_fallback' | null }
```
`resolveUserId` 的返回值保持 `{userId, source}` 不变（避免改 23 处调用点的形状），但新增 `principal` 字段并把 `source` 作为 `principal` 的派生值。现有测试 `__tests__/resolve-user.test.js` 的 18 个用例必须原样通过。

### 2. 解析链（行为不变的部分）
`resolve-user.js`：
1. 会话（仍受 `MULTI_TENANT_READS` 门控；本步不改）。
2. **新增**：bearer 命中 `resolve_api_token`（P0-a1 的 RPC）→ `{principal_type:'api_token', kind, user_id}`。因为今天还没有签发任何个人 token，这条分支在生产上不会命中，不改变行为。
3. **新增**：bearer 命中 `resolve_service_principal` → `{principal_type:'service_principal', kind, user_id: tenant_scope.users[0]}`，仅当 `tenant_scope.users` 恰好一个用户；否则不解析为用户（多租户主体属于 P3-a）。同上，今天没有登记任何主体。
4. `INTEGRATION_TOKEN` → owner（`provenance:'legacy_integration'`）。
5. `INBOX_TOKEN` → owner（`legacy_inbox`）。
6. `CRON_SECRET` → owner（`legacy_cron`）。
7. 无法解析 → `{userId:null}`；`resolveUserIdOrOwner` 仍兜底到 owner（`owner_fallback`）。

**同一请求同时带会话与 bearer 且解析到不同用户 → 409 `PRINCIPAL_CONFLICT`。** 今天所有 bearer 都解析到 owner，而唯一的会话也是 owner，所以生产上不会触发；测试覆盖冲突场景。

### 3. 观察：记录每一次 owner 兜底与 legacy 凭据命中
新表 `public.principal_observation(id bigserial, at timestamptz, route text, method text, provenance text, had_bearer boolean, had_cookie boolean)`，RLS 开、无策略、仅 service_role 写（经 RPC `principal_observe(p_route, p_method, p_provenance, p_had_bearer, p_had_cookie)`），`admin_principal_observation_summary()` 返回按 `(route, provenance)` 的计数。迁移 `20261011100000_principal_observation.sql` + 回滚。

`resolveUserIdOrOwner` 在返回 `owner_fallback` 时、`resolveUserId` 在返回任何 `legacy_*` 时，**异步、尽力**写一条观察记录（`after()` 或 fire-and-forget，失败只打一行不含内容的日志，绝不影响响应）。记录只含路由路径、方法、provenance 与两个布尔，不含用户、token、正文。每分钟同一 `(route, provenance)` 最多写一条（进程内节流），避免刷表。

观察的目的：7 天后用 `admin_principal_observation_summary()` 回答两个问题——(a) 哪些路由在生产上真的走到了 `owner_fallback`（这些是 P0-b2 删除兜底前必须先修的调用方）；(b) legacy 凭据各由哪些路由使用（P0-c 的消费者清单核对）。

### 4. 开关统一（行为不变）
`apps/web/app/api/lib/auth/feature-flag.js`（新）：`featureEnabled(flag, userId, env)`，统一实现 Reader 的 `owner | allowlist` 语义：值 `owner` → `userId === OWNER_USER_ID`；值 `allowlist` → 在 `<FLAG>_ALLOWLIST` 的 UUID 列表中 **或** `has_feature(userId, <feature>)`（P0-a1 的 `feature_grant`）；其他值 → false。8 个只有 `'owner'` 一种值的开关（`BRAIN_MACHINE_ENABLED`、`BRAIN_READING_ENABLED`、`BRAIN_DAILY_LOOP_ENABLED`、`BRAIN_DAILY_AUTOMATION`、`BRAIN_AUTO_ANALYSIS`、`BRAIN_POLICY_CONTROL_ENABLED`、`BRAIN_JEV_GRANTS_ENABLED`、`KNOWLEDGE_DIGEST_V2`）改为调用它，并各自映射到 §3.1 的 feature 名。因为生产值全是 `owner`，且 `has_feature` 只在 `allowlist` 模式下查询，**解析结果不变**；每个开关加一条"值为 owner 时只有 owner 通过、值为 allowlist 时 grant 用户通过"的测试。`knowledge-list:95`、`list-badges:6`、`knowledge-briefing:25` 里把 `BRAIN_MACHINE_ENABLED` 当全局开关的三处，改为同一函数但传入当前用户（今天只有 owner，结果不变）。

### 5. 入库入口的来源名单（行为不变）
`capture-entry.js:63` 的 `source` 名单扩展为 `session`、`integration_token`（legacy）、`api_token:{clipper,ima_connector,bot}`、`service_principal:owner_integration`。今天后两类不存在，不改变行为；测试覆盖四类。

### 6. 测试与验收
- `__tests__/resolve-user.test.js` 原 18 例不变 + 新增：api_token 分支、service_principal 单租户分支、多租户主体不解析为用户、会话/bearer 冲突 409、观察记录的字段与节流、观察写失败不影响响应。
- `scripts/test-principal-observation-db.mjs`：表/RPC 的 ACL、幂等、回滚。
- 8 个开关各一组测试；`capture-entry` 名单测试。
- 全量 vitest、`next build`、现有浏览器测试。
- 部署后：A 的所有功能不变；`admin_principal_observation_summary()` 开始累积。

### 7. CI
DB 脚本加入 `knowledge-reader.yml`，锚点：紧接 "Brain machine model report PostgreSQL gates" 之后。

## P0-b2 删除兜底 + 路由重分类（观察期后，单独 PR）
前置：`principal_observation` 连续 7 天里 `owner_fallback` 只出现在已知可修的路由上（或为零）。
1. 对观察到的每条 `owner_fallback` 路由，先修调用方（让它们拿到显式用户或正确拒绝）。
2. `resolveUserIdOrOwner` 改名 `resolveUserOrReject`，23 处调用点迁移；删除 `owner_fallback`。
3. `privilegedAuth` 26 条路由按 §3.2 分类：`ownerAdmin`（`profiles.role='admin'`）与 `authenticatedUser` + grant。
4. 6 处直接比较 owner 的用户路由改为 `featureEnabled`。
5. 会话解析不再受 `MULTI_TENANT_READS` 门控；确认该变量为 `on` 后，`buildScope.scopeReads` 恒为 true；删除变量。
6. 四层信任边界测试（P0-g）在此 PR 前就位，作为门禁。
