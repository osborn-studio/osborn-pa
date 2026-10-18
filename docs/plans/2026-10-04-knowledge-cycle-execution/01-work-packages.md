# 01 工作包与可执行任务

相对路径按各包“仓库”解释。`[新增]`路径是建议产物而不是现有接口。每个任务控制在一个责任边界；表中每行可作为一次开发会话，超过约5个实质文件继续拆分。所有“通过”均是未来验收要求，不是本轮执行结果。

## WP-D1：Alpha数据库历史可重建（P1，最先）

仓库：Alpha。输入：`docs/release/2026-09-27-research-os-rollout.md`、`supabase/migrations/`、`codex/sync-stock-watchlist-20260917`历史。现象：生产已记录20260904090000，main缺该文件。依赖：无。

| 子任务 | 开发动作 | 验证/交付 |
|---|---|---|
| D1.1 | 结合可信Git/发布hash追溯原文件，并限量核history statements/name（不能替代原文件字节证据）；记录来源commit，不猜写SQL | `migration-provenance.json`只含版本/文件hash/来源，无连接串 |
| D1.2 | 比较原SQL与现有schema、后续迁移依赖；若无法证明字节来源，列冲突，不冒称精确恢复 | 分离“历史文件身份可证”与“最终schema等价”两个结论 |
| D1.3 | 补入原文件；若发现生产漂移，另加前向修复migration，不修改旧迁移 | 全新PG17及上一可信版本→当前两条路径产生等价业务schema |
| D1.4 | 新增离线迁移清单校验、重复版本/缺文件/未知远端版本拒绝规则 | 删除该文件/重复版本的负例必须失败；线上已有版本不得重执行 |

完成：历史出处可审计；fresh install/upgrade通过；S0已授权窗口限量核对schema/history/version；最终发布仅复核digest，避免临场发现漂移。回退：文档/校验器可回退，已执行迁移不逆删数据。缺生产权限不阻塞本地来源追溯。

## WP-D2：Alpha真库CI（P1）

仓库：Alpha。入口：`.github/workflows/ci.yml`、`scripts/s4/local-db.ts`、12个`S4_TEST_STATE`条件suite。依赖：D1的候选迁移树；可提前做runner。

| 子任务 | 开发动作 | 验证/交付 |
|---|---|---|
| D2.1 | 增加Linux PG17位置发现/显式`S4_POSTGRES_BIN`；非root执行initdb；随机loopback端口和数据库 | 与现有Mac本地harness同路径，不连接生产，不读取.env |
| D2.2 | `[新增] scripts/ci/research-db-tests.ts`统筹启动→state路径→测试→finally停自己创建的实例；输出仅路径/统计 | 初始化、迁移、测试任一失败均清理；取消job有always清理，不能误停其他实例 |
| D2.3 | 输出机器可读test manifest；维护“关键suite清单”，缺suite或关键用例skip即失败 | 以破坏S4_TEST_STATE的反例证明质量门能抓住假绿；总测试数增长不需硬编码64 |
| D2.4 | CI单次执行lint/typecheck/unit、真库、build、依赖审计；资源按测得时长调job预算 | 提交一次后观察一轮；全量test重复执行若无必要则拆无重叠集合 |

完成：受保护CI明确显示真库测试数、0关键跳过；保留失败日志不保留含密码stateFile、原始DB和私有内容。任意测试尝试远程DB启动前拒绝。

## WP-D6：现状与契约版本登记（P2，贯穿）

四仓。依赖：无。

| 子任务 | 动作 | 验收 |
|---|---|---|
| D6.1 | 每仓`docs/STATUS.md`[新增]作为唯一当前入口，旧历史页加指针但保留原日期 | 新读者可明确源码、候选、线上、验收SHA差异 |
| D6.2（延期） | 先以STATUS表登记下列字段；第二个机器消费者出现后才新增`release-state.schema.json`：source_sha、runtime_release、schema_versions_digest、artifact_hashes、flag名称/非敏感值、evidence时间、unknown | secret只记录configured布尔；不导出环境全集 |
| D6.3 | 跨仓契约manifest固定生产者SHA、schema、golden、tarball；CI离线比较复制的schema | 人为改一个字段/包字节/fixture后消费者检查失败 |
| D6.4 | 关闭本轮12包用同一状态表，不用“全部完成”覆盖observing | 每个accepted必须有测试+部署+业务范围证据 |

## WP-F1：每日阅读到行动上线验收（P1）

仓库：PA，独立账本需Brain运维配合。入口：`BrainReadingToday.jsx`、`brain-reading/{http,daily,actions,service,ledger}.js`、`brain-reading-daily/route.js`、`vercel.json`、相应SQL。依赖：只依赖本包账本/迁移门，不依赖Alpha D1/I1。

