# 04 发布、停止、回退与恢复操作方案

这是一份未来执行runbook，不是已执行回执。现有运行授权需在具体发布范围核对；本次写方案不自动购买资源、不自动开启个人模型处理。

## 1. 统一发布准备

### R0：锁定版本与负责人

- 从各仓最新main建干净工作树，不改用户未提交文件；固定需要变更的仓库SHA，未变更仓库固定消费artifact。
- 含migration的PR合并前，自动生产迁移状态必须已知且已停用/已收敛受保护发布入口；unknown禁止合并，不能等发布窗口再核。
- 创建release ID和每环境唯一负责人；记录候选、正式当前deployment、schema历史digest、worker release、非敏感flag差异、rollback target。
- PA现有flock只同机同账号有效。其他主机须走同一负责人/发布登记；没有全局排他时禁止并行生产变更。不要把旧HOLD文件状态当线上实况；以当前发布记录及guard核验。
- 一次只处理一个schema/环境变更；CI验证发布的是同一SHA，不能merge后拿别的worktree内容部署。

### R1：恢复保障

- PA用现有加密备份/恢复/pinned executor链；真实内容仅在已授权本地加密备份和隔离恢复范围，不送外部模型。
- schema-only风险分析和合成演练提前完成；最终bundle稳定后做一次新备份，避免每个任务重复备份。
- PA执行器保留一小时freshness限制；如果最终演练超过有效期，重新安排窗口和新备份，不放宽时间门。
- Alpha备份必须覆盖本次实际触及的全部schema及migration history，并包含外部anchor checkpoint的独立快照引用。Brain备份包含配置引用、预算账本、runtime数据与release定位，独立删除账本不随之回滚。
- 备份失败→停止该环境发布，不反复重试；转去本地工作。把错误类别和下一次条件写清楚。

### R2：候选与生产数据库兼容

- 迁移放行依据包含同大版本平台权限/扩展环境预演，轻量superuser harness单独通过不足。
- 独立staging/合成数据先验证。连接生产DB的preview本身有读写风险，不能把“未绑定正式域名”当隔离；此阶段preview不指生产库。
- 迁移采用expand/additive顺序：新schema先兼容旧应用，随后候选应用，最后启用新入口。新增权限尽量收紧；明确旧部署是否仍可工作。
- D1补回历史文件若remote已有该版本，仅校验不重执行。任何checksum/DDL等价疑点停止migration；不得repair历史仅为CLI不报错。
- 执行前plan/dry-run列出精确文件、hash、对象、role影响、锁/预期时间和失败点。用事务与适当lock_timeout；会阻塞业务的索引/DDL另做在线策略，不临时执行VACUUM FULL。

## 2. PA每日行动发布

1. 核新候选源码/实际bundle、OWNER配置和独立账本证书/namespace/generation/保留与恢复证据。
2. 每日推荐、行动和自动准备先关；保留现有IMA自动分析与Reader既有行为。独立记录四类开关，禁止一键全开。
3. 匿名401/跨站拒绝/非法集成token拒绝；真实owner受控访问可读，状态不能由SSO的HTML200冒充API成功。
4. 若本期确有迁移，按R1/R2执行；如果最终历史已包含所需migration，不重复应用。
5. 内部owner canary先启推荐与每日行动，手动调用一次daily路径；确认链路和清除恢复正常后再启daily automation。
6. 观察至少3自然日，用户实际完成一个行动并记录结果。无法取得真人输入只标awaiting_owner，不伪造，继续Alpha/测试工作。
7. 验收后更新状态/回执；不得因本包开启Sidebar或改变原用户布局偏好。

停止条件：跨owner、清除后数据复活、重复任务、账本身份/代际冲突、持续未知提交不可对账。先关闭自动任务/新写入入口，保留state/clear恢复通路和outbox，调查后恢复。不可删除浏览器队列“清掉错误”。

## 3. Alpha云端S4/S6发布

