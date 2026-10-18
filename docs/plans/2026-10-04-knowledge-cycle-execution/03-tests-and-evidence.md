# 03 测试、故障注入和证据

## 1. 分层矩阵

| 层 | 环境 | 输入 | 必须证明 | 不能据此宣称 |
|---|---|---|---|---|
| T0 静态/契约 | 无网络 | 固定schema/golden/code | 版本/hash、类型、无意外依赖 | 线上已生效 |
| T1 单元/属性 | fake clock/provider | 合成 | 幂等/CAS、边界、确定性 | 实际存储耐久 |
| T2 真库 | disposable PG（匹配生产大版本） | 合成 | RLS、事务、并发、恢复 | 生产TLS/平台可用 |
| T3 服务+浏览器 | 本机/隔离staging | 合成、实际组件 | UI与真实HTTP/SQL、鉴权负例 | 真人阅读/投资效用 |
| T4 候选部署 | 未绑定正式域名 | 已授权测试owner | bundle、环境、平台鉴权/连接限制 | 正式owner操作完成 |
| T5 owner canary | 生产受限范围 | 有授权真实样例 | 真实运行回执与恢复 | 长期收益显著 |
| T6 观察与效果 | 生产只读聚合/真实标签 | 固定窗口 | 日运行、成熟收益、标签对照 | 未成熟窗口结果 |

测试只指向明示localhost隔离库，不加载生产.env。过期grant测试使用fake clock而非延长真实grant。测试账号、合成文章、费用fixture不得混入真人效果分母。

## 2. 必须执行的故障用例

| ID | 注入点 | 预期 | 对应包 |
|---|---|---|---|
| V01 | 同owner同request 20并发 | 一份业务结果；同hash重放一致，异hash冲突 | F1/I1 |
| V02 | owner A的连接归还池后owner B复用 | B看不到A，rollback后claim不残留 | I1/D2 |
| V03 | 写已commit但HTTP响应丢失 | 同ID重放/读回，禁止新ID自动创建 | F1/I1/D5 |
| V04 | COMMIT连接断开 | 返回unknown；销毁问题连接，不假装rollback成功 | I1 |
| V05 | 来源撤权与任务领取/展示并发 | 锁内二次授权，旧结果不再展示受限原文 | F1/I1/I3 |
| V06 | 清除期间迟到plan/loop_state跨标签页 | 旧epoch数据不复活；刷新后空态正确 | F1 |
| V07 | 旧PA备份恢复，独立ledger较新 | 恢复前对齐清除和generation；未完成不可开放 | F1/D4 |
| V08 | ledger比PA旧或身份不符/不可达 | fail-closed，保留恢复入口，不重建空ledger | F1/D4 |
| V09 | append后ACK前崩溃、fsync卡死、代际切换并发、历史扫描超时 | 重读核验后ACK一次；超时暂停无活锁、旧writer拒绝；锁时长有界 | I1 |
| V10 | 部分回执行、hash破坏、两writer | 拒绝、隔离、代际围栏；不修剪来通过 | I1 |
| V11 | DB与回执分别回退、共同回退 | 最新独立检查点发现差异，评价停止 | I1/D4 |
| V12 | wrong Origin/Host、伪X-Forwarded、CSRF、local cookie | production拒绝，合法session仍可操作 | I1 |
| V13 | runtime role为superuser/owner/bypass、可SET ROLE特权、FORCE RLS/函数角色误配 | 预检拒绝；runner直查表/写Decision失败，合法函数在RLS下成功 | I1 |
| V14 | 不可信CA/错hostname/错DB白名单 | 连接前或TLS层拒绝，不回退明文 | I1 |
| V15 | 移除迁移文件/重复版本/中途失败 | 校验失败，schema版本不虚报完成 | D1 |
| V16 | 真库环境未建立/suite缺失 | CI失败而非64项静默skip | D2 |
| V17 | cron+用户重试跨UTC午夜 | 两天各一个逻辑run，不重复同日计划 | F1 |
| V18 | 假来源/拆股冲突/未来价格/跨证券/SPY身份错误 | 拒绝或data_insufficient，结果无虚假零 | I2 |
| V19 | 旧引擎1.0和新2.0相同冻结输入 | 各自golden及Replay字节/规范hash一致 | I2 |
| V20 | 改thesis后复用triage答案/未知授权 | 拒绝复用/禁止外发，未发起模型调用 | I3 |
| V21 | 模型429/timeout/截断usage/未知费用 | 有界重试、unknown占预留、模型身份不漂移 | D5/I3 |
| V22 | 模拟行情慢源+stale+partial | 可用性与指定源降级分开，无重试乘法爆炸 | D3 |
| V23 | 校准样本少/近重复/曝光污染 | insufficient_labels或分组隔离，报告真实分母 | F2 |
| V25 | PA撤权到Alpha接收、期间产生结果 | 上限内拒绝新操作；受影响旧结果标revoked、不计有效分母 | I1.9/I1.10 |
| V26 | feed分区/漏序列/重放/水位时钟偏差 | 拒绝相关新写入及受限原文；连续cursor不跳页 | I1.9/I1.10 |
| V24 | 取消订阅/重启cursor/任务只收到未完成 | 停止新领取、幂等补传、delivery不当completion | F3 |

关键用例有至少一个反例证明测试会红；不为所有文案变化新增镜像实现测试。通过后不无理由重跑全套；代码/环境变更或新风险才重测相关集及发布必需门。

