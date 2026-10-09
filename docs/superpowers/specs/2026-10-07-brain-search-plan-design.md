# 检索与每日计划用上 Brain 分析（闭环 Top 10 第 5 项）

2026-10-07。owner 决定：
1. **在 PA 做**（PA 是规范层权威，已有正文与分析结果）；Brain 云端继续只做分析，不新增“云端复制”用途授权。
2. **每日计划先只展示 Brain 结论，不改排序**：现有推荐策略 v1 明确不把 PA 机器分析当作可信质量输入
   （`adaptPaMachineV1Quality()` 返回 unknown）；让评分参与排序需要新策略版本与来源登记，另作一项。

## 现状

- Brain 云端保存了所有分析过的正文快照，但每个任务结束即关闭本地访问（`processor.ts` `access(false)`），
  其检索与阅读计划因此为空；阅读计划只读本机 IMA 收件箱，云端没有。
- PA `/api/knowledge-list` 的 `q` 只匹配标题（`ilike title`）。
- PA 每日阅读计划（`/api/brain-reading`，最新 100 篇有正文的修订）`quality:null`；生产尚未开启（`BRAIN_READING_ENABLED` 未设，属第 8 项）。
- Reader 列表已有 Brain 徽章（`brain_machine_article_status`：状态、结论、8 个维度值，仅在 `load` 会显示时）。

## 设计

### A. `public.knowledge_search(p_user, p_query, p_limit, p_filters, p_machine)`（迁移 `20261007140000_knowledge_search`，service-only，只读）

- 输入：去首尾空白后 1–200 字符；`p_limit` 1–200。按字面子串匹配（`ILIKE`，转义 `\ % _`，大小写不敏感，适合中文）。
- 范围：该用户的 `saved_urls`（不区分归档，交给调用方过滤）。命中字段与权重：
  - `title`（3）：`saved_urls.title`；
  - `analysis`（2）：该文章**最新**机器任务为 `published`、未撤销、且 `brain_machine_private.source()` 有效且 pins 与任务一致
    （与 `load`/徽章同一可见性规则）时，结果的 `summary` 或任一 `topics`；
  - `body`（1）：`saved_urls.summary`，或 **Reader 实际显示的正文**（`reader_source` 规则：绑定的当前修订；
    否则导入行的旧表正文；否则无正文）。
- `p_filters`：Reader 列表过滤（status 归档/未读/已读/收藏、folder、tag、corpus_state、action_state），**在截断前**应用。
- `p_machine`（= `BRAIN_MACHINE_ENABLED=owner`）：关闭时不检索分析，正文按旧 Reader 取 `saved_urls.content`。
- 取与 `brain_machine_access` 相同的账户锁后再读任务（并发撤销不会露出已撤回的分析）。
- 返回 `[{saved_id, rank, fields, snippet}]`，按（最高权重、命中字段数、`created_at`）降序；`snippet` 为纯文本，
  取正文或分析摘要中首个命中位置前后约 60 字（不返回分析的其他内容）。

### B. `/api/knowledge-list?q=`

- 已登录用户且迁移可用：先调用 `knowledge_search` 得到排序后的 id（≤200），再用现有过滤条件（归档、标签、文件夹、状态、工作区）
  限定在这些 id 内，保持排序分页；返回行附带 `search: {fields, snippet}`。计数为过滤后的命中数。
- 迁移缺失（`PGRST202`/`42883` 指向该函数）、无服务端凭据或工作区视图：保持原标题匹配。其他错误不吞；RPC 有 8 秒超时。

### C. 每日计划展示 Brain 结论

- `/api/brain-reading` 的 `plan` 响应：对 `plan.selected` 的 `saved_id` 调用 `brain_machine_article_status`，给每篇附加
  `brain: {state, conclusion, values}`（仅响应，不写入计划、不影响排序与计划哈希）；失败时省略，不影响计划。
- `BrainReadingToday` 每篇显示与 Reader 徽章一致的结论标签。

### D. 不在本项

Brain 评分参与排序（新策略版本）、开启每日计划（第 8 项）、语义/向量检索（第 7 项）、Brain 控制台检索/计划的改造。

## 测试

- DB：标题/分析/正文命中与权重排序；分析仅在可见时可搜（撤销、过期未领取、源变化、被他任务取代均不可搜）；
  转义 `%`/`_`；归属隔离；输入校验；仅 service_role；回滚。
- 单元：knowledge-list 搜索路径（排序分页、过滤交集、附带 snippet、迁移缺失回退标题匹配、错误 503）；
  brain-reading 计划附加 `brain` 字段（失败省略、不改计划）；UI 渲染结论。