| 子任务 | 开发/核验 | 验收 |
|---|---|---|
| F1.1 | 从固定部署清单核实每日三开关、OWNER、namespace/generation、账本身份与最新验收；缺证据就写unknown | 区分IMA自动分析与每日推荐；禁止因为UI不可用而直接设VERIFIED |
| F1.2 | 核对UTC日界、计划预算、无候选/暂停/清除/超时的UI；只修真实缺口，不重写已有事务 | 午夜边界并发cron+手动重试只生成一个当日逻辑run，失败仍可见 |
| F1.3 | 同event_id反馈重试、draft→confirmed action、completion CAS；保留原文引用 | HTTP响应丢失后重放不重复建任务，版本冲突展示真实最新状态 |
| F1.4 | 完成删除账本和备份恢复演练、默认关闭候选、匿名与错误scope拒绝 | 清除后旧页面/旧deployment不复活正文；备份恢复后须先重放删除账本再开放，披露备份保留期 |
| F1.5 | owner canary：手动每日准备→反馈→明确确认一个真实行动→记录真实完成结果；随后自动cron观察 | owner实际确认/完成才能记真人闭环；代理操作只能记synthetic/agent |

验收窗口：至少连续3个自然日每日运行可解释，失败有受控重试；动作完成以真实所需时长为准，不要求为赶工虚假当天完成。默认UTC日界在UI明示；如果改为用户时区属于独立契约/migration变更，不夹带。

## WP-I1：Alpha S4/S6云端运行与外部回执（P1，高风险）

仓库：Alpha；独立回执runner部署由运营负责。入口：`s4/{db,auth,anchor,http,import,records}.ts`、`s6/{http,store,report}.ts`。依赖：D1+D2及I1.9的PA撤权producer；放行依赖D4恢复基线；详细协议见02。

| 子任务 | 开发动作 | 验收 |
|---|---|---|
| I1.1 | ADR冻结local/production配置、DB endpoint白名单、运行角色、回执存储恢复域、容量预算 | 没有合适已批准runner/存储时不假装Vercel临时盘可用 |
| I1.2 | 实现production DB连接配置、TLS verify-full、secret注入、有限池/超时；保留local | 自签/错host/错role/管理员角色拒绝；连接复用后owner不泄露 |
| I1.3 | 修S4/S6鉴权与origin策略：现有auth同样只允许loopback；production仅现有验证session，local cookie生产硬拒绝 | Host/Origin/反向代理头伪造、CSRF、另owner、过期session、body伪造kind全部拒绝 |
| I1.4 | 抽出AnchorStore/runner[新增]，Vercel只提交事务outbox；本地驱动保留golden | 先落外部耐久回执再SQL ACK；写失败仍anchor_pending，不能参与需要锚定的评价 |
| I1.5 | runner幂等和恢复状态机：按owner sequence/hash核验，单写者，租约/代际围栏；独立检查点 | 详见故障矩阵，DB恢复比回执旧时禁止静默抹除外部行 |
| I1.6 | 开发部署preflight，校验运行账号非owner/非super/bypass、数据权限、目录/证书、generation、无本地cookie | 可机器执行的脱敏go/no-go报告；错误配置不降级为service_role |
| I1.7 | staging端到端：授权候选导入→人工决定→Observation→anchor→合成评价→Replay | 重复/撤权/竞态/来源失效/跨owner拒绝；旧Research OS无回归 |
| I1.9 | PA负责新增撤权feed、连续序号、权威heartbeat水位、scoped认证及脱敏契约 | 先发布兼容producer；无正文，分页/重放/漏序列测试，见V25/V26 |
| I1.10 | Alpha负责inbox/cursor和专用revocation角色；独立进程在受控runner宿主每30秒同步，非Vercel cron | 与anchor进程/账号隔离，仅能撤销binding并推进cursor；60秒候选上限以staging证明 |
| I1.8 | production按组件分步启用：runner→内部受限API→owner；真实行情仍关闭 | 一条明确授权候选全链路回执，不调用模型、不自动投资建议或下单 |

分期：I1a=配置/鉴权/DB/preflight/撤权，先staging或生产禁用态；I1b=runner/store/checkpoint和生产写入/评价。缺资源不阻止I1a代码交付，但不自动开放无锚定的生产决定。

不得“只删除localhost两处判断”。同样不得将所有路由改用Supabase service-role以绕开RLS。新增存储或付费资源为单独外部条件。

## WP-I2：真实市场证据链与成熟观察（P1）

