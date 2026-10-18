# osstack控制工作区审计处置

实际调用三次Claude CLI Opus5.5；不是业务代码验收。当前脚本仅能执行基线/审计，业务批次按方案另注册，不宣称自动跨仓DAG/自动部署已实现。

## 三轮结果

1. v1指出CLI可能加载额外上下文，标记隔离不合格；保留旧证据，不作为严格隔离审计。
2. v2以空cwd、安全模式、严格空MCP运行；工具/MCP/skills为空。发现排程语义、attempt、状态与输入绑定问题，已修订。
3. [v3原文](evidence/kc-control-opus-audit-v3/review.md)确认可用于只读管理；指出子任务状态检查B1。已补子任务state/evidence、gate、production_status和execution_nodes检查，增加5项测试，共15项通过；这是Codex修复与测试，**未做第四轮模型复审**。

[v3模型与隔离回执](evidence/kc-control-opus-audit-v3/verification.json)；[当前进展](PROGRESS.json)；[osstack执行状态](STATE.md)。

## 逐类裁决

| 发现 | 处理 |
|---|---|
| CLI工具/上下文隔离 | 空临时cwd、safe-mode、空setting-sources、strict空MCP、禁skills/tools、无session持久化；stream核已知工具/MCP/skills/插件及调用。账户级身份可能注入，明确不承诺完全无隐藏上下文。 |
| 旧证据/attempt重用 | task context绑定operation/commands；原子创建唯一attempt目录；supersedes记录；新任务不能使用旧回执。 |
| assert假绿 | 全部安全判断使用显式异常；在python -O下执行15项测试。 |
| 多模型/错误响应 | 只接受精确Opus5.5模型集合、正常结果；response及review与原始stream比对。 |
| 依赖/发布误调度 | 61子任务均须批次细化；生产类release_only，当前入口不注册任何发布命令。生产门结构化为unknown+evidence，不由loop success推进。 |
| 状态假绿B1 | 包、phase、子任务、gate、production和execution-node状态检查；accepted子任务/通过gate/假上线/未知node负例均失败。 |
| 输入TOCTOU/过期 | 单次字节快照生成prompt和hash；与基线/current逐项比较；一小时控制审计时效；最终计划manifest实际比对。 |
| “不可变”证据过强 | 改为按attempt隔离。文件仍在可写本地盘，不冒称WORM；新attempt不能覆盖旧目录。 |
| 旧计划审计范围 | 补充隔离unknown说明，不可拿计划审计替代任何业务代码审计；CI历史不冒称本次重验。 |
| D1溯源 | osstack只读定位并核Git blob/SHA256，尚不证明生产SQL等价；D1.2与schema回放未完成。 |

## 后续门

开发批次必须绑定单仓/工作树/SHA/范围/命令/验收；新业务代码需独立Opus审计和相关测试。部署需在合格唯一发布执行点注册执行，既有授权内推进；新资源/数据边界与真人行为按方案处理。

BACKLOG为方案和审计输入快照，其中control_tasks字段是登记当时状态；实时控制状态以STATE、PROGRESS和本处置为准。业务phase仍未开始，不能因D1只读溯源成功将D1包标完成。
