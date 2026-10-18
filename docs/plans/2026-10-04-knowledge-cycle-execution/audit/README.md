# Claude CLI Opus 5.5 审计与裁决

本轮审计对象是执行方案及提供的代码摘录，不是已实现代码的上线认证。外部审计只接收工程方案、源码与合成测试要求，无私人文章、数据库备份或凭据。CLI使用`--disable-slash-commands --tools ''`，不能操作仓库或访问生产。

## 原始证据

| 轮次 | 输入与哈希 | 原文 | 调用回执 |
|---|---|---|---|
| 1 | [完整输入](round1-input.txt)、[manifest](round1-input-manifest.json) | [Opus第一轮](opus-round1.md) | [实际模型/用量](round1-receipt.json) |
| 2 | [完整输入](round2-input.txt)、[manifest](round2-input-manifest.json) | [Opus第二轮](opus-round2.md) | [实际模型/用量](round2-receipt.json) |

第一轮实际返回`modelUsage.claude-opus-5-5`，`is_error=false`。提出1项P0、9项P1、2项P2；这些是计划审查的风险分级，不表示全部问题都已在生产复现。第一轮结论为有条件可开始开发，不能作为上线批准。

## Codex逐条裁决（与原文分开）

| # | 首轮意见 | 裁决与修订 |
|---|---|---|
| 1 | claim身份、preview凭据、表owner | 采纳；06B补环境和可继承角色检查。明确应用allowlist不能防已泄露DB凭据，避免虚假第二道边界。 |
| 2 | 自动部署/迁移绕过窗口 | 采纳；06A/C盘点集成，迁移单一执行点，自动应用发布须证明默认关闭和兼容。 |
| 3 | 第三方CLI不识别fencing | 采纳问题，不强制Actions方案；06C推荐唯一持凭据主机和统一队列，跨仓同项目同队列。保留本地私人备份边界。 |
| 4 | 提前核schema与history来源 | 采纳；06A限量早期盘点，最终digest复核。修正“statements就是精确原文件”过强结论：SQL证据不等于字节来源。 |
| 5 | 真库harness与平台不等价 | 采纳；06A匹配大版本与平台权限/扩展层，不把非superuser+CREATEROLE当完整Supabase模拟。 |
| 6 | 锁内全历史IO可能活锁 | 采纳；02和06D拆校验/短事务，增加存储尾部CAS、围栏、watchdog和容量档位。具体性能为待实测门。 |
| 7 | runner冒充owner、权限过大 | 采纳；06D独立机器角色与限定函数、agent来源、Decision/Observation拒绝测试。 |
| 8 | 恢复域/身份不具体 | 采纳风险；06A/D盘点共享项目、逻辑恢复、外部代际和检查点。实际存储位置由I1 ADR冻结，未选定不得生产。 |
| 9 | PA→Alpha撤权传播缺失 | 采纳；06E新增feed/inbox协议与V25/V26，明确60秒候选窗口和失联拒绝，不假称跨库即时原子撤权。 |
| 10 | provider/available_at/效用混淆 | 采纳；06F provider ADR、保守可用时点、自证标记、n=1仅管线验收。 |
| 11 | 备份删除与小样本不可证 | 采纳；01/06F明确恢复重放与保留边界，n<20不宣称稳定p95，观察期逐项报分母。 |
| 12 | 范围/估计、建议放松checkpoint | 部分采纳；D6 schema延后、F3单独最后交付、工期增加风险预留。**不采纳放松共同回滚检测**；保持I1生产门，独立工作不受阻。 |

位置：[06补强规格](../06-audit-resolution-design.md)。文档修订完成不等于代码缺陷修复，测试和部署证据必须在后续工作包生成。

## 第二轮及最终处置

实际模型再次为`claude-opus-5-5`，is_error=false。原文判首轮7项closed、5项partial、0项open，并提出5处具体执行缺口。closed仅指计划。

| 第二轮缺口 | 最终处置 |
|---|---|
| 迁移合并前自动执行闸门 | 已并入04 R0、05批次A；unknown不合并，受保护单入口可接受，不机械要求禁掉所有自动化。 |
| 撤权归属/宿主 | 01新增I1.9 PA、I1.10 Alpha，05依赖同步；06G明确独立常驻进程/机器角色。 |
| definer/FORCE RLS/actor | 06G给NOLOGIN函数角色、scope映射、session_user、限定policy和actor关联迁移形状；03 V13扩充。 |
| I1分期/资源决定 | 05一期与决策点、06G I1a禁用态/I1b生产；不采纳开放无锚定决定，也不直接改引擎窗口语义。 |
| 清单分裂 | 01追溯/D6延期、03 V09/V13/V25/V26及PG版本、04迁移预演已同步。 |

另采纳发布executor账号隔离、撤权窗口中已生成结果的补偿处理。没有采纳全历史验证改增量的可选优化，本期先验证容量及正确性。

最后这批文档修改为Codex处理，未请求第三轮模型复审；不能把它表述为“Opus最终全绿”。实施前仍需冻结I1 ADR的资源、实际schema兼容性与平台参数；这些明确属于后续工作，而非本轮已完成验证。

## 后续osstack接入发现：CLI隔离限制

在后续控制工作区审计中，发现`--tools ''`仅覆盖内置工具，不能单独保证CLI不加载MCP/记忆/项目上下文。本目录两轮调用仍是实际Opus5.5响应，但**额外上下文隔离未经证明**；此前“不能访问工具/仅收到提供材料”的强保证撤回，不能据此宣称严格盲审。后续调用改为空cwd、safe-mode、空setting-sources、strict空MCP，并用stream-json启动记录核实。详见[osstack任务入口](../osstack/README.md)。
