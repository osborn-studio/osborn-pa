# 执行规则

用户已要求以osstack管理整个开发/测试/验证/部署任务，并使用Claude CLI Opus5.5审计。此目录是专属控制工作区，不使用PA根目录的其他任务。

## 真实能力与边界

osstack负责Discover→Execute→Verify→State、成功任务归档、执行日志。当前安装版未核实原生跨仓DAG/生产凭据门，因此BACKLOG中的依赖是排程数据，不冒称由osstack自动强制。

当前可执行命令只接受单个匹配task ID的控制任务：只读baseline及工具禁用的Opus审计。它们不能写生产或执行业务迁移。未来开发批次需要在对应仓库的隔离工作树建立自己的queue/execute/verify命令，并固定命令、SHA、范围和验收；禁止把自然语言prompt直接作为shell命令。不同命令的任务不能共用一条无分派的`--execute`。

BACKLOG含完整12包61子任务，不等于61项已放入无人值守队列。只将依赖已满足的一个具体批次enqueue，执行完检查STATE及业务证据，再推进下一批。failed/escalated/unknown保留，修正后以新attempt ID关联旧证据重试；不能把state清空伪造成功。

## 完成判定

- osstack success：仅代表这一条命令和verifier成功。
- development完成：实际改动SHA、scope、代码审查。
- local_tests完成：命令、退出码、统计、关键skip=0；不能用测试存在代替运行。
- opus_audit完成：实际`claude-opus-5-5`回执、输入hash、原文、裁决。审计产出成功不等于意见全部关闭；未处置问题阻塞相应门。
- ci完成：目标SHA对应CI链接及结果，不自动push。
- staging完成：隔离真实服务/数据库/浏览器与故障矩阵回执。
- release_preflight完成：本组件适用备份/恢复、权限、唯一发布执行点、自动迁移收口、版本兼容和可回退版本，所有unknown不得当true。
- deployment完成：实际deployment/runtime/schema/flag回执；禁用态与启用态分开。
- owner_acceptance完成：真实用户行为及观察期；代理合成操作不得冒充真人。

不适用阶段须写理由及审查记录（例如纯文档无业务部署），不能只写N/A。12包accepted后仍observing的长期效果必须单列，不能宣称所有收益验证完成。

## 依赖与发布门

D1→D2→I1a；I1.9 PA撤权producer→I1.10 Alpha consumer兼容→I1生产验收。I1b需D4恢复及独立checkpoint资源。I2离线parser可先做，真实启用需I1b、行情来源/许可和D3证据。F1只受自身账本/恢复门约束，不等Alpha。F2/I3合成开发无循环依赖；真实对照需对应标签/授权。F3最后，不阻塞一期。

生产发布串行、唯一持凭据执行点、迁移PR合并前核自动执行路径。当前控制脚本没有发布命令；发布步骤后续按runbook在合格执行点注册，不凭某条loop success自动启用服务。

## 数据、模型、成本及停止

Claude只能接工程代码、脱敏日志和合成样例；不读.env、私人文章、备份或token。固定模型，无静默降级。工具禁用，不能操作仓库。模型费用以Claude回执为准：shell executor不会自动上报adapter token/cost，osstack成本0不代表模型免费；不将`--max-cost-usd`冒称此模式的费用硬上限。

每批有限cycle、max-iter=1；不启动后台无限daemon，不持续探测Supabase。外部故障保留unknown并转独立工作。模型失败不得用旧响应补过；新审计使用唯一目录，输入/hash/实际模型均需验证。

每个工作包完成后聚合代码/测试/文档再push，保留正常CI，不skip-ci。当前只读核验不需要业务测试或重新部署。

## 审计后加固

Claude调用必须空临时cwd、safe-mode、空setting-sources、strict-mcp-config与空servers、no-session-persistence/no-chrome、明确system prompt、禁用skills和全部工具。stream-json启动记录必须tools=[]、mcp_servers=[]、无tool_use/hook事件；实际模型集合仅Opus5.5且正常完成。不能只凭--tools参数宣称隔离。

任务context必须带与task ID相同的attempt_id。执行第一步覆盖状态为running，结果与task文件hash绑定；旧产物不得补过新attempt。失败任务移到failed/<attempt>/保留，后继attempt引用旧ID，不删除失败证据。

BACKLOG未细化到单仓/具体依赖的任务标requires_batch_refinement，不能自动enqueue。I1.9不继承整个I1的数据库开发前置；I2离线解析独立。管理审计只有经逐条处置且无未处理高/中阻断意见才能closed；脚本验证仅置artifact_verified，后续人为裁决文件另存，业务阶段保持原状态。

## v3收口范围

本控制入口只管理只读基线/模型审计，明确拒绝业务phase从not_started推进。全部61子任务必须细化后注册独立批次；release_only永远不进入本控制入口。BACKLOG的依赖是参考，不是自动DAG，子任务独立性优先。未来业务验证器另审，不虚构已经实现。

每次task ID/attempt ID唯一；context绑定operation及固定commands。证据目录原子创建且不可复用，失败状态存该目录；新attempt显式supersedes旧ID。失败队列移到failed/由当前操作者负责，动作留回执，不删除；成功由osstack归档。

CLI验证只证明未暴露已知工具/MCP/skills/用户插件且未发生工具调用，不承诺账户级身份元数据绝不注入。内置agents-md/telemetry插件记录在回执；空cwd与自定义system prompt限制项目上下文。账户元数据不复述到公开报告。

计划旧两轮审计的额外上下文隔离unknown，不可用作任何业务包代码审计结项。GitHub基线仅验证HEAD，不验证CI或线上健康；历史CI结论来源仍为前次基线报告。新业务批次必须重核其实际SHA/CI。
