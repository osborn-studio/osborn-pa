# 四仓知识循环方案独立审计（Opus 5.5，只审所给材料）

**说明**：本次只读了 README、01 到 05 五份文件，以及 `db.ts`、`auth.ts`、`anchor.ts`、`ci.yml`、`local-db.ts` 的源码。我没有执行任何测试，也没有访问任何仓库或生产环境。下文的“失败场景”都是根据材料推出来的，没有实际复现过。严重度说明：P0 指不改就不能接生产；P1 指会让验收失效或恢复不安全；P2 指成本或可执行性问题。

---

### 1. P0：S4 的 owner 身份完全由应用自己声明，再加上 preview 环境可能拿到生产凭据
**涉及章节**：02 §2 production；04 R2；01 I1.2 和 I1.6；`db.ts` 的 `transaction`。

**失败场景**：
- `transaction` 用 `set_config('request.jwt.claim.sub', $1, true)` 把身份交给 RLS。这个值是调用方传进来的，没有经过 JWT 验证。所以只要拿到运行账号的连接串，就能冒充任何 `profiles.role='admin'` 的 UUID。RLS 在这里不是第二道防线，它的强度只等于应用代码本身。
- Vercel 的环境变量如果配置成 All Environments 或 Preview 范围，任何分支的 preview 部署都会带上 `ALPHA_S4_DATABASE_URL`。R2 只写了“preview 不指向生产库”，没说怎么强制。
- 现有代码只检查了 `rolsuper/rolbypassrls`，没检查表的 owner。表的 owner 默认不受 RLS 约束，除非开了 `FORCE ROW LEVEL SECURITY`。

**修改**：
- I1.1 的 ADR 要写明一点：生产 DB 凭据就等于“可以冒充任何 owner”的凭据。
- 增加服务端配置 `ALPHA_S4_OWNER_ALLOWLIST`，在 `transaction` 里拿到锁之后和 `profiles` 一起校验。
- 生产 DB 变量只配在 Production 范围。preflight 要求 `VERCEL_ENV==='production'`，并且部署域名在名单里。
- V13 补两项：查 `pg_class.relowner`（当前用户不是任何 S4 表的 owner），查 `relforcerowsecurity`。
- 再加一个负例：在 preview 构建里读取 DB 变量，必须是空的。

### 2. P1：merge 后自动部署、自动迁移的风险没有盘点
**涉及章节**：04 R0 和 R2；05 §3 批次 A/C；01 D1.3。

**失败场景**：如果 Alpha 开了 Vercel 的 Git 集成，或者 Supabase 的 GitHub 集成或 branching，merge 批次 A 时 D1.3 新加的前向修复迁移会在发布窗口之外自动执行到生产库。批次 C 的代码也会立刻上生产。这样“唯一负责人串行”和“一次生产窗口”就没有意义了。

**修改**：
- S0 里加一项只读盘点：各仓 Vercel 生产分支的自动部署是否开启，Supabase 的 GitHub 集成和自动迁移是否开启，哪些环境变量在哪个范围。
- 结论写进 STATUS。如果开着自动迁移，D1 和 I1 的迁移 PR 要先关掉集成，或者改成只走受保护的发布流程。

### 3. P1：跨主机的发布排他要求无法强制执行
**涉及章节**：01 D4.1；04 R0。

**失败场景**：“过期时间 + fencing token，每个突变前拒绝”这个要求对 `supabase`、`vercel` 这类第三方 CLI 根本做不到，它们不会去检查你的 token。只要两台机器都持有生产凭据，并发发布照样会发生。

**修改**：
- 把全局串行收敛到一个强制点：生产发布只能通过 GitHub Actions 的 `environment: production` 加上 `concurrency: {group: <repo>-prod, cancel-in-progress: false}`，并要求必选审批人。生产凭据只存在这个 environment 的 secret 里，开发机上不放。
- fencing token 只保留在你自己控制的写入方，也就是 anchor runner 和 Brain worker。用 DB 里的 generation 行做 CAS。
- D4.1 的验收改成：开发机没有生产凭据；两个并发 workflow 只有一个在跑。

### 4. P1：D1 的来源追溯漏了最直接的来源，生产漂移发现得太晚
**涉及章节**：01 D1.1、D1.2 的“完成”条件；04 R2。

**失败场景**：
- “production history 只在最终发布窗口读取一次”意味着，如果生产 schema 和仓库有漂移，要到发布窗口才发现。那时临时写前向修复迁移，就违反了“执行前 plan/dry-run”的要求。
- 另外，`supabase_migrations.schema_migrations` 有 `statements` 和 `name` 列。如果当时是用 CLI 推送的，那里存的就是精确 SQL，是最强的来源证据。如果是手工 psql 加手工插行，这两列可能是空的。这一点必须核实，不能默认。

