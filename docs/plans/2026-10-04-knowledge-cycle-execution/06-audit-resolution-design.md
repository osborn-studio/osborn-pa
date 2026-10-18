# 06 Opus首轮审计后补强的实施门

本节是可实施规格；所有新增函数、配置、ADR及测试尚未实现。并非生产批准，也不是审计已替代实测。

## A. S0必交付的只读盘点（一次限量快照）

建立deployment-topology表：组件、项目标识的脱敏引用、是否共用DB、数据库大版本、迁移执行角色能力、部署生产分支、自动部署/自动迁移/branching状态、preview变量范围、备份类型/保留期/恢复范围、发布执行点。unknown不能填默认值。先读配置和既有记录；只有具备授权且连接可用时才限量获取schema-only/version/history，不做全表扫描或数据备份。不可用时本地任务继续。

历史迁移追溯结合Git原文件、可信发布hash及可用history statements/name。history字段存在且非空才能作证；statements即使存在，也不能证明原始文件字节/注释/事务包装完全相同。分别记录文件hash来源、已执行SQL证据、最终schema等价。S0获得digest后，最终发布复核未漂移；若变动，退出窗口，回本地重审而非临时修SQL。

D1增加真实history结构的合成fixture（有statements/空statements/未知版本），D2以实际生产大版本为目标；PG17仅为目前候选。保留轻量PG harness，同时增加目标平台等价权限和扩展的迁移兼容层：不得只用superuser执行后声称平台兼容。非superuser+CREATEROLE也不自动等价Supabase；逐项验证实际迁移涉及的owner/grant/extensions。优先复用对应版本的官方本地环境，差异必须列出。CI timeout按一次实测及余量设定，不能机械继承10分钟。

## B. 生产身份与环境隔离

1. Web运行账号可设置JWT claim，属于受信服务身份。RLS防应用误用/owner隔离，不保证连接凭据泄露后仍不能冒充身份；secret暴露按高权限事件处理。
2. 增加服务端owner allowlist候选配置，事务内锁后校验；不接受body/包自报owner。allowlist缩小正常应用的范围，不能抵御直接持DB凭据的攻击者。
3. Production secret只注入生产环境，preview只用隔离库。部署preflight校验可信平台环境和部署来源；Vercel要求Production，独立runner走单独配置。任意header不能使preview被当生产。
4. 负例不读取/打印secret值：检查preview变量不存在/无法连接生产的布尔证据；生产构建产物和客户端bundle均无连接串。
5. 查当前角色及可继承/SET ROLE的权限、表owner、RLS/FORCE RLS，拒绝拥有S4/S6业务表或可切换为特权owner的运行账号。不能只查rolsuper/rolbypassrls。RLS策略和最小GRANT负例同时覆盖。
6. 所有S4/S6写入口都需真实会话、owner scope及CSRF保护；local cookie在production硬拒绝。非Web调用不借用用户cookie。

## C. 唯一发布执行点，而非虚假的CLI围栏

S0盘点所有自动发布路径。迁移只能从一个受控入口执行；Git merge触发的自动迁移在变更前移入该入口或停用。自动应用部署可以保留，但须证明新入口默认关闭、schema兼容且不会启动worker；否则也纳入同一窗口。

一期推荐复用现有已授权发布主机的唯一executor：只有该执行点持生产变更凭据，其他会话提交release manifest排队，主机锁负责串行。若改用Actions，需另验私人加密备份是否仍保持已授权本地处理；不得为了套用environment而上传备份。可用Actions生产environment与concurrency作为调度选择，但不是强制采购/改造，也不声称不同仓库同名concurrency天然互斥。

共享DB/平台项目的仓库必须进同一个发布队列。撤销/轮换旧发布通道的凭据需列清单并在迁移窗口执行；旧凭据未收口只算程序性串行，不算技术排他验收完成。第三方CLI不会校验自定义token；仅自控worker/store使用代际围栏。验收同时提交两个合成发布任务，只有一个突变执行；验旧通道凭据已失效，不泄露secret。

## D. Runner专用权限、短事务与存储围栏

### 身份与权限

