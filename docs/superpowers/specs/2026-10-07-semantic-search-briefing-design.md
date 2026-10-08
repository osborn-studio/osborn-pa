# 新规范库的语义检索：Reader 合并与简报改造（闭环 Top 10 第 7 项，PR B）

2026-10-07。叠加在 PR A（#104，颗粒与向量任务）之上。owner 决定：语义检索合并进 Reader 搜索；简报保留状态来源，补 Brain 结论与正文。

## Reader 搜索（`/api/knowledge-list?q=`）

- 关键词结果（#100 的 `knowledge_search`，标题 > 可见 Brain 分析 > 正文）在前；其后追加**语义相关**文章：
  查询向量（OpenAI 3-small，经设置层记录用量，5 秒超时）→ `search_grains_vector`（仅当前修订、未移除文章的颗粒，取 60 条）→
  余弦距离 ≤ 0.6、每篇取最近的一条颗粒作片段、最多 30 篇、排除已被关键词命中的文章。
- Reader 现有过滤（归档、状态、文件夹、标签、生命周期）对两类结果同样生效；标签显示“命中：语义相关”。
- 任何向量或检索失败 → 仅关键词结果（不影响列表）。
- 距离阈值 0.6 为初值：颗粒回填后按真实查询校准。

## MCP 检索（`/api/knowledge/search`）

- 不改代码：默认 hybrid（词法 + 向量 RRF），PR A 提供 OpenAI 向量与修订过滤后即包含语义结果。

## 简报（`/api/knowledge-briefing`）

- 候选与已读/未读、标签仍来自 `saved_urls`（围栏下与 content_item 一一对应），文章 id 与前端不变。
- 新的 service-only 只读 RPC **`knowledge_briefing_sources(p_user, p_saved[], p_machine)`**（迁移 `20261008110000`，≤50 篇）：
  - `analysis_summary` / `conclusion`：Brain 分析，仅在 `load` 与徽章会显示时（与 `knowledge_search` 同一可见性规则），且仅当 `BRAIN_MACHINE_ENABLED=owner`；
  - `body_excerpt`：Reader 实际展示的正文前 600 字（空白折叠）。
- 晨间播报的 LLM 输入：Brain 摘要优先，否则正文开头，否则旧 summary；没有 LLM 播报时的 `brief` 依次回落到 Brain 摘要、旧 digest、旧 summary、正文开头。
- RPC 不可用时保持原行为。

## 测试

- DB（`test-knowledge-search-db.mjs` 扩展）：可见分析返回、撤销/源变化/未发布/钉住变化均隐藏、关闭机器分析时不返回且正文按旧 Reader、
  编辑过的导入行返回旧表正文、未绑定的捕获无正文、他人数据不返回、600 字截断、输入校验、仅 service_role、回滚。变异检查：去掉 pins 比较、去掉机器开关均被捕获。
- 单元：`semanticHits`（嵌入、距离过滤、每篇一条、排除关键词命中、上限、失败为空、错误上抛）；路由接线与失败回落；Reader 标签；简报使用来源与回落。
