# 02 接口、身份、事务和恢复契约

以下区分“现有”与“拟新增”。不以计划字段暗示代码已存在。

## 1. 权威与数据流

| 对象 | 权威 | 消费者 | 禁止行为 |
|---|---|---|---|
| canonical source/revision/body hash | PA | Brain/Alpha/Reader | 消费者仅因同正文丢失来源身份；以本地vault决定云端去重 |
| 阅读偏好/反馈/行动事务 | PA | Brain策略/owner UI | 在Brain新增第二份可写画像权威 |
| 加工结果与provider执行账本 | Brain | PA Reader | 模型自报verified/owner形成授权 |
| Source/Thesis/Decision/Observation | Alpha | trade/研究UI | PA阅读任务冒充投资决定 |
| 确定性评价 | trade纯核，Alpha持久化输入/结果/回执 | 结果报告 | 生产者升级覆盖旧观察、价格或旧Replay |
| 删除epoch/generation | 独立删除账本 | PA | 与PA备份一同回滚、空库重建绕过失联 |
| Alpha外部锚定回执 | 独立AnchorStore/runner（拟生产化） | Alpha恢复/审计 | Vercel临时文件或同库表冒充独立持久证明 |

## 2. Alpha运行模式（拟增量设计）

`ALPHA_RESEARCH_RUNTIME_MODE=local|production`为建议新增配置，未实现前不得写入生产。默认local；production若缺必填项启动preflight失败。

### local

- 保留loopback数据库、origin、现有`alpha_s4_local_session`测试cookie。
- cookie主体仍为agent，不允许冒充真人；只能合成隔离库。
- stateFile含随机密码，仅0600临时文件，不能进Actions artifact或报告。

### production

- 明确`ALPHA_S4_ENABLED`、`ALPHA_S6_ENABLED`；启用角色及入口范围只限指定owner beta。
- DB连接由受控secret注入，允许精确host/port/database名单；校验证书与hostname，不允许`rejectUnauthorized:false`。平台URL的sslmode与Node TLS配置应实测，不能凭配置文本声称verify-full。
- 不使用Supabase service-role或schema owner；最小登录role继承`alpha_s4_runtime`，无superuser/BYPASSRLS、无建表/任意schema写权限。
- 事务用同一个PoolClient：BEGIN→角色校验→SET LOCAL身份→preAuth→owner事务advisory lock→重新核grant/权限→业务→COMMIT。回滚失败销毁连接；COMMIT超时返回unknown，不能自动新ID重发。
- 连接池起步每实例max=2、connect timeout5s、statement timeout15s，作为候选值；总量`实例并发上限×每实例池上限 + runner池 + 预留`必须小于实测可用额度。无法给出实例上限时必须引入受支持的pooler/并发上限验证再放行；不能以max=2声称全局限流。
- pooler模式以目标平台当前兼容性实测决定。transaction pooling必须证明SET LOCAL、事务级advisory lock、角色/claim不串用；不引入session级锁或依赖长连接状态。
- host/origin来自受控正式域名清单；不要信任任意X-Forwarded-Host；由平台可信代理配置解析。写请求校验Origin及CSRF，GET不做业务突变。
- 真实用户复用`requireResearchUser`的有效会话，再绑定S4Actor；body中的userId/actorKind不参与授权。production配置出现LOCAL_AUTH或接受local cookie均必须fail。
- machine调用如确需引入，应单独scoped service identity和到期/撤销，不用共享用户cookie或万能token。第一期不需要机器调用的路由保持拒绝。

验收必须涵盖Vercel真实请求上下文，不仅mock Request；但不在本次计划期间访问生产凭据。

## 3. Alpha回执：先保留语义，再换部署位置

### 推荐一期实现

- Vercel业务事务沿用SQL outbox；不执行磁盘append。
- 独立受限runner使用专用最小权限机器角色获取指定owner的outbox（详见06，不复用Web角色），复用现有owner锁/哈希校验；使用独立持久卷，不能与Alpha DB备份同域回滚。是否有可用已授权资源在I1.1/D4核验。
- 保留现有local receipt格式和`provenance_level=local_receipt`；迁到云主机不自动升级为第三方可信时间戳或WORM。
- 新增AnchorStore接口建议为`readCheckpoint/readReceipts/appendExpected/flush/verify`，无update/delete/repair公共方法；业务路由不能传root或任意文件路径。
- 当前版本每次最多append500且在事务中扫描历史链，这构成长事务风险。改为事务外校验历史、短事务内重验尾部与围栏并持久化；不得省略完整性检查，具体并发及耗时门见06。

### 独立身份、次序与提交

推荐新增运行manifest记录store_id、database_identity、deployment_generation、authorized_owner_scope、format_version、last_verified_sequence/hash。manifest可信来源为操作者配置，不从上传包自发现。其不是secret，但也不能替代认证。