新增runner专用登录角色，不继承Web全量业务权限。建议通过范围受限的数据库函数读取/确认outbox，函数签名明确owner、expected_generation、sequence、event_hash和receipt_hash。SECURITY DEFINER如确需使用，固定search_path、全限定对象名、禁止动态SQL、PUBLIC无EXECUTE，函数owner不与登录角色相同，内部强校owner范围/状态/CAS。函数不能创建Decision/Observation或变更用户判断。所有自动记录actor使用现有agent语义并带runner身份；新增system类型必须先做版本兼容，不伪称human。

负例：runner尝试写Decision、读未授权owner、改grant、变generation、跳sequence或直接设置anchored均失败。没有可验证的外部存储证明不能ACK。

### 两阶段算法与TOCTOU边界

A：由单个受围栏runner在SQL事务外读取并完整验证journal，取得store_id/generation/tail(sequence,hash)。长扫描不可占用owner业务锁。当前实现基线保留作回归对照。

B：短事务锁owner，重验DB tail/outbox和授权；存储端在一次串行临界区内校验generation+expected tail并append/fsync，再以同generation和sequence执行SQL ACK。DB尾部可能因历史append成功而领先/落后，按02恢复状态明确对账，不简化为所有tail不等都补写。

关键：普通JSON文件里写token不能阻止旧进程。一期存储由唯一受控进程拥有写权限，所有append/rotate操作经该进程的锁/CAS接口；外部runner没有绕过接口直接写卷权限。代际切换先在该存储原子提交并持久化、再在DB推进；部分成功进入paused/reconcile，不能自动降级。无法建立这个强制点则保持local，不声称已实现跨主机fencing。

A/B之间如tail或generation变化，丢弃旧校验结果重新验证。短事务内append批次按条数和bytes双限；候选目标锁持有p99<2秒、单批上限5秒，在staging测得后调整，不能只提高30秒idle timeout。异常fsync/IO卡死须有runner watchdog：超时关闭DB会话、禁止启动并行替代writer，待旧存储操作终态可对账后恢复。V09增加卡在fsync、generation切换与append并发、扫描超时场景。

容量测试使用合成journal，基准为实际容量预算的一年规模及10倍压力，记录大小、扫描时间、锁等待和磁盘耗时。10倍是压力上限场景，可触发明确背压，但不能持续活锁。没有容量基线先用明确的测试档位，不能宣称证明无限历史可扩展。

### 恢复身份与检查点

database_identity为首次开通时生成且登记的UUID，并绑定平台项目标识；restore_generation由独立恢复登记推进。仅DB内行会随备份回滚，不能自证最新。共同回滚检测仍须独立最新checkpoint；保留这一生产门，不采纳“书面接受即可自动放宽”。

ADR须落下具体存储位置/账号/操作角色、故障域、checkpoint更新时机和落后容忍。最小保证：评价引用的sequence必须已登记到独立checkpoint；未登记的尾部只能pending。因此共同回滚检测范围明确到最后确认的checkpoint，不声称能检测未确认尾部。存储/检查点暂不可用则暂停新锚定评价；核心本地开发继续。

恢复演练优先使用已授权加密逻辑dump→同大版本一次性隔离环境；明确角色、RLS、扩展、history及共享项目影响。不可假设任何托管备份都能随意恢复到另一项目。先证实旧writer失效，登记恢复代际，再恢复/重放删除及预算账本，最后放行；失败默认paused。

## E. PA到Alpha的撤权传播（新增接口工作，不声称现有）

采用PA权威撤权增量feed及Alpha inbox/cursor，另建接口ADR与schema。事件至少包括protocol_version、owner_scope、source_id、grant_id/version、monotonic_seq、effective_at、revocation_id；不带原文。传输使用专用最小scope身份，验证签名/认证、重放、序列连续性、分页完整性。时间戳不能代替顺序号。

Alpha在本地事务中推进cursor并撤销binding；重复同ID幂等，缺序列停止游标并重拉，不能跳过错误页。撤权后停止新决定/评价，既有历史保留状态并遮蔽撤销范围内容；删除另走适用契约。每次处理/展示还检查grant到期。

一期允许有界最终一致性，候选同步30秒、最大可信水位年龄60秒（须staging证实容量；不是已存在SLO）。UI说明最长传播窗口。水位失联/过期即暂停有关来源的新写入与受限原文展示；不只看“最近拉取成功”，还核权威发布水位与有效性。跨系统网络分区不承诺零延迟撤权。

