# 新规范库的语义检索：事实颗粒与向量生成（闭环 Top 10 第 7 项，PR A）

2026-10-07。owner 决定（均为推荐项）：
1. 向量：OpenAI `text-embedding-3-small`，`dimensions=1024`（沿用现有 `grain.embedding vector(1024)` 与 HNSW 索引），经 LLM 设置层记录用量与费用。
2. 生成：任务表 + Vercel 定时任务；存量回填 = 把现有文章入队。
3. 检索：合并进 Reader 搜索（PR B）。
4. 简报：保留状态来源，补 Brain 结论与正文（PR B）。

## 现状（生产只读，2026-10-07）

- `grain` 0 行、0 向量；1398 篇文章中 1345 篇有正文（IMA 1147、Telegram 75、Chrome 63、Safari 46 等）。
- 颗粒只在旧保存路径生成（`extractAndStoreGrains`）；IMA 导入、频道导入都不生成，也没有回填脚本。
- 向量代码直连 SiliconFlow（生产无该 key），绕过 LLM 设置层，无用量记录。

## 设计（已按 Codex 设计挑战修订）

### 迁移 `20261008100000_knowledge_grain_jobs`

- **`grain.revision_id`**：颗粒带上来源修订。检索 RPC（`search_grains`、`search_grains_vector`）只返回**当前修订、未移除文章**的颗粒——旧修订和已移除文章的颗粒不可检索。
- **`knowledge_grain_job`**（每篇一行）：`revision_id`、`state`（queued / leased / done / skipped / failed）、`attempts`（≤5）、租约、`next_run_at`、`error_code`、`grains`。
- **`knowledge_grain_attempt`**（只增不改）：每次领取一行（每次付费尝试）。**每日上限按尝试计**（含重试），在领取时用咨询锁串行化后原子预留，并发 worker 无法同时越过上限。
- **触发器**：`content_item` 插入或 `current_revision_id`/`removed_at` 变化时，若修订不同则重新排队并**重置尝试与退避、作废旧租约**；同一修订的移除/恢复不重排。
- **回填**：迁移内将现有有正文、未移除的文章入队。
- **领取扫描**：跳过（并标记失败）已移除或尝试耗尽的候选，继续扫描（上限 limit+100）直到领到 limit 篇；返回 `discarded`，worker 据此继续领取而非误判队列已空。
- **锁顺序**：处处先 `content_item` 再 job；领取只锁 job（`SKIP LOCKED`），不等待文章锁，不会与触发器死锁。
- **complete / fail**：先锁文章（`FOR SHARE`）再锁 job，校验租约令牌、未过期、未移除、仍为当前修订；complete 在同一事务内替换颗粒，`workspace_id` 取自已锁的文章；
  输入逐项校验（种类、1–600 字、引用 ≤600、恰好 1024 个数字的向量、1–24 条、无多余字段）。fail 退避 5/30/120/480 分钟，第 5 次失败为最终。
- **权限**：所有函数显式撤销 PUBLIC/anon/authenticated；仅 claim/complete/fail 授予 service_role；私有 schema 中的触发器与租约辅助函数不对任何应用角色开放；`search_path=''`。

### 向量（`knowledge/embed.js`）

- OpenAI `/v1/embeddings`，`text-embedding-3-small`，`dimensions: 1024`，key 取自 LLM 设置层的提供方注册表。
- 每次调用经 `llm_usage_record` 写一条用量（task `embed`、`config_version` 0 = 代码固定、输入 token、输出 0、价格版本 1、费用 micro-CNY；失败也记录）。
- 批量响应必须恰好包含 0..n-1 的唯一索引且每个向量为 1024 个有限数，否则整批作废（向量不会错配到别的颗粒）。调用方信号与自身超时合并。
- 不进入可编辑任务目录：目录要求每个配置版本都含全部任务，新增会使现有生产配置校验失败。

### 颗粒抽取（`extractGrainsStrict`）

- 不再退化为段落切分：LLM 失败 → `GRAIN_LLM_FAILED`，无法使用的输出 → `GRAIN_OUTPUT_INVALID`，均重试。未知种类与空文本丢弃；引用只有在处理过的原文中出现才保留。
- 正文 < 80 字 → skipped；正文仍取前 8000 字（v1 限制）。

### Worker `GET /api/knowledge-grain-worker`

- 仅 cron；`KNOWLEDGE_GRAIN_JOBS=off` 关闭；`KNOWLEDGE_GRAIN_DAILY_CAP`（默认 500 次尝试/天）；无 OpenAI key 时不领取（避免付费抽取后必然失败）。
- 每篇文章独立的用量记录器（约 4 行），不会触及记录器 64 行上限而丢失付费记录。
- 最多 3 篇并行、随空位领取、50 秒预算（`maxDuration` 60）；剩余不足 20 秒不再开始新文章，预留 4 秒给完成/失败 RPC；每篇的信号为剩余预算。
- 账户为 Vercel Hobby（每个 cron 每天一次）：`vercel.json` 增加 24 个每小时时段。估算每次约 15–20 篇 → 每天约 400 篇，存量 1345 篇约 3–4 天，新文章当天处理。

### 旧保存路径

- `composition.js` 不再在保存时生成颗粒，任务成为唯一写入者。围栏激活后，旧保存路径对 owner 已无法写入（带正文的保存走频道导入并产生修订→自动入队；无正文保存返回 409），因此不会遗漏。

## 不在本 PR

Reader 搜索合并、MCP 检索切换、中文词法检索、简报改造（PR B）。

## 测试

- DB：触发器入队/不重复入队；回填入队；领取（跳过未到期、过期租约重领、修订变化重排、尝试上限）；complete 校验租约与当前修订、替换颗粒、向量维度/数量/种类校验；
  fail 退避；仅 service_role；回滚。
- 单元：embed（OpenAI 请求体、1024 维校验、用量行与费用、无 key/HTTP 失败返回 null）；extractGrains 严格模式；worker（鉴权、开关、每日上限、
  预算、成功/跳过/失败路径、向量缺失即失败）；composition 不再调用 enrichGrains。
