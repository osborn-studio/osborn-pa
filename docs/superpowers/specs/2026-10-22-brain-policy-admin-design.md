# Brain 策略包激活 / 回滚的管理员会话路由（`brain-policy-admin`）—— 实施规格

2026-10-22。上位设计：`docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md` §6（P3-e 授权矩阵："策略包激活 / 回滚：自助拒绝；admin 允许，写 `audit_log`；`scheduler` 主体拒绝"；"策略包部署级共享；激活/回滚是运营者操作（`p_actor` admin）"）。前置已合并：#151 P3-e（迁移 `20261022140000`，SQL 侧矩阵与审计）。#151 的交接注明："Admin-session routes for activate/rollback are not built yet (only `brain-policy-pause` exists)"。

审计：Codex gpt-6-astra medium（规格 + 实现 + 测试同审）。r1 → NO_P1_P2，1 P3（单测只用伪造的门与服务，换掉 `p_actor` 接线也能过）→ 已加 `brain-policy-admin-route.test.js`：真实 `inviteAdminGate` + 真实 `createPolicyControl`，只 mock 会话解析、数据库客户端与账本，断言 `p_actor` = 会话 admin、`p_user` = 请求体租户、所有拒绝都发生在账本与任何策略 RPC 之前。Codex review（gpt-6.1-sol low）：见 PR。

## 0. 现状（2026-10-22 代码地图，`origin/main` b6fcffb1）

- **SQL 已完备**：`public.brain_policy_access(p_actor, p_user, p_action, p_input)`（`20261022140000:595-680`）实现 `status | pause | activate | rollback | shadow_*`；`brain_reading_private.authorize` 按 §6 矩阵判定（admin = `profiles.role='admin'`；`activate`/`rollback` 只允许 admin 用户，`audit_policy` 写 `audit_log`，`scheduler` 主体拒绝）；回执幂等（`policy_operation(user_id, runtime_generation, id)`，同 actor 同请求重放返回原回执，否则 `EVENT_CONFLICT`）；`manifest_hash`/`generation`/`runtime_generation` 不符 → `DEPLOYMENT_MISMATCH`/`REVISION_CONFLICT`/`RUNTIME_STALE`；目标不在捆绑集合 → `POLICY_NOT_BUNDLED`。`test-brain-reading-tenancy-db.mjs` 已断言 A 为 B 激活/回滚并写审计、B 自助被拒、scheduler 被拒。**本包不改数据库。**
- **服务层已完备**：`lib/brain-reading/control.js` 的 `createPolicyControl({reading, control, learning, ledger, policy})` 返回 `async (user, v, actor_kind, actor)`：对 `activate`/`rollback` 做捆绑检查（`REGISTRY`）、`preflight`（基线/候选清单兼容）、账本同步（`ledger.latest` → `reading_access('restore')`）、`runtime_generation` 校验，再以 `p_actor = actor` 调 `brain_policy_access`；`status` 附带捆绑清单、部署 manifest 与学习建议。`validateControlInput(v)` 校验字段集合（`activate`: `request_id, reason='owner_reviewed', generation, runtime_generation, target(64 hex)`；`rollback`: `request_id, reason='baseline_recovery', generation, runtime_generation`；`status`: 无）并要求 `user_id`。
- **已有两个入口**：`brain-policy-control`（`scheduler` 主体 bearer，`createControlHandler`，目标 ∈ `tenant_scope`，SQL 拒绝其 activate/rollback）与 `brain-policy-pause`（浏览器会话，**只能暂停自己**，请求体不得含 `user_id`）。
- **缺口**：没有一个入口让 admin 的浏览器会话对**任意目标租户**执行 `status` / `activate` / `rollback`。运营者（A）目前只能走数据库。
- 管理员门：`lib/invite/admin-invite.js` 的 `inviteAdminGate(request)` = `ownerAdmin`（`profiles.role='admin'`，fail closed）收窄到**浏览器会话**（拒绝 `INTEGRATION_TOKEN` 与 `service_principal`）：无主体 401 `SESSION_REQUIRED`，非 admin / 非会话 403 `ADMIN_REQUIRED`。邀请路由已用它。

## 1. 不变量

- **I1 actor 由服务端解析**：`p_actor` = 会话用户 id（`inviteAdminGate` 解析），请求体不能命名 actor；请求体的 `user_id` 只是**目标租户**。
- **I2 SQL 是权威**：路由的 admin 预检只是快速拒绝（非 admin 不触发账本同步与任何 RPC）；最终允许与否由 `brain_reading_private.authorize` 决定，`FORBIDDEN` 原样映射 403。
- **I3 审计来自 SQL**：路由不写 `audit_log`；`audit_policy` 在 admin 操作时写 `brain.policy.<action>`，`user_id` = 操作的 admin，`payload.user_id` = 目标。
- **I4 只接受三种动作**：`status` / `activate` / `rollback`；`pause`、`shadow`、`learning_*` 在本路由 422（各有自己的入口或不在范围）。
- **I5 目标的功能开关**：`featureEnabled('BRAIN_POLICY_CONTROL_ENABLED', 目标)` 为假 → 503 `CONTROL_DISABLED`（与 `createControlHandler` 一致：开关按目标租户生效）。
- **I6 同源**：`origin` 头必须等于请求源且 `sec-fetch-site ≠ cross-site`，否则 403 `ORIGIN_REJECTED`（与 pause 路由一致）。
- **I7 不泄露**：任何异常 → 稳定错误码（`/^[A-Z_]+$/`）或 `CONTROL_UNAVAILABLE`，状态 `e.status || 503`；不回显异常消息。
- **I8 幂等**：同一 `request_id` 重放由 SQL 回执保证；路由无状态。
- **I9 `actor_kind`**：会话用户 = `OWNER_USER_ID` → `owner_session`，否则 `user_session`（SQL 只接受这三个值之一；审计以 `authorize` 的 `kind` 为准，此字段只进请求记录）。

