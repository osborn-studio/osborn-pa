# 读前/读后标注与校准报告（闭环 Top 10 第 9 项，PR A）

2026-10-08。owner 决定（均为推荐项）：
1. 在 **PA Reader 每篇文章**记录读前判断与读后结果。
2. **盲标**：标注模式下，读前判断给出之前隐藏 Brain 结论。
3. **结果定义**：读后「有用」**或**「改变了看法」/「采取了行动」为正向；单纯「读过」、停留时长、沉默都不算。
4. **策略步骤**：20 篇后出校准报告，阈值/策略调整由 owner 手动决定；自动学习保持关闭（W4b 直接改写策略包的审计问题在 PR B 修）。

## 现状（生产，2026-10-08）

Brain 分析反馈 5 条（有帮助 4、帮助不大 1），已发布分析 112 篇；阅读循环事件 0；近 30 天已读 3 篇。
既有半成品互不相连：Reader 的 0–100 读前/读后价值分（读前无界面）、Brain 本地控制台的读前/读后标签（仅本机，不关联云分析）、
云分析反馈（存而不用）。没有任何地方比较 Brain 结论与 owner 的实际读后结果。

## 设计

### 迁移 `20261008130000_knowledge_reading_outcome`

- 表 `knowledge_reading_outcome`（主键 `(user_id, saved_id)`，外键 saved_urls 级联删除；RLS 开、应用角色无权限）：
  - `before_label`：`worth_reading` / `skim` / `skip`（值得读 / 略读 / 不读），**一经写入不可改**（保证盲标完整性）；`before_blind`（给出时 Brain 结论是否被隐藏）；
    `before_verdict`：给出时的 Brain 结论快照（`brain_machine_article_status` 同一可见性：state、conclusion、8 维值；无分析为 null）。
  - `after_label`：`useful` / `neutral` / `not_useful`（有用 / 一般 / 没用），`after_flags ⊆ {changed_view, action_taken}`，可修改（记 `after_at`）；`after_verdict` 快照。
- RPC `knowledge_reading_outcome(p_user, p_action, p_input)`（service-only）：`get`、`before`、`after`、`list`（报告用，最多 500 行，仅标签与快照，无标题正文）。
  文章须属于该用户；`before` 已存在时拒绝（`OUTCOME_BEFORE_IMMUTABLE`）。

### API `/api/knowledge-outcome`

会话鉴权 + 同源校验 + 有界 JSON（与 Reader 写接口同一模式）；`get` / `before` / `after` / `report`。

### Reader

- 文章顶部一行「读前判断」（未标时）与「读后结果」（三选一 + 两个可选标记），显示标注进度「x / 20 篇」。
- 「标注模式」开关（本机记忆）：开启时，列表不显示 Brain 结论徽章；文章在给出读前判断之前隐藏结论条与云分析区（含其反馈按钮）。
  读前判断提交时记录 `before_blind`。

### 校准报告 `/knowledge/outcomes`

纯函数 `outcome-report.js` 计算（仅基于已标注行）：
- 进度：读前、读后、成对（读前+读后）、其中盲标的数量，目标 20 篇成对盲标。
- Brain 结论（read / skim / verify / skip / 无分析，沿用 Reader 映射）× 读前判断 的一致矩阵。
- 每类 Brain 结论的正向结果率（正向/总数，附样本量）；owner 读前判断的正向结果率（自身分诊准确度）。
- 8 维：正向与非正向结果各自的均值与样本量。
- 样本少于 20 时明确标注「样本不足，不作结论」。不做自动调整。

## 不在本 PR

W4b 学习器修复（PR B）、把 Brain 本地控制台标签或云分析反馈并入、自动策略调整。

## 测试

- DB：读前不可改、盲标与快照写入（有分析/无分析）、读后可改与标记校验、归属隔离、输入校验、仅 service_role、回滚。
- 单元：报告纯函数（矩阵、正向率、维度均值、样本不足提示）；API 鉴权/同源/校验；Reader 标注行与标注模式隐藏结论。