**修改**：
- D1.1 的来源优先级第一位改为“生产 history 行里的 statements”（需要一次已授权的只读查询）。
- S0 期间提前做一次已授权的 schema-only 只读导出，和候选树做 diff。发布窗口的读取降级为复核：digest 没变才继续。
- D1.4 的“未知远端版本拒绝”需要一个 history 表的 fixture 来测。现在的 harness 根本不写 history，测不出来。

### 5. P1：真库 harness 和生产权限模型不一致，CI 的绿灯不可信
**涉及章节**：01 D2.1；03 T2；`local-db.ts`；`ci.yml`。

**失败场景**：
- harness 用真 superuser `s4_admin` 执行全部迁移，`auth`、`storage` 都是桩。Supabase 上执行迁移的 `postgres` 不是 superuser。CI 全绿，到生产可能因为 grant、create role、owner 权限失败。
- 整个方案默认 PG17，但生产的大版本没有核实过。
- `timeout-minutes: 10` 装完 PG17 再跑真库测试，很可能直接超时。

**修改**：
- S0 记录生产的 `server_version`，CI 固定同一个大版本。
- harness 改为用一个非 superuser、带 CREATEROLE 的角色执行迁移，模拟 Supabase 的 `postgres`。也可以评估改用和生产同版本的 Supabase 本地镜像。
- D2.4 明确要按实测重新设定 timeout，不要沿用 10 分钟。

### 6. P1：drainOutbox 在一个长事务里做全量文件 I/O，会活锁
**涉及章节**：`anchor.ts`；02 §3 “先保持正确性，不做优化”；V09。

**失败场景**：
- 整个 drain 在一个 `transaction` 里完成。它持有 owner 的 advisory lock，而这把锁和业务写入共用。在锁内全量扫描 journal 并 fsync。
- 两次 SQL 之间的文件 I/O 都算 idle in transaction。journal 长到扫描超过 30 秒时，会话会被 `idle_in_transaction_session_timeout` 杀掉。此时追加的回执已经 fsync，ACK 却失败了。下次重试又要全量扫描，又超时，结果 anchor 永远 pending。扫描期间这个 owner 的所有写入也都被阻塞。
- transaction 模式的 pooler 同样受影响。

**修改**：这不是“优化”，而是正确性的门槛。拆成两个阶段：
- **阶段 A**：在事务外全量校验 journal，验证本身不跳过，得到尾部 sequence 和 hash。
- **阶段 B**：开短事务，拿锁，确认 DB 里已 ACK 的尾部和阶段 A 一致，然后追加、fsync、ACK。
- 单写者靠 generation 围栏保证，所以 A 和 B 之间不会被别的写者插入。
- 验收要压测到“预期一年的数据量的 10 倍”：锁持有时长低于某个上限，并且没有 idle 超时。

### 7. P1：runner 用什么身份运行没有定义，会污染出处并扩大权限
**涉及章节**：01 I1.4、I1.5；02 §3 “同一 RLS 运行账号模型”。

**失败场景**：`drainOutbox(actor, ...)` 要求 actor 是 admin 的 userId，而且 `addRecord` 会用这个 actor 写入 AnchorReceipt 和 ControlEvent。runner 只能冒充 owner。如果用 `kind:'human'`，就会把真人出处写脏。同时 runner 的凭据就等于 owner 的全部写权限。

**修改**：
- 为 runner 定义独立的 DB 登录角色。只授予一个 SECURITY DEFINER 函数，函数里限定：只能读 outbox，只能把 anchor 状态从 pending 改为 anchored 或 integrity_failed，只能写 AnchorReceipt 和 ControlEvent 两种记录。
- actor 用 agent 或新增的 system 类型（附加式迁移），owner 范围来自 manifest。
- 增加负例：用 runner 凭据写 Decision 或 Observation，必须被拒绝。

### 8. P1：恢复域、数据库身份、独立检查点都没有落到具体位置
**涉及章节**：02 §3 恢复判定；01 D4.2、D4.3；04 R1。

**失败场景**：
- 没定义 `database_identity` 是什么。Supabase 的原地 PITR 恢复后身份不变，runner 分辨不出“这是回退过的库”。
- Supabase 托管备份只能原地恢复整个项目。要在隔离新主机上演练，只能用逻辑 dump（含角色和 RLS）。
- 如果 PA 和 Alpha 共用一个 Supabase 项目，恢复其中一个就会连带回退另一个。

**修改**：
- S0 盘点各仓 Supabase 的项目拓扑、备份类型和保留天数。
- `database_identity` 改为“开通时生成的 identity 行，加上 restore_generation”。恢复 runbook 必须在开放写入前递增 generation，runner 遇到 generation 不匹配就拒绝工作。
- D4.3 明确用逻辑 dump 恢复到同大版本的一次性 PG。

### 9. P1：PA 撤权传到 Alpha 的链路缺失
**涉及章节**：02 §1 权威表；01 I1.7；03 V05。

