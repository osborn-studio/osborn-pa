# 开发测试、产品验证与发布门槛

本文件定义完整产品验收矩阵。[实施状态](IMPLEMENTATION-STATUS.md) 记录当前已通过的本地子集；[设计交付核验来源](design-provenance.md#document-validation) 只证明文档完整性。未执行的真机、完整端到端和部署检查仍待验收。所有实际测试输出关联 commit、环境、fixture 版本和时间。

## 1. 分层测试与责任

| 层 | 负责角色 | 方法 | 阻止什么问题 |
|---|---|---|---|
| 领域规则 | 服务端工程A | Vitest/Node固定fixture，真实发布Skill包 | 门槛、0与null、版本、幂等语义错误 |
| 数据库集成 | A | 独立测试Supabase/Postgres，真实事务与两个普通用户 | RLS、复合所有权、竞争写入、事务部分成功 |
| Worker故障 | A/第三人C | 可控网络stub+真实任务DB，杀进程/租约回收 | 重复任务、丢任务、重复扣费、旧结果覆盖 |
| Web组件与E2E | 前端B | 组件交互+Playwright；无硬编码绕过鉴权 | 状态不可达、草稿丢失、导航/手机遮挡 |
| 手机渠道 | C，若两人由B承担 | 真机分享并比对源内容 | 只存链接冒充完整获取 |
| 产品效果 | 用户Osborn+B | 本人真实阅读反馈和可追溯样本 | 形式分高但浪费注意力 |
| 发布与回滚 | A，另一人复核 | staging迁移/部署/恢复演练 | 生产版本混用与不可恢复 |

## 2. 契约回归矩阵

| ID | 场景/输入 | 期望断言 | 层/关卡 |
|---|---|---|---|
| T01 | 旧Chrome/Safari/微信/Telegram请求 | saved/queued/duplicate含义与字段兼容，无新字段必填 | contract/G1 |
| T02 | 新请求同event UUID重试10次 | 同收据，首次事件1，job不重复 | DB/G1 |
| T03 | 同UUID不同正文/意图 | 409 IDEMPOTENCY_CONFLICT，不覆盖 | DB/G1 |
| T04 | 同URL两端同时首次收藏，10并发 | 单实体、单首次事件；其余duplicate | DB/G1 |
| T05 | 仅链接后补标题/全文 | canonical不变、revision递增、热力图不增 | DB/G1 |
| T06 | 同标题不同URL内容 | 不自动合并 | domain/G1 |
| T07 | 自动RSS发现100条 | saved_urls/个人workspace/审阅任务/热力图均不增加 | integration/G1 |
| T08 | 候选采用及重试 | 单收藏实体，发现关联正确，热力图+1 | DB/E2E/G1 |
| T09 | 新事务写中途故障 | 不返回durable，所有事务写回滚；重试可成功 | DB/G1 |
| T10 | 事务commit后响应丢失 | 重试返回原收据，不重复排队 | fault/G1 |
| T11 | 本机离线、云端queued | 前者不计热力图；后者云端可读、显示Obsidian待同步 | E2E/G1 |
| T12 | 时间区/DST/旅行/未来时钟 | frozen local_date稳定；异常时间有校正标记 | domain/G1 |
| T13 | 归档/可恢复移除/重存 | 不增加首次计数 | DB/G1 |
| T14 | 徹底删除时worker运行，随后旧回调 | 无正文/索引/资产复活；重复删除幂等 | DB/fault/G2 |
| T15 | 规则高本人50且未完成 | 自动达标不入选；不是负训练标签；全部收藏可见 | domain/E2E/G1 |
| T16 | 规则低本人100且开启覆盖 | 指定优先范围，不冒充规则达标 | domain/G1 |
| T17 | 任意本人分+明确完成/撤销 | 完成移出待精读，撤销按策略重新判定 | E2E/G1 |
| T18 | 新正文、旧高分、评分失败 | stale/failed，不显示当前高分，不用0代替失败 | integration/G1 |
| T19 | 未知领域/英文/截图/转写/partial | 不静默finance，不展示可比较S长文分 | scoring/G1 |
| T20 | 同Skill固定包、配置与正文 | 重复结果一致，cache匹配hash；AI摘要不被当输入 | scoring/G1 |
| T21 | 两端编辑本人分 | 409保留草稿，选择后用新version提交 | E2E/G1 |
| T22 | 账户A离线草稿，退出登录换B | 不重放到B；本地缓存/音频/搜索结果无A内容 | E2E/G2 |
| T23 | A请求B item/job/score/asset/activity/annotation | 404或拒绝，无正文与存在性泄漏 | DB/API/G2 |
| T24 | service-role路径用户/target_id不匹配 | 无写入；复合FK/RPC拒绝，不能因绕RLS通过 | DB/G2 |
| T25 | 共享INBOX_TOKEN读取/改分/生成PA资料 | 拒绝；仅允许既定owner捕获路径 | API/G2 |
| T26 | worker死于领取后/外调后/结果提交前 | 可恢复、旧lease不能提交；不产生重复物化 | fault/G1 |
| T27 | 来源暂停/撤销AI授权后任务运行 | 不再新外调，已发调用状态可见，预算正确结算 | fault/G1 |
| T28 | 同时预留转写预算且总额不足 | 仅预算内任务获准，余额不为负 | DB/G2 |
| T29 | 私网URL/重定向内网/DNS rebinding/超大下载 | 禁止请求或在限额终止，无secret日志 | security/G1 |
| T30 | HTML脚本/恶意Markdown/文章中工具指令 | 页面无脚本执行；PA只引用不执行指令 | browser/eval/G1 |
| T31 | 原文重提取造成标注漂移 | 旧snapshot仍可看，无法重定位明确orphan | integration/G3 |
| T32 | 手机320px/390px，200%字号，键盘/VoiceOver | 主操作可达、焦点返回、抽屉不困住内容 | browser/device/G1 |
| T33 | 同步同条资料两次且Obsidian本地已改 | 不新增重复文件、不覆盖个人编辑；冲突可见 | integration/G1 |
| T34 | 选私人资料生成PA草稿，点击任务两次 | 引用可追溯，无越权，无自动外发；单任务 | E2E/eval/G3 |
| T35 | worker新旧payload版本并存、Web回滚 | 旧worker不消费不支持任务；新数据仍可读导出 | staging/G2 |

## 3. 三平台完整获取验收

执行 [X01～X06](channel-feasibility.md)；每次分享记录 `attempt_id/channel/device/app_version/capture_steps/body_coverage/media_coverage/latency/failure_reason`。分享后再粘贴正文/另传音频的案例算自动获取失败，不能从分母删除。

正文完整性：以人工标注的源正文block为参照，标题/作者/来源/结尾、核心段落无遗漏；正常样本正文block覆盖建议≥98%，不允许核心结论缺失。图片型内容要求正文图片数量和顺序一致，加载失败明确partial。单集音频时长与源一致；转写片段时间覆盖建议≥99%、无无解释的长空洞；ASR文字准确性单独抽样，不把完整coverage当语义准确。

每渠道30正常+10边界样本只是启动证据。正常至少29/30自动完整、0虚假complete；边界全部正确报告状态。随后连续7天本人分享全量日志、至少每渠道20次自然使用；样本不足写不足，不补造数据。体验是否“只需一次分享”由真机录像步骤核查，不能用服务器curl替代。

渠道故障与通用产品稳定性分别报告：微信可发布不代表小红书可发布；原型展示音频不代表真实ASR已验收。

## 4. 文章规则与“越用越懂我”的效果验证

既有20个Skill测试用于包兼容；不再宣称20/20证明质量准确。黄金集首批建议120篇（六领域各20，注明重建词表）、另40篇挑战样本（关键词填充、短消息、标题快讯、Markdown/中文标题、时间戳、英文、部分正文），保存原文hash、来源授权、用户读后值与理由。金融和其余领域分别报告，不用一个平均掩盖差异。

指标：

- 规则达标文中本人读后≥75的比例：分母仅有真实读后反馈的达标文，同时报告反馈覆盖率和样本数。
- 高价值漏选：从全部收藏中抽查的本人≥75但未入队比例；抽查是研究活动，默认不自动打扰用户。
- 每周“值得读”的文章数与主观筛选耗时：本人记录，不用停留时长推算节省注意力。
- 旧藏被本人确认用于笔记/讨论/任务的次数；仅系统检索不算使用。
- 收藏成功率、自动全文率、无效评分率、读后评分覆盖率分别展示，热力图不是掌握度。

第一阶段不训练模型，先记录反馈与本人可改门槛。M4后提出具体策略调整，用户同意才启用；影子排序按近重复簇和时间分割，保留默认顺序对照。只有实际减少无价值阅读且未明显漏掉高值文，才扩大个性化范围。无统计把握时展示原始数量和分歧，不硬设“提升20%”。

## 5. 性能与恢复目标（待基线测量）

建议owner alpha目标：metadata receipt p95≤2秒（不含全文提取）；10k收藏列表p95≤800ms服务端；确定性评分p95≤1秒/100KB；公开普通网页完整处理p95≤60秒。音频单列时长比目标，先测provider真实速度，不能承诺2小时音频一分钟完成。记录网络、region、正文大小及样本量。

可靠性初值：durable收据无已知丢失；任务在worker恢复后2个调度周期内开始恢复；超时任务能进入retry/dead而非无限running；异常来源暂停可恢复。owner阶段不承诺24×7SLA；外部邀请前补常驻worker、监控、备份恢复演练和费用上限。

## 6. 现有命令与新增测试入口

现有可用脚本（本轮不因写设计重跑全仓）：`npm ci`、`npm run test:shared`、`npm run test:web`、`npm run test:clipper`、`npm run test:safari-clipper`、`npm run ci:all`、`npm run build --workspace human-calendar`、`npm run verify:safari-bundle`。以根package.json与CI为准，保留Node22与Python测试环境。

拟新增脚本 `test:knowledge-db`、`test:knowledge-worker`、`test:knowledge-e2e`、`eval:article-ranking` 在对应任务中创建，**当前不能直接运行**。DB集成必须使用显式测试环境，不默认加载生产env；PR中附证据位置和fixture hash。

GitHub当前monorepo-health有governance/shared/full suite，未见专门production build和浏览器矩阵步骤；实施时增加build、DB集成与关键E2E作required checks，再变更发布策略。不要用描述性测试断言“源码包含某字符串”替代真实事务或权限测试。

## 7. 删除重放与兼容桥补充用例

T36：彻底删除递增capture_epoch后，晚到的旧epoch event不得创建实体；UI保留其他未同步项并请求核查，不自动改epoch；新用户主动收藏可创建新事件。旧token/旧客户端未升级时删除防重放门必须失败。

T37：JSON字段顺序/trace变化hash不变；正文、意图、捕获日期等语义变化仍409，不静默转duplicate。

T38：旧/新capture路径交替保存同URL各100次、规范化版本升级后重存，只有一个解析实体；旧字段兼容，新增字段可存在，不要求完整响应逐字节相同。

T39：提取worker长时间离线，物化等待到期写链接笔记；稍后正文到达幂等更新；旧消费者不支持占位时异步flag不得启用。

这些补充纳入P09/P11/P13/P25/P26/P37的G1/G2契约回归。

T40：同平台同文章不同短链/临时参数；receipt先pending_resolution不计数，worker解析stable ID后只有一个实体/首次事件。新实体有笔记时不得覆盖，冲突明确可见。

T41：ingest与erase并发争同一账户锁、批量erase与重复erase；旧epoch不得在erase之后提交，单operation只增一次epoch。

T42：升级微信中继用可信源消息ID/原始时间/event UUID/冻结epoch重试；删除后迟到旧投递不能拿新epoch复活，旧未升级中继存在时强删除门不能通过。

T43：worker离线2小时后恢复，任务可继续但原文本分享记录latency失败；音频deadline单列，迟到成功不从失败分母消失。

T44：手机分享录像无第二次前台操作；receiver_type/payload_kinds/OS版本明确；页面要求用户补正文时该次渠道自动获取判失败。

T45：旧contract_version缺省字段的hash定义随版本固定；SDK升级后旧outbox重放仍匹配原receipt，不重新用新版默认值计算。

以上追加用例由P02/P03～P05/P09/P12/P26/P29/P37承担。完整矩阵现为45项；G3仅T31/T34，其他按对应切片G1/GX/G2执行。