仓库：Alpha为主，trade仅在确有契约缺口时改。入口：`s6/{market,market-handoff,market-pair,store}.ts`、`identity-attestations.json`、固定0.3.0包。依赖：I1、D3，离线适配可先做。

| 子任务 | 动作 | 验收 |
|---|---|---|
| I2.1 | 选一个支持范围内的XNYS/USD标的和SPY/ARCX；确认数据许可、具名身份原文快照、hash | synthetic标记不可复用真实授权；身份校验必须命中同一证据文件 |
| I2.2 | 固定provider解析器：raw→bars、currency、split、missing-session、observed_at/available_at | 未复权/前后复权禁止混用；未来可用时间、重复冲突、拆股因子错、空洞全部明确拒绝 |
| I2.3 | target与benchmark同一政策/日历/截止时间，freeze快照不可变 | 换provider不改变已冻结回放；不在本轮扩大A股/港股范围 |
| I2.4 | `ALPHA_S6_REAL_MARKET`在owner staging证明后才生产启用；精确数据来源及identity manifest配置 | 没identity、未授权source、来源撤销、跨证券必须fail-closed |
| I2.5 | 冻结真实观察，等待5/20/60会话窗口；生成每arm结果和Replay | 当前时点未到即pending；历史回填标retrospective，不能冒称prospective真人baseline |

5/20/60是交易会话，不是开发天数。本期接口可验收但长期收益验收自然跨月。若日历ARCX/XNYS兼容仍未证明，只保留标记并拒绝将相关结果用于高置信比较；先补官方会话对齐测试再解除该限制。

## WP-I3：Wiki/triage工具成为可重复工作流（P2）

Brain+Alpha。入口：Brain `wiki/`、`brain-wiki-{generate,lint}.ts`、`brain-reading-triage.ts`；Alpha `scripts/wiki/`、`scripts/reading/`。依赖：D6契约、F2真实运行标签门；合成工具联调不等标签。

| 子任务 | 动作 | 验收 |
|---|---|---|
| I3.1 | 固定source-pack/items/answers的生产者SHA、schema/hash，运行ID、policy证据引用、过期时间 | 未知政策不出机；restricted连标题也不导出 |
| I3.2 | 先提供一次显式运行的编排CLI[新增]：导出→validate→人工核scope→judge→import→对照报告 | 已存在输出仅在本工具归属且哈希相符时幂等；原始vault不覆盖 |
| I3.3 | 增加收件/执行/完成回执，失败恢复和结果未知处理；已有CLI输出包不冒充收件成功 | 收到字节、schema通过、加工完成三个状态分开；重复包不重复付费 |
| I3.4 | 公开授权样例Wiki引用验证、检索命中、lint建议及triage对照，人工接受后才发布生成页 | 断章/无定位、过期来源、改thesis后复用答案均拒绝；生成不能自授事实verified |
| I3.5 | 连续3次显式运行无手工改数据库；确认需求后再考虑受认证自动调度 | 手动工作流达标即可结束，不强制开发跨仓HTTP网关 |

## WP-F2：标签、比较与策略校准（P1但等待数据）

Brain+Alpha，PA记录真实反馈。入口：`reading/triage-compare.ts`、Alpha `fanout/calibration.ts`、`scripts/calibration-report.ts`。依赖：真实F1/I3使用；纯算法测试独立。

| 子任务 | 动作 | 验收 |
|---|---|---|
| F2.1 | 定义标签表单/导出：item/version、phase、actor、timestamp、展示过的模型建议、来源与授权 | 读前标签不能事后补记为未曝光baseline；不标记视为missing，不是negative |
| F2.2 | B4累积20篇真实读前/读后配对；采样同时包含推荐与未推荐且用户实际查看的条目 | 分母、缺失、弃权、被排除来源全部报告，防只看系统选中的幸存者偏差 |
| F2.3 | C1每问题至少30个有效label运行拟合；按source/near-duplicate group切分与时间holdout评估 | 不把同源副本分进训练/验证两侧；样本不足仍insufficient_labels |
| F2.4 | 版本化比较：policy/thesis/model/tariff/label snapshot/hash；输出建议不直接改线上阈值 | 撤回标签/来源后报告作废或重算，有固定old baseline可回退 |
| F2.5 | owner审批后的有限策略canary，只改一个预声明因子 | 回退阈值与评价指标事先固定；小样本不宣称统计显著收益 |

真实标签门槛是启动报告的下限，不是“达到30就可自动上线”。合成数据仅证明算法，不计入真实分母。

## WP-F3：主动订阅及工程任务出口（P2，最后）

PA+Brain，外部执行者先为人工。依赖：F1稳定、D6身份回执契约。

