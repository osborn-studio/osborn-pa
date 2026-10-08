# 新规范库的语义检索：Reader 合并与简报改造（闭环 Top 10 第 7 项，PR B）

2026-10-07。叠加在 PR A（#104，颗粒与向量任务）之上。owner 决定：语义检索合并进 Reader 搜索；简报保留状态来源，补 Brain 结论与正文。

## Reader 搜索（`/api/knowledge-list?q=`）

- 关键词结果（#100 的 `knowledge_search`，标题 > 可见 Brain 分析 > 正文）在前；其后追加**语义相关**文章。
- 新的 service-only 只读 RPC **`knowledge_semantic_search(p_user, p_embedding, p_limit, p_max_distance, p_filters, p_exclude)`**（迁移 `20261008120000`）：
  只检索 **Reader 实际展示当前修订** 的文章（单一在用条目、哈希完整、导入行未被编辑；无导入记录的捕获仅在机器分析开启时），避免片段出现打开文章后已不存在的文字；每篇取最近的一条颗粒作片段；余弦距离 ≤ 0.6；**Reader 过滤（归档、状态、文件夹、标签、生命周期）与关键词命中排除在截断前生效**（与 `knowledge_search` 同一语义）；最多 30 篇。
- 查询向量（OpenAI 3-small，经设置层记录用量）与数据库读取共用一个 6 秒期限；任何失败 → 仅关键词结果。标签显示“命中：语义相关”。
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
- **缓存再验证**：晨间简报缓存 18 小时，同时存下所用 Brain 摘要的指纹；命中缓存时重新取来源比对（来源读取有 5 秒期限，超时即按旧字段回落），分析被撤销、钉住变化或关闭机器分析即重新生成；指纹不出现在响应中。

## 测试

- DB（`test-knowledge-search-db.mjs` 扩展）：可见分析返回、撤销/源变化/未发布/钉住变化均隐藏、关闭机器分析时不返回且正文按旧 Reader、
  编辑过的导入行返回旧表正文、未绑定的捕获无正文、他人数据不返回、600 字截断、输入校验、仅 service_role、回滚。变异检查：去掉 pins 比较、去掉机器开关均被捕获。
- DB（`test-knowledge-grain-jobs-db.mjs` 扩展）：语义 RPC 的距离、每篇一条最近片段、编辑过的导入行/关闭机器分析时的捕获/未绑定文章均不检索、排除与过滤在截断前、旧修订不可检索、输入校验、仅 service_role、回滚。
- 单元：`semanticHits`（嵌入、RPC 参数含过滤与排除、共用期限、失败为空、错误上抛）；路由接线与失败回落；Reader 标签；简报使用来源与回落；缓存在分析可见性变化时重新生成。