1. D1/D2通过，I1 ADR明确endpoint、TLS、roles、origin、runner存储、独立checkpoint和恢复边界。
2. 运行账号由管理员一次配置；只赋最小role，运行期不持管理员密码。预检从实际运行环境验证RLS/claim reset/TLS和连接上限。
3. 先部署anchor runner为paused，验证持久卷/可恢复性及旧generation拒绝；S4/S6 API默认关闭。
4. 在staging合成owner跑完整导入/决定/锚定/评价/Replay，并注入V09–V14。新runner输出不得被当真实收益样本。
5. 生产正式schema兼容后部署禁用态应用，核默认旧Research OS可用；初始化可信manifest/checkpoint不得从不可信包推断owner。
6. 指定owner启S4，保持真实行情关；receiver只处理明确授权的候选包，manual trusted binding由服务端持有。
7. 确认pending→anchored的耐久链后再启S6合成/允许范围；模型REL仍不因而启用。
8. I2身份/行情证据门通过后才单独启real market；用户确认新观察，等待真实窗口。

停止条件：锚定不一致、来源授权错误、local cookie被接受、连接串池污染、错代际、缺外部receipt还执行评价。停止新决定/评价，保存事件和pending，老研究只读路径尽可能保留。

## 4. Brain/模型运行版本发布

- 先核云端实际release与PR56/57差异，不把main合并等同部署。
- 模型输出校验改动先跑合成破坏样本和原有golden；避免将容错变成接受任意来源hash。
- 发布前停止新领取，保留反馈ACK与既有任务对账；有在途调用时记录dispatch IDs，不kill后假定无费用。
- 新release先paused，配置哈希与旧版本比较；启动预算对账锁如触发，依据调用/账单证据核定未知成本，不改budget ID清零。
- 受控恢复领取仅在原授权范围，优先观察自然新文章；历史失败重跑需要明确范围和预算。
- 验收读取/反馈/ACK后记录release、模型identity、tariff、分母/失败分类；不要发布私人材料或原始usage凭据。

## 5. 回退不是恢复旧数据库

| 类型 | 首选动作 | 不能做 |
|---|---|---|
| UI/API回归 | 关闭新flag，回到已证明兼容当前schema的旧deployment | 盲回退到不认识新epoch/协议的任意版本 |
| worker回归 | 停新领取、完成或对账在途、回滚兼容release | 重发所有未知dispatch |
| additive migration已生效 | 保留schema，前向修复或回应用 | 直接down删除新用户数据 |
| 数据损坏确需恢复 | 暂停写入、独立账本/receipt先核、推进generation、恢复数据、恢复后对账 | DB/ledger/预算一起回旧快照后自动开机 |
| anchor integrity失败 | 隔离owner链、保留两侧证据、独立checkpoint核验 | 截断文件/改hash/将pending手工改anchored |
| 模型预算问题 | 停新调用、核usage与unknown、明确恢复额度 | 未知金额填0或换budget id重置 |

## 6. Go / No-Go清单

按组件裁剪：PA不依赖Alpha anchor，Brain独立修复不依赖Alpha行情。每项写适用范围；不适用必须说明，不能以此绕过自身删除/预算/恢复门。生产自动部署、迁移与发布凭据的唯一执行点先按06核实。

必须全部为真：代码SHA与CI对应；关键真库0跳过；schema历史和bundle一致；新备份及恢复证明有效；owner/角色/证书/原文权限有效；独立账本和anchor恢复域证据完整；可用回退版本已验；发布排他有效；旧writer已fence；有明确停止条件和责任人。

不需要为每个本地步骤再问用户。需要用户的只有尚未授权资源/数据/模型范围以及真人判断本身；将请求收敛到具体缺口，附可审阅材料。等待期间按05继续独立任务。

## 7. 运行观察与发布结束

- 变更后一次有界smoke，随后依赖既有日志/计划检查；不每分钟主动查询生产。
- 推荐观察24h基础稳定，F1三自然日，F2标签随真实使用收集，I2按5/20/60交易会话。
- 每个包输出deployed_at、source/runtime/schema/flags digest、实际验收结果和remaining。没有正式域名/运行回执就不能说上线。
- 清理仅本任务创建的临时库/容器/测试部署；不要回收他人worktree或现用服务。