| 子任务 | 动作 | 验收 |
|---|---|---|
| F3.1 | 增量订阅spec[新增]：明确源白名单、频率/日预算、游标、ETag、退避与停止 | 用户取消后不再新领取；已有IMA通道保持兼容，禁全库自动爬取 |
| F3.2 | 一个公开源→canonical ingest→去重→现有分析链路，不重造内容身份 | 重启/断线重放不重复入库；失败可见、保留原始来源 |
| F3.3 | 工程任务包[新增]：问题、验收步骤、来源hash、权限范围、预算、owner确认、request ID | 文档建议不等于执行授权；未确认不得自动创建外部任务/消息 |
| F3.4 | 第一版人工交接/导入结果：`draft→confirmed→delivered→accepted/rejected→running→completed/failed` | delivery ACK不算任务完成；结果带证据引用、来源、actor和版本 |
| F3.5 | 完成一个真实小实验，由owner确认结果归档到PA/Brain | 未产生结果的工作不得填completed；无需接自动代码执行或部署平台 |

## WP-D3：行情监控稳定性（P1）

Alpha。入口：quote alert workflow、quote/batch路由、DataGateway adapter。依赖：无，最多有限次观测。

| 子任务 | 动作 | 验收 |
|---|---|---|
| D3.1 | 先读最近20次现有Actions日志，按timeout/DNS/HTTP/source选择/stale分类 | 不重跑全部工作流，不把非Wind回退价伪装Wind成功 |
| D3.2 | 用stub注入cold start、429、502、timeout、partial ticker及stale，定位重试层数乘积 | 总时长/尝试次数硬上限，尊重Retry-After，无无限重试 |
| D3.3 | 修复根因/探测语义，分开availability与preferred-source degradation | 任意有效行情≠指定来源通过；告警去重、恢复事件明确 |
| D3.4 | 沿用现有频率观察24小时，给统计分母和失败分类，再决定是否调整cron | 没有新的诊断理由不加探测频率；失败不阻塞隔离代码开发 |

## WP-D4：发布串行与灾备（P1）

PA+Brain+Alpha。入口：PA guarded release工具，Brain `ops/cloud/{backup_export,backup_pull}.py`、安装/恢复脚本。依赖：无；I1生产回执放行依赖本包恢复证明。

| 子任务 | 动作 | 验收 |
|---|---|---|
| D4.1 | 指定每个环境单发布负责人；先盘点自动部署/迁移；收敛到每环境唯一持凭据的发布执行点，登记release ID和队列 | 单机flock限制清楚；跨主机不能依靠它；第三方CLI不支持业务围栏，不虚称全局fencing；旧发布通道失去凭据且并发请求被串行排队 |
| D4.2 | 固定恢复资产清单：DB、外部回执、删除账本、keys/config引用、release包、预算台账 | 独立恢复域不得打包一起回滚；公有证据不含密钥/私人内容 |
| D4.3 | 在隔离新主机/容器从已获准加密备份恢复，无原实例文件依赖 | 网络出站/调度默认停；验证数据hash、namespace、generation、权限、预算对账锁 |
| D4.4 | 故障后恢复写入次序与核账脚本；删除账本/外部回执领先时不得修剪来通过 | 恢复后未知调用仍占预算；旧writer被fence；源授权重新验证 |
| D4.5 | 记录实测RPO/RTO和人工步骤，给操作手册及回退演练回执 | 建议目标RPO≤24h、隔离重建RTO≤2h为待测目标；未达记录差距，不伪造通过 |

## WP-D5：分析失败、pending回执与成本（P1）

Brain+PA。入口：`src/cloud-machine/`、budget/provider、pending feedback、PR56/57。依赖：无；真实付费重试需要原范围与预算有效。

| 子任务 | 动作 | 验收 |
|---|---|---|
| D5.1 | 一次限量只读状态清单：running release SHA、待投递/结果未知/验证失败、调用receipt | 9/28的6%/378行只是历史，不据此直接清理当前行 |
| D5.2 | 合成复现undeclared model notes、错误filename hash、截断usage；核对PR56/57是否实际部署 | 不放松来源和输出schema核心保护；计费与真实usage/保守预留区分 |
| D5.3 | 单任务人工恢复器：same request重对账；只有证明未调用且授权有效才允许新dispatch | 响应未知不当作失败退款，不通过换request ID/预算ID重置额度 |
| D5.4 | 存储维护dry-run列候选缓存和可删除条件；不删vault、ledger、receipt、恢复必需artifact | 先核占用/引用再清理；清理可恢复、每次限量并记录 |
| D5.5 | 观察自然产生的后续一批或明确批准小样本，分类失败率与ACK延迟 | 至少给版本、时间、分母、费用、无法解释项；不自动重跑历史任务 |