1. runner取得该环境单写者资格（带递增generation/fencing token），由存储端执行append条件校验，DB执行ACK围栏；仅客户端检查token不足。旧generation不能append或ACK。
2. 读取owner链及outbox，核sequence/event_hash/previous_hash，不跨owner。
3. append到受控文件，完整write后fsync文件和必要父目录，再得到持久receipt；不以buffer成功当耐久。
4. 同一SQL事务将对应outbox标anchored，并追加AnchorReceipt；DB ACK只能引用已验证持久receipt。
5. 响应丢失时重读同序列、同hash、同operation；相同为duplicate，异hash为conflict，绝不append第二条逻辑记录。

“exactly once”仅指幂等业务结果，不声称网络传输只发生一次。

### 恢复判定

| 故障状态 | 行为 |
|---|---|
| outbox提交、外部append前崩溃 | 保持pending，同ID恢复 |
| append持久成功、SQL commit失败/未知 | 比对已有receipt后补ACK，不另造新sequence |
| 部分行、哈希冲突、SQL声明anchored但外部缺行 | 整owner链隔离，停止相关评价；人工调查，不truncate修复 |
| DB恢复旧副本、外部回执领先 | fail-closed；保存两侧快照，按被证明的业务备份/事件恢复源重建，不仅凭hash虚构丢失正文/事件 |
| 外部store恢复过旧、DB领先 | fail-closed；从独立备份/见证恢复缺失回执，不能让DB重造“当年已锚定”证据 |
| 两侧均被恢复到相同旧点 | 单纯互相比对无法发现；必须有不随两者回滚的独立最新检查点/登记证明；若不能提供，标灾备边界未满足，禁止开启生产锚定宣称 |
| 新实例替代旧writer | 先独立推进generation并证明旧实例拒绝，再切读写；不能只停进程后假设没有在途写 |

跨恢复域检查点只保存scope hash、store/database identity、sequence/hash、generation、time，不存文章/判断正文。持久方式在ADR冻结：若没有已批准且可验证的独立位置，不以普通Git提交或临时文件代替，I1生产门保持blocked。

### 云端保护

- runtime只获得该store/owner所需最小读写，备份/恢复凭据独立。
- 不向公网暴露管理恢复接口；回执服务内部认证，证书、大小/速率限制、无正文/凭据日志。
- 当前append-only应用行为不等于操作系统root或DBA不可篡改。文档明确威胁边界。
- first-canary仅1个owner，runner1个实例，并发事务上限明确；多副本HA另做设计。

## 4. PA每日行动现有契约

不修改当前严格schema仅为“更方便”塞字段。现有：

- daily/loop_state：epoch、runtime_generation。
- action_create：加request_id、draft_id、expected_revision、confirmed必须true。
- action_complete：加request_id、action_id、expected_revision、非空result（现上限2000）。
- canonical来源可撤销、草稿可修订；旧request不得用新epoch偷偷重发。
- run日界与预算在UI明示；需要时区产品化另开schema版本，不在部署时改UTC含义。
- timeout不能解释成未提交；重试按钮保持原operation ID，恢复读取权威状态。

为验收新增运行证据应放日志/测试sidecar，不在严格业务包上临时添加debug字段。

## 5. Alpha/trade行情契约

维持0.3.0包与1.0/2.0两代输入的分派；包SHA `c39241a0465da6fe4a8b41da60367b78c7ab37b7e7a69ead1f027cfe635741d4`。

- 原始证据raw bytes→SHA256→解析DTO→immutable market snapshot；保留provider/许可/抓取时点/available_at/identity证据关联。
- `listing_mic`与`calendar_mic`分离；真实SPY须ARCX身份，目标只在当前政策允许范围。
- 参数不许由浏览器选择任意as_of、价格集合来制造好结果；服务端冻结观察与选择授权快照。
- 结果包括policy/engine/calendar/input哈希、每窗口status/reason；数据不足不填零收益。
- 任何新provider只是新证据，不原地更新旧snapshot；correction生成新版本、原结果留存并可解释作废。
- 真实观察不使用synthetic身份；retrospective样本不进入prospective收益分母。

## 6. Wiki/triage交接

沿用已有source-pack/items/answers schema，不新增重复权威。建议使用独立transport receipt sidecar，字段为protocol_version、producer_sha、consumer_sha、package_hash、schema_hash、run_id、owner_scope_hash、policy_evidence_ref、accepted_at、status/code。接收方验证自身配置中的授权，不能信任sidecar里的allow。

状态：exported→received→validated→accepted→processing→completed；任何阶段可failed/unknown。收到文件不等于模型加工完成。模型调用预算必须显式；unknown保留预留且先对账，再决定是否再调用。

恢复：包hash与theses_hash等匹配才可复用答案；thesis/问题版本变化强制新run。失败条目逐项可恢复，已完成条目不重新付费。禁止使用原始私有文章做Claude本轮方案审计。

## 7. 兼容与数据迁移策略

- expand→部署双读/兼容消费者→新写入→观察→显式退旧；首次上线不删旧列/回执/包。
- 历史迁移文件不可重写；回退应用优先关闭新入口，保留已写数据。破坏性down migration不作为普通rollback。
- 拒绝输入的稳定code有测试；跨仓只共享规范和固定golden，不共享生产DB和服务角色。
- 任何用户数据删除、保留期、恢复例外必须与现有权威契约一致；不能因接线引入永不清理的第二正文副本。