## 3. 本地命令（现有）

所有命令从对应仓库的干净工作树根执行。Node版本取package engines，PA建议22，Alpha为22.19–22.x，Brain取锁定Bun1.3.13。下列不包含生产连接命令。

### PA

```sh
npm ci --ignore-scripts
npm test --workspace human-calendar
npm run build --workspace human-calendar
node apps/web/scripts/verify-brain-reading-artifact.mjs
node apps/web/scripts/test-knowledge-coverage-db.mjs
BRAIN_READING_BROWSER=on node apps/web/scripts/test-brain-reading-db.mjs
python3 scripts/test-pa-production-guard.py
python3 scripts/test-pa-backup-tools.py
python3 scripts/test-pa-release-evidence.py
python3 scripts/test-pa-release-reconcile.py
```

数据库harness只允许127.0.0.1:55439，操作自己随机创建的库。不要停现用55439服务，不设置他人容器为`PA_READING_TEST_CONTAINER`。测试前检查远程PG*/DATABASE_URL/SUPABASE环境并拒绝，不能靠“应该没连接”保证。

### Alpha

```sh
npm ci
npm run lint
npm run typecheck
# Linux先设置S4_POSTGRES_BIN为已核生产同大版本的bin（当前候选17）；新增runner将在D2替代手工生命周期
npx tsx scripts/s4/local-db.ts
# 将输出stateFile路径写入本地S4_TEST_STATE，禁止打印stateFile内容
npm test -- --reporter=dot
npm run build
npx tsx scripts/s6/verify-engine.ts
npx tsx scripts/s7/verify-handoff.ts
```

没有S4_TEST_STATE时`npm test`成功不足以验收D2。D2新增CI runner需输出分层统计、关键skip数及schema digest；cleanup仅针对自己创建的directory/进程。

### Brain

```sh
bun install --frozen-lockfile
bun run bootstrap:gbrain
bun run verify
bun run scripts/verify-deletion-ledger.ts
```

后两条先核仓库AGENTS、依赖和脚本前置；managed云端HA使用对应专用隔离测试，单主测试不替代其证明。跨仓删除恢复可设置`PA_READING_TEST_WORKSPACE`指向PA测试树，绝不指向生产URL。

### trade

```sh
npm ci
npm run test:strict
npm run test:engine
npm run pack:engine
```

trade无业务变化时不必重发包；Alpha独立消费者hash/golden核验仍是发布门。禁止为了“同步版本”无意义重打包改变历史hash。

## 4. 浏览器验收脚本要求

- PA宽度320/768/1024/1440；每日空/失败/ready、兴趣/问题输入、确认行动、撤销、重启、清除；无横向溢出、键盘能触达确认按钮。
- Alpha候选→scope检查→decision→observation→anchor pending/anchored→evaluation pending/resolved→Replay；给用户区分数据不足/未配置/处理中/权限撤销。
- 错误不能被空列表掩盖；unknown不能显示成功或“未发生”。
- 捕捉pageerror和失败请求；截图只用合成数据，真实owner截图默认私有且不上传Claude。
- 真人验收由用户实际行为记actor=human；代理驱动浏览器永远不作为human_before证据。

## 5. 指标及判定（建议验收目标，不是假定现状）

| 指标 | 目标 | 测量范围 |
|---|---|---|
| 数据隔离/幂等 | 0跨owner泄漏、0重复业务创建 | 全部负例/并发测试+canary |
| DB连接等待 | 达到5s即显式失败 | staging，不要求故障时成功 |
| 反馈ACK | canary参考p95≤120s；超出须解释/可追踪 | 给n与时间窗，n<20不声称稳定SLO |
| pending anchor | 超过5min可见告警；不自动绕过 | 只从固定run持续时长统计 |
| 每日准备 | UTC日界后15min内ready/明确failed | 3个自然日，另核平台scheduler实际行为 |
| Quote | 24h所有计划运行有结论 | preferred-source与整体availability分开统计 |
| 灾备 | 建议RPO≤24h，隔离重建RTO≤2h | 实测start/end和恢复范围；未达标记录差距 |
| 标签 | B4≥20配对；C1每问题≥30有效标签 | 只是真实运行起点，不是统计显著性充分条件 |
| 投资窗口 | 5/20/60交易会话自然成熟 | prospective/retrospective分别报告 |

指标如不满足，要么修复，要么在发布范围内显式降低承诺并重新审查；不能更换分母、删除坏例或只报最佳一次。

## 6. 证据目录与收据模板（拟新增）

每包`docs/evidence/<date>/<WP-ID>/`只提交脱敏结果；私有数据写本机受限目录，Git中仅摘要/hash/存在状态。

```json
{
  "work_package": "I1", "state": "locally_verified",
  "source_sha": "exact-commit", "input_manifest_sha256": "...",
  "environment": "isolated-local", "synthetic": true,
  "started_at": "ISO8601", "finished_at": "ISO8601",
  "tests": {"passed": 0, "failed": 0, "critical_skipped": 0},
  "checks": [{"id": "V09", "status": "not_run", "evidence_ref": null}],
  "runtime_release": null, "deployment_id": null,
  "migration_versions_digest": null,
  "blockers": [], "reviewer": "actual reviewer identity"
}
```

模板中的0只是结构示例，不得原样当实测。accepted必须含实际运行回执及该范围的人验/恢复证据。审计prompt、输入hash、模型实际返回标识、原文与裁决独立保存；审计意见不冒充测试结果。
