# 四仓知识循环：osstack任务入口

日期：2026-10-04（北京时间）。用户要求：使用osstack管理开发、测试、验证、部署上线，Claude CLI Opus5.5独立审计。

- [当前进展与下一步](PROGRESS.json)：实际已做/未做、审计边界。
- [审计原文与处置](AUDIT.md)。
- [工作包看板](BOARD.md)。
- [执行状态](STATE.md)：osstack生成；仅控制任务成功不是业务发布成功。
- [全量任务清单](BACKLOG.json)：12工作包、61子任务，各阶段独立状态。
- [执行规则](policy.md)：依赖、完成判定、数据和发布范围。
- [只读基线](evidence/kc-github-plan-baseline-v4/baseline.json)：四仓GitHub SHA及仍未知的生产项。
- [整体方案](../README.md)：12包的详细验收与恢复规格。

## 当前工作方式

1. 核对本包依赖和范围，准备隔离工作树；保留用户脏文件。
2. 将具体可执行批次通过`osstack loop enqueue`加入其专属队列，固定execute/verify及候选SHA。
3. 用有限cycle运行；测试按实际代码改动选取，关键真库测试不能跳过。
4. 通过工具禁用的Claude CLI `claude-opus-5-5`审计，保留prompt、hash、响应和逐条裁决。
5. 本地验证完成才聚合推送一次；CI对应同SHA。
6. 逐组件完成staging、发布preflight与串行发布，记录真实回执。
7. 真人验收/观察期未完成保持observing，不自动标accepted。

BACKLOG不由osstack自动理解为跨仓DAG。当前控制脚本只有只读核验/审计入口，开发和发布批次在满足依赖后分别注册；无后台无限循环。不能对61个自然语言任务使用同一条通用shell命令批量“完成”。

## 已运行命令的用途

```sh
osstack loop status --workspace /Volumes/AIMATE_WORK/Developer/CodeX/Osborn-PA/docs/plans/2026-10-04-knowledge-cycle-execution/osstack
```

第一条控制任务运行`python3 control.py collect`及`verify-baseline`，第二条运行`audit`及`verify-audit`。单队列匹配校验可防误将固定命令派给别的task。已归档任务不应无故重放；新执行需新attempt ID并绑定前次证据。

## 已知runtime限制

当前控制目录在已有脏仓库内；osstack自动生成的changed_files/diff_summary会列出祖先仓库的其他既有文件，**这些不代表本任务修改**。变更归属须用本任务manifest及真实diff核对；不会把整份工作区状态交给Claude。后续业务代码执行应使用隔离工作树。

shell调用Claude的费用保存在Claude JSON响应中，不能用osstack的adapter成本0声称免费。审计返回成功与审计意见关闭分开。模型错误/结果未知保留证据且停止该步，不改模型冒称成功。

本轮已执行：基线、三轮控制审计、15项控制测试、D1历史迁移只读追溯。下一步D1.2及D2。控制层最后B1修复已测试，未再次模型复审。没有常驻后台任务，没有业务部署/推送。