## 2. 变更

### 2.1 `lib/brain-reading/control.js`：新增 `createAdminControlHandler({env, adminGate, service})`

```
POST handler(request):
  同源检查（I6）→ 403 ORIGIN_REJECTED
  gate = await adminGate(request)        → !ok: gate.status===401 ? 401 SESSION_REQUIRED : 403 ADMIN_REQUIRED
  actor = gate.userId (小写)
  body = await readInput(request); validateControlInput(body)     （415/413/408/422 由现有 helper 决定）
  body.action ∉ {status, activate, rollback} → 422 INVALID_INPUT
  {user_id, ...v} = body; user = user_id 小写
  featureEnabled('BRAIN_POLICY_CONTROL_ENABLED', user, env()) 为假 → 503 CONTROL_DISABLED
  actor_kind = actor === OWNER_USER_ID 小写 ? 'owner_session' : 'user_session'
  result = await service()(user, v, actor_kind, actor)
  !result.ok → fail(result.code || CONTROL_UNAVAILABLE)   （createPolicyControl 已把 FORBIDDEN 抛成 403，其余 409）
  200 result
catch e → { ok:false, code: 稳定码 | CONTROL_UNAVAILABLE }, e.status || 503
```

与 `createControlHandler` 的差别只有身份来源（会话 + admin 门，而非 bearer + `tenant_scope`）与动作白名单；服务层、校验、SQL 完全复用。

### 2.2 路由 `apps/web/app/api/brain-policy-admin/route.js`

与 `brain-policy-control/route.js` 同样的接线：`rpc` helper、`control`/`learning` 闭包以 `ctx.actor` 为 `p_actor`、`reading` 以目标为 `p_user`、`deletionLedger(process.env)`；`adminGate: inviteAdminGate`；`export const runtime='nodejs'; maxDuration=30`。

### 2.3 信任边界

- 路由由 `enumerateRoutes` 自动纳入：`:anon` / `:inbox` → 401（无会话主体），`:B` / `:B+inbox` → 403（B 不是 admin，在任何 RPC 之前）。基线用 `--update-baseline` 生成，逐条检查为 `pass`。
- `http-cases.mjs` `NOTES` 加一行说明：admin 会话路由，目标来自请求体，SQL 矩阵判定。

## 3. 测试（TDD 顺序）

### 3.1 `apps/web/__tests__/brain-policy-admin.test.js`（模板：`brain-policy-control.test.js` 的 handler 工厂测试 + `brain-policy-pause.test.js` 的会话用例）

1. 跨源 / `sec-fetch-site: cross-site` → 403 `ORIGIN_REJECTED`，门与服务都未被调用。
2. 门返回 401 → 401 `SESSION_REQUIRED`；门返回 403（非 admin 会话、集成令牌、服务主体）→ 403 `ADMIN_REQUIRED`；服务未被调用。
3. admin 会话：缺 `user_id` / 非 uuid / 多余键 → 422；`action` 为 `pause` / `shadow` / `learning_configure` / `learning_evaluate` / 未知 → 422；`activate` 缺 `target` 或 `reason` 不是 `owner_reviewed` → 422；`rollback` `reason` 不是 `baseline_recovery` → 422；服务未被调用。
4. 目标的 `BRAIN_POLICY_CONTROL_ENABLED` 对其为假（allowlist 不含目标）→ 503 `CONTROL_DISABLED`，服务未被调用；开关对目标为真而 actor 不在 allowlist 也放行（开关按目标）。
5. 转发：`status` / `activate` / `rollback` 以 `(目标小写, v 不含 user_id, actor_kind, 会话用户)` 调服务；owner 会话 → `owner_session`，其他 admin → `user_session`；大小写不同的 `user_id` 被小写化。
6. 服务抛 `FORBIDDEN`（403）→ 403 `FORBIDDEN`；服务返回 `{ok:false, code:'RUNTIME_STALE'}` → 409；服务抛任意 Error（含敏感消息）→ 503 `CONTROL_UNAVAILABLE`，响应不含消息；服务抛带非法 `code` 的错误 → `CONTROL_UNAVAILABLE`。
7. 路由模块：导出 `POST`；对跨源请求直接 403（不需要任何后端）。

### 3.2 信任边界
`node apps/web/scripts/test-trust-boundary.mjs --update-baseline`：新增 4 条 `http:/api/brain-policy-admin:POST:*` 全为 `pass`，差异只含新增。

### 3.3 数据库
不新增 harness：`test-brain-reading-tenancy-db.mjs` 已覆盖 admin 激活/回滚 + 审计 + 幂等 + 矩阵四组合。

## 4. 不做

- 不做 admin 对他人的 `pause`（矩阵允许，但 `brain-policy-pause` 的自助语义与紧急用途不变；需要时另加动作）。
- 不做 `shadow` / `learning_*` 的管理员入口（`brain-policy-control` 的 scheduler 主体与 `brain-policy-learning` cron 已覆盖评估路径）。
- 不做 UI（运营者视图另包）。
- 不改 SQL、不改 `createPolicyControl`、不改 `validateControlInput`。

## 5. 文件所有权

`apps/web/app/api/lib/brain-reading/control.js`（仅追加 `createAdminControlHandler`）、`apps/web/app/api/brain-policy-admin/route.js`、`apps/web/__tests__/brain-policy-admin.test.js`、`apps/web/scripts/trust-boundary/{http-cases.mjs,baseline.json}`、本文件。