强即时撤权若成为需求，需要PA线性化授权租约/集中确认协议，另改ADR；不能以feed伪称锁内跨库原子性。V25：PA提交撤权→Alpha在上限内拒绝；V26：网络分区/漏序列/重放/时钟偏差→fail-closed。验收前这些边界必须由产品记录接受，不能默认为立即一致。

## F. 真实市场与观测分母

I2先产provider ADR：来源、可用许可、价格复权规则、身份原始证据、抓取延迟、费用、保存/再分发范围。未知许可/价格口径阻塞真实数据接入，不阻塞合成parser开发。

available_at不得猜成收盘时间。至少取实际抓取时点、provider具证据的发布时间/收盘后文档化延迟三者适用项的较晚值；无发布时间证据时按本系统首次获取时点，只能承诺这个保守边界。不得回填成历史当时已知。预先登记证券、benchmark、arm、window、policy、frozen observation hash。local_receipt只能标self-attested prospective，不冒称独立认证业绩。

S4阶段出口为n=1管线正确性和回放验收；长期效用不在这一小样本结论中。F1三日按3/3每日运行给逐日结果（明确failed亦为可解释状态，自动选文成功率另列）；ACK n<20只列逐项及范围，不宣称p95稳定；D3统计24小时计划总数/成功/降级/漏执行，缺运行记unknown。长期标签不足标observing。

备份删除边界：线上数据删除与历史加密备份物理到期不同；披露实测保留期、密钥保管和恢复强制重放。验收不要求证明历史备份字节消失，而要求其不能绕过账本恢复成可服务数据。

## G. 第二轮收口：具体角色、执行者与分期

- 发布executor使用与开发/代理会话不同的OS账户或远端服务身份；secret/钥匙串权限隔离。相同账号下仅改目录或用flock不能证明凭据隔离。正式凭据迁移/撤销在已审阅窗口执行，未完成不得称技术排他成立。
- 撤权producer归PA I1.9；consumer归Alpha I1.10。同步独立进程部署在已批准受控runner宿主，独立OS凭据/DB角色，不把撤权权限授予anchor登录角色。候选30秒由常驻timer实现，不依赖Vercel分钟cron。若无该宿主，仅隔离联调，不假称满足60秒生产上限。
- 迟到撤权按effective_at与source/grant版本定位传播窗口内的Observation/评价，追加revoked/pending_revalidation状态并排除有效效果分母，不改历史原始记录。定义可回放的补偿处理及并发用例。

### Runner RLS迁移形状（拟新增）

定义专用NOLOGIN函数owner `alpha_anchor_fn_owner`，不持BYPASSRLS，不是业务表owner；给必要表限定列权限，FORCE RLS下增加仅TO此角色的受限policy。登录角色只有连接/指定函数EXECUTE，无直接业务表权限。函数owner持有经运维维护、登录角色不可修改的principal_scope映射读权；映射包含session_user对应的runner principal、允许owner、环境、generation和有效期。

函数使用真实数据库session_user查映射，不信任参数中的owner身份。owner参数只能选择映射内的一项；函数内部校验后可设置仅本事务的scope用于RLS policy，policy同时限定函数角色和映射范围。不得使用调用者任意预设GUC作为唯一认证。PUBLIC撤销EXECUTE，固定search_path，全限定schema，无动态SQL。测试恶意预设GUC、直接调用内部函数、另owner、SET ROLE和超期映射。

业务记录仍使用现有owner UUID及kind=agent，新增独立execution_principal_id指向runner principal，并关联receipt；这是操作者与业务owner的分离，不能把runner加入profiles.admin冒充用户。如严格记录schema不能直接加字段，采用有版本的审计sidecar关联而非静默改包。迁移前以实际schema编译验证；不兼容则ADR修订和消费者兼容先行。

### I1a / I1b与观察语义

I1a可交付配置/鉴权/连接/撤权，并部署禁用态；I1b才开放需要锚定的生产写入和评价。暂不采纳“开放无限pending决定”的建议，避免用户积压与延迟锚定样本污染。

不直接把现有引擎窗口起点改为锚定时间。prospective样本必须在合格的冻结/锚定流程后、未来可用市场窗口前完成预登记，精确时间关系沿现有版本契约校验；延迟锚定旧决定不得升级为合格前瞻样本。需要新观察则用户重新明确确认并生成新版本，旧记录保留pending/retrospective原因。若要改变window定义，另做版本化引擎变更与golden回归。
