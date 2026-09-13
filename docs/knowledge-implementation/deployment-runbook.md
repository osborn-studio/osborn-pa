# 部署、迁移、验证与回滚实施手册

这是生产环境待执行的 runbook。通用底座已在隔离分支实现，并在本地一次性 PostgreSQL 数据库执行迁移与测试；没有修改生产环境、启用注册或部署代码。实际进度见 `IMPLEMENTATION-STATUS.md`。

## 1. 环境与发布单元

| 环境 | 资源 | 数据/访问 | 目的 |
|---|---|---|---|
| local/test | Node22、测试DB、stub源、worker | 合成fixture，禁生产服务key | 单元、事务、故障注入 |
| staging | 独立Supabase项目/branch、Vercel preview、专属worker/bucket | A/B普通测试账号；禁止指向生产bucket和队列 | 真鉴权、升级回滚、设备测试 |
| owner alpha | OSBORN PA原生产资源，owner allowlist | 仅本人，新功能逐个开启 | 真实使用与来源稳定性 |
| invite beta | 已验收租户隔离、常驻worker | 明确邀请的小范围用户，公开注册仍关闭 | 服务可用性与产品效果 |

API/Web、worker、schema、评分Skill与扩展包分别有版本，发布清单绑定五者。不把“Vercel Ready”解释成worker、数据库和手机扩展都已上线。

部署前读取实际环境的项目ID、region、数据库版本、migration ledger、配置名称及是否设置；记录脱敏结果，不在日志打印值。私有仓库其他项目的key不用于OSBORN PA。现有账号runbook位于缓存origin/main的 `docs/osborn-pa-cloud/41_ACCOUNT_SYSTEM_RUNBOOK.md`，上线前同步主线后重新核对。

## 2. 配置清单

已有：Supabase URL/anon/service-role、OWNER_USER_ID、INTEGRATION_TOKEN、INBOX_TOKEN、MULTI_TENANT_READS、CRON_SECRET、SIGNUPS_ENABLED及OAuth providers，逐个核实使用边界。不能让全局MULTI_TENANT_READS=off使新知识API变成全局查询。

当前已实现的阅读入口旗标是 `KNOWLEDGE_READER_V2`：未设置或 `off` 关闭；`owner` 仅允许 `OWNER_USER_ID`；`allowlist` 仅允许 `KNOWLEDGE_READER_ALLOWLIST` 中逗号分隔的完整 UUID（本人也需显式加入）。所有新知识读写 API 都在服务端认证后再做名单检查。`on` 只在 `NODE_ENV=development/test` 下可用；production、staging 字面值或未设置环境时拒绝该模式。预发布环境和 owner alpha 均使用本人/名单模式。页面壳可存在，但未入选账号无数据读取/修改能力。此旗标不开放注册，也不改变数据库的逐用户隔离。

后续计划的 server-only feature flags：`KNOWLEDGE_CAPTURE_V2`、`KNOWLEDGE_DISCOVERY`、`KNOWLEDGE_SCORING`、`KNOWLEDGE_READER_V2`、`KNOWLEDGE_HEATMAP`、`KNOWLEDGE_INVITE_BETA`；每个支持off/owner/allowlist，服务端判定，浏览器仅接收最终能力列表。另有worker暂停和来源级processing policy。默认新旗标off，不因客户端路由存在就开放。

拟新增worker配置：environment_id、支持payload版本、并发/租约/抓取限额、模型provider及版本、月预算currency/limit、签名资源有效期、日志保留。模型凭据只在worker服务环境；将支持能力送到客户端，不送key。

## 3. 发布前检查 G0

1. 从最新main建 `codex/knowledge-<slice>` 独立分支/工作树；保持用户当前dirty AGENTS不被覆盖。读取所有新变更和migration路径，禁止盲目sync脚本覆盖代码。
2. 核对双迁移轨：历史 `apps/web/scripts/migrations` 与 `supabase/migrations`。列出已应用SQL的checksum和ledger，不因文件编号相似重复执行。新迁移只选一个正式轨道；建议新的时间戳Supabase轨，旧脚本保留归档和映射。
3. 在staging按生产结构建立可恢复备份/快照；验证实际恢复方式、保留时间和权限。仅“打开了备份”不等于恢复可用。
4. 记录基线：旧剪藏三种status、物化队列、knowledge-list读权限、现有作者/标签/收藏/归档、登录和退出；全部适用契约通过。
5. X01～X06未通过的渠道不进入发布支持列表；可先发布通用底座供本人用，但不算完整第一阶段完成。

## 4. 每个增量版本的顺序

**Expand**：只加新表、nullable兼容列、索引/RLS/RPC。新表上线即RLS；RPC最小grant，固定search_path、校验auth与所有权。大索引和数据回填分开，事先验证锁时间；不在发布请求里跑全表回填。