**失败场景**：`bindingFor` 只检查 Alpha 本地的 `research_s4_bindings.revoked` 和 `valid_until`。PA 那边撤销来源授权后，没有任何契约把撤权传到 Alpha。在 `valid_until` 之前，Alpha 会继续用已撤权的来源产生 Observation 和评价。V05 只测了单库内的并发，测不出跨系统的问题。

**修改**：
- 在 02 里增加撤权契约：PA 提供带序号的撤权 feed，Alpha 拉取并记录最大滞后。超过滞后上限，Alpha 必须 fail-closed，停止新的决定和评价。
- V05 增加跨系统用例：PA 撤权后 N 分钟内，Alpha 拒绝。

### 10. P1：“真实市场验证”的验收无法证明它想证明的东西
**涉及章节**：01 I2.1、I2.2、I2.5；02 §5；05 S4。

**失败场景**：
- provider 和许可都没定，I2.2 无从开工。
- 日线 bar 一般不带 `available_at`，解析时很容易被填成收盘时间，造成前视偏差。
- 冻结回执的出处是 `local_receipt`，运维方可以改写，所以 prospective 只能算自证。
- 一个标的、一次观察，只能证明管线是通的，证明不了“验证”。

**修改**：
- I2.1 之前先在 ADR 里定死 provider、许可条款和价格口径。
- `available_at` 规则为：取抓取时间和“收盘时间 + 文档化延迟”两者中较晚的；prospective 样本不允许早于抓取时间。
- 冻结之前预先登记标的、基准、窗口和 arm。结果标注 self-attested prospective。
- S4 的出口文字改成“管线正确性验收（n=1）”，明确不代表任何效用结论。

### 11. P2：有几项验收在现实中不可执行或不可证伪
**涉及章节**：01 F1.4、D2.4；03 §5。

**失败场景**：
- F1.4 写的是“旧备份不能复活”。可是旧备份本来就含有这些数据，Supabase 的托管备份在保留期内也删不掉。
- “观察一轮”和 p95 这类指标在 n 很小的时候没有判定规则。

**修改**：
- F1.4 改成：恢复 runbook 在开放之前必须重放删除账本，用演练证明；同时写明托管备份的保留天数，作为已披露的残留边界。
- 每个观察类验收都写清楚 n 的下限，以及不满足时的结论是 observing 而不是失败。

### 12. P2：过度设计和范围膨胀
**涉及章节**：01 D6.2、D6.3、D4.1、F3、I3.3；05 §5。

**问题**：
- 一个人推进 12 个包，同时还要建 release-state schema、跨仓契约 manifest、全局 fencing 发布登记、F3 工程出口和三态收件回执，22 到 44 天的估算明显偏乐观。
- 02 §3 要求有“两侧都不会回滚的独立检查点”，否则 I1 生产无限期阻塞。对于只有 1 个 owner、出处本来就是 `local_receipt` 的 canary，这个要求偏重。

**修改**：
- D6 只保留 STATUS.md 加 D6.3 的 golden 比对，schema 化放到下一期。
- F3 移出本期。
- 独立检查点给一个降级出口：由 owner 书面接受“共同回退无法检测”，回执标注 `rollback_undetected_possible`，就允许 canary。或者直接指定一个现成的版本化、跨账号的存储位置。

---

## 计划缺陷与实施门槛的区分

| 类别 | 条目 |
|---|---|
| 必须先改文档的计划缺陷 | 1（allowlist、环境范围、owner 检查）、2、3、4（来源优先级、提前做 diff）、6（拆两阶段）、7、8（身份定义）、9、10（ADR 和预先登记） |
| 实施时必须实测的门槛 | 生产 PG 大版本；Vercel 和 Supabase 集成状态；pooler 下 SET LOCAL 和 advisory lock 的行为；drain 压测；`statements` 列是否有内容；逻辑 dump 的恢复时长（RPO/RTO）；CI 时长 |
| 可以接受或已覆盖的 | local cookie 在生产硬拒绝、COMMIT 结果未知、真库 CI 跳过即失败、不重写旧迁移、不用 service-role。这些方向正确，已实现的部分不需要重做 |

## 结论

- **能作为开发起点：可以，但有条件。** D1.1、D1.2、D2.1 到 D2.3、F1.1、D3.1、D5.1 现在就可以开工。批次 C（I1）开工前，要先把第 1、6、7、8、9 条写进 I1.1 的 ADR 和测试矩阵。第 2、4、5 条要在 S0 补完盘点。
- **能作为上线批准：不能。** 有一个 P0（第 1 条）和多个 P1 还开着。生产版本、集成状态、恢复域都还是 unknown。现有代码也仍然把 S4 硬限制在 loopback。目前任何组件都不能算获得了生产批准，F1 也必须单独走完它自己的 Go/No-Go 才能发布。