**部署暗态代码**：Web可理解新字段但功能off；worker支持旧+新payload，仅消费自己支持的版本。先部署支持新格式的worker，再打开产生新任务的Web开关。schema不就绪时新功能明确不可用，旧功能可继续；不能吞异常伪装新功能成功。

**回填与对账**：仅回填稳定entity映射与原文资产/版本引用；保存cursor、批次hash和失败清单，可中断重跑。历史manual意图和显式读完无证据不回填。核对旧saved_urls与canonical投影行数、user_id、空映射、重复URL冲突；冲突记录待处理，不自动删原资料。

**Staging验收**：T01～T35按本切片范围执行，关键权限/幂等/回滚不可skip；构建、Safari/Chrome bundle manifest校验，真实手机分享。在release record记录失败项和未实现范围，不能用模型评审同意替代测试。

**Owner灰度**：服务端allowlist只开本人。顺序收据→正文/规则→reader/本人分→热力图→RSS→已通过的复杂渠道。每次观察24～48小时与实际分享数量；无流量的48小时不能算通过。

**邀请灰度**：账号profile迁移与知识权限G2全过，使用两普通账号测列表/正文/评分/热力图/任务/缓存/下载/退出；每设备token可撤销，旧共享token无读取能力。由用户决定具体邀请对象和启用时点；这份计划不代发邀请、不自动打开注册。

## 5. 冒烟与停止发布条件

上线后按同一次trace：目标设备分享→云端真实收据→可读全文→规则版本/评分解释→本人值→热力图日期→Obsidian物化。再跑重复分享、断网恢复、缺正文失败、小红书图文或播客真实样本、普通账号A/B隔离。

出现任一即停止扩大灰度：云端收据丢失、跨账号访问、重复首次计数、部分正文被标完整、未授权外部模型处理、任务不能恢复、预算超额。首期建议持续10分钟API错误率>2%或任务年龄明显超目标也停止并调查；阈值需实际基线校正。

观测面板只显示聚合：收据成功率、任务阶段年龄、全文率、误报complete数、评分失败/不适用分布、每源失败、费用/预留、物化积压、account deny事件。按env/版本/来源分组，日志不带正文或分享令牌。

## 6. 回滚动作表

| 问题 | 立即措施 | 保留与恢复 | 验证 |
|---|---|---|---|
| Reader UI回归 | 关闭READER_V2/HEATMAP旗标，切回旧页面 | 新反馈/事件仍保存；不drop表 | 旧读/收藏/归档可用，新数据可导出 |
| 新任务消费者错误 | 暂停对应kind，停止新入队 | 保留jobs与lease，部署兼容worker再恢复 | dead/retry可重放，无重复结果 |
| 规则包错误 | 停新评分，切回已验证bundle hash | 错分标stale，历史版本留存 | 指定fixture回归，队列按有效分重建 |
| 身份/热力图错误 | 暂停首次事件与相关新路径 | 收据/原文保留，修复映射后可重算 | 同URL/并发/归档重复用例通过 |
| 跨用户泄漏 | 立即关闭新增相关读写与邀请功能，撤销受影响凭据/缓存 | 留最小事故审计，排查实际访问范围 | A/B完整隔离矩阵通过才恢复 |
| 迁移错误 | 停相关写入，评估forward-fix优先 | 恢复到独立环境验证后再恢复服务；不盲跑DROP回滚SQL | 所有durable收据对账、恢复期间差异重放 |
| 第三方源失效 | 暂停该源自动处理 | 已存原文照常可读，失败状态可见 | 连续样本重新通过再恢复 |

数据库新结构上线后优先保留做加法的表，Web回滚不是回滚用户新评分。若确需DB恢复，恢复窗口之后的已确认写入必须由收据日志/备份补回并对账，无法补回要明确披露；不能直接宣称RPO=0。实际RPO/RTO由服务套餐和演练确定，未验证前不作SLA。

## 7. 持续开发与版本管理

每个切片：更新需求ID→契约fixture→小PR→针对性测试→独立评审→preview验证→release record→owner灰度。PR必须写触发前后行为、验证命令、schema/worker/扩展依赖和回滚旗标。禁止只交截图或全量“测试通过”句子。

`release-record.json`模板建议字段：release_id、commit、schema_checksums、web_deployment_id、worker_image_or_commit、payload_versions、skill_hash、clipper_manifest_hash、flags、test_evidence、rollout_start、rollback_target、owner_acceptance。机器记录可以生成，用户接受不可由agent填造。

每周一次30分钟产品复核：查看3个好例子、3个失败例子、费用和积压；更新backlog，不因现成模型功能扩张范围。每两周保留一份可运行版本；每月一次恢复演练/凭据范围审查；新渠道先spike再承诺支持。
