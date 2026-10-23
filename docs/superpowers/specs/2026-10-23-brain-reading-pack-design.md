# OSBORN Brain 阅读守门人插件包（`brain:*`）—— 设计规格

2026-10-23。owner 的产品判断："任何一篇文章进来，先让 Brain 打分值不值得读，帮你节省注意力，顺便找出相似的文章与时效性最强的文章；其余的可以不读、人读或 AI agent 替你读。"本规格把它做成 Agent Gateway 上的一组 `brain:*` 工具（上位：`2026-10-23-pa-agent-gateway-mcp-design.md`，下称"网关规格"：凭据、作用域、幂等 RPC、限流、审计、传输全部沿用，本文只定义工具与计费），作为独立付费包分发。依赖：网关规格 G-a～G-c 已实施；Phase 3 Brain 多租户（#150/#151/#152、brain#68/#69）已部署。

审计：Codex gpt-6-astra medium。r1 → 1 P1 / 9 P2 / 1 P3（相似 RPC 的数据库授权与种子归属未定义；`enqueue` 的 SQL 不接受 `auto`、包装器绕过 HTTP 层检查；同步 `analyze()` 与真实的打分持久化路径（租约 worker）不符；triage 缺 `accessible` 等适配、策略投影缺 `value_min`；覆盖度分与不可用分被当成阅读判断；按 `item_id` 轮询会被别的模型的已发布任务遮住；回执字段来源不对；相似表名错、候选侧版本条件与就绪状态缺；url/text 入口的捕获会触发付费 grain 工作；月度窗口改动范围不足；「最新一篇」只是 top-N 内最新），全部吸收（标 r1）。r2 → 1 P1 / 4 P2（新只读 RPC 没有删除围栏；按 `job_id` 读会暴露来源已失效的分析；`currentBrainModel` 签名写错且吞错；grain 任务状态集漏 `leased`、"无任务会自动补"不成立；按日→按月切换时 `window_start` 日期碰撞会把旧的已结清支出算进新窗口），全部吸收（标 r2）。r3 → 0 P1 / 2 P2（`spend_reserve_raise` 是第三处按 `window_start` 聚合的地方；`analyze` 在幂等回放之前先做 `load`，文章被删后丢失响应的重试无法回放），全部吸收（标 r3）。r4 → 0 P1 / 1 P2（按 grain 取前 20 再按文章聚合，会被一篇 24 个近重复 grain 的文章占满），已吸收（标 r4）。r5 → 0 P1 / 1 P2（按 `job_id` 轮询不处理过期：worker 离线时过期的未领取任务一直 `pending`，预留悬着），已吸收（标 r5）。r6 → 0 P1 / 1 P2（过期写在取账户锁之前，与 `load` 的锁序相反，可能死锁），已吸收（标 r6）。

## 0. 现状（`origin/main` 代码地图）

- **规则打分（零 LLM）**：`apps/web/app/api/lib/knowledge/article-quality/`：确定性 110 分引擎 `analyze()`（8 个原子维度：depth/data/terms/citations/headings/lists/conclusion/research value；S/A/B/C 等级；bulletin 类快速拒绝 `fast_rejected`；返回 `{score, level, max_score, fast_rejected, profile, details}`，`vendor/scripts/engine.mjs:137,200`），身份 `SCORING_IDENTITY`（engine/config/normalization 哈希，`index.js:5-12`）；适配器 `scoreArticleRevision(revision)`（`index.js:55-78`）先做适用性判定（`extraction_state='complete'`、`content_kind='original'`、语言/领域/`longform` 格式，否则 `scoring_state:'not_applicable'` + `reason_code`），再调 `analyze(title, body, domain, config)`（`engine.mjs:127`）；**持久化由租约 worker 完成**：`scripts/knowledge-score-worker.mjs` 以 `knowledge_score_job_input` → `scoreArticleRevision` → `knowledge_score_job_complete({p_job_id, p_lease_token, p_result})` 写 `knowledge_rule_score(revision_id, engine_hash, config_hash, normalization_version, result_snapshot)`（`:39-62`），reader 只读快照、**不**惰性评分（`reader-queries.js:51-63`）；另有 `COVERAGE_SCORING_IDENTITY`（覆盖度打分，`coverage.js`）。没有正文（URL 刚保存、materializer 未取回）时 reader 给 `scoring_state:'waiting_body'`（`reader-queries.js:64`）；只有覆盖度分时 reader 给 `{...coverage, coverage_current:true, current_valid:false}`（`:63`），覆盖度明确**不**代表阅读准入（`coverage.js:55,121`）。
- **阅读决策（零 LLM）**：`lib/knowledge/reading-policy.js` `evaluateReadingCandidate(entry, policy)` → `{bucket: 'priority'|'automatic'|'excluded', reason_code, policy_version, score_version}`：显式优先 → `priority`；`score ≥ policy.rule_min` → `automatic(thresholds_met)`；`allow_personal_override` 且个人价值高 → `priority(personal_override)`；否则 `excluded`（`:32-47`）。排除原因是明确枚举：`removed | inaccessible | completed | current_valid_score_required | invalid_after_read_value | after_read_below_threshold | rule_below_threshold`（`:35-47`）；`entry.accessible` 必须由调用方在用户限定查询后置 `true`（`reading-queue-api.js:65`），策略含 `rule_min`、`value_min`、`allow_personal_override`、`version`。`buildReadingQueue(entries, policy)` 分桶（`:70-71`）。策略按用户存取：`read-policy-api.js` `loadReadPolicy(db, userId)`；队列 API `reading-queue-api.js`（游标绑定 `SCORING_IDENTITY` 与 `policy_version`，扫描上限 50）。
- **深度分析（付费，异步）**：`brain_machine_private.job(user_id, saved_id, pins, model ∈ deepseek-flash|deepseek-v4-pro, recipe 'pa-brain-machine/1', state pending|claimed|published|held|revoked|failed, expires_at, spend_reservation_id, attempt)`；`result(job_id, payload ≤1.1 MB, digest, receipt_id)` 不可变；`feedback(value useful|not_useful|needs_correction)`。入口 `POST /api/brain-machine`，用户动作经 `brain_machine_access(p_user, p_action, p_input)`：`load {saved_id}`（返回 `{job, artifact, pins, feedback, …}`，无任务时 `job:null`；按 pins 选任务且**已发布优先、跨模型**，`20261022130000:317-320`）、`enqueue {saved_id, pins, authorization_id, model, authorize_external_processing}`（`pins` 必须等于服务端 canonical pins，`model` 只接受 `deepseek-flash|deepseek-v4-pro`——`auto` 由 HTTP 适配器用 `currentBrainModel()` 解析（`http.js:185`）；按 `(pins, model)` 去重复用活任务（`:299`）；入队时 `spend_reserve(p_user,'brain_analysis', bound)`，无限额行或超限 → `{ok:false, code:'SPEND_LIMIT', remaining, limit_micro_cny}`（`:306-308`））、`revoke`、`feedback {job_id, event_id, expected_revision, value}`（返回 `{ok, feedback}`，**不**返回回执；回执经 `feedback_ack` 异步到达，`:373,520-524`）、`reader_source`、`get`（运行时模型）；HTTP 层在调用 SQL 前还做 `BRAIN_MACHINE_ENABLED` 功能检查、同源检查与 pins 形状校验（`http.js:145-163`），**SQL 本身不是授权检查**；worker 动作 `claim/start/report/publish/usage_report`（协议 2）。结果契约（`lib/brain-cloud/contract.js:48-70`）：`summary ≤16 KB, topics ≤32, next_actions ≤32, conclusion ∈ read|defer|investigate|unknown, dimensions[8]{id,value 0..3|null,reason,evidence(source quote span | metadata basis)}, claims ≤128{text,quote,byte span,epistemic_type}`，另有 `review_status, semantic_support, source_completeness, cost_usd, receipt_hashes`。前端流程 `components/knowledge/useMachineAnalysis.js`：`load` → `enqueue{authorization_id, saved_id, pins, model:'auto', authorize_external_processing:true}` → 轮询 `load` → `feedback`。Brain 主机是拉取式 worker（Daoplatform），PA 没有入站调用。
- **相似文章**：grain 向量在 **`public.grain`**（`20260802091000_knowledge_grains.sql:7`），`search_grains_vector` 只取 `g.revision_id = c.current_revision_id` 且 `removed_at IS NULL` 的候选（`20261008100000:242-251`）并且**先嵌入查询**（`search.js:88`，付费）；**没有**"按已有文章找相似文章"的 RPC。grain 由 `knowledge_grain_job` 异步抽取（**文本 LLM**，`grain-extract.js:127`，`llm_text` 计量）+ 嵌入（`embedding` 计量），短文可能零 grain（`:119`），任务可 `skipped`/`failed`（`20261008100000:15`）；任何新的当前 revision 都会自动排队（`:55-72`）。
- **时效性**：schema 里**没有** `published_at`；只有 `content_item.first_seen_at`（保存时间）与 `saved_urls.created_at`。来源发布日期需要在抽取/导入时写入 `source_metadata`——当前没有。
- **预算**：`user_spend_limit(user_id, meter ∈ llm_text|embedding|brain_analysis, window ∈ day|total, limit_micro_cny)`、`user_spend_ledger(reservation, state reserved|settled|released|overrun, window_start)`（`20261010110000:33-60`）；窗口由 `spend_window_start(p_window)` 统一计算（`day` → UTC 日期，其它 → 哨兵 `1970-01-01`，`:69`），`spend_status` 用它汇总（`:217`），`admin_set_spend_limit` 只接受 `day|total` 且换窗口不改旧行（`:231-239`）；`admitAttempt` 对每次付费调用准入（`lib/llm/admission.js`）。A 的 `brain_analysis` 限额 300 元（Phase 3 §4）。**没有**按月窗口。
- **简报**：`/api/knowledge-briefing` 晨间 7 篇（`knowledge_briefing_sources` RPC 合并分析摘要），`knowledge_reader` 授权。

## 1. 产品定义与边界

**一句话**：文章进来 → 几毫秒给出"值不值得读"（规则分 + 你的阅读策略）→ 顺手列出库里相似的篇 → 需要时花钱让 Brain 深读并给出结论/要点/主张 → 你或你的 agent 决定读不读、怎么读。

**分层与收费**（owner 的判断：规则打分零成本进订阅；深度分析按量或月度额度 + 硬上限）：

| 层 | 工具 | PA 成本 | 收费 |
|---|---|---|---|
| 守门（订阅） | `pa.brain.triage`、`pa.brain.queue`、`pa.brain.policy.get` | 零 LLM（规则引擎 + 策略） | 订阅内含 |
| 关联（订阅，含已有向量） | `pa.brain.similar` | 零新增费用：只用**已算好**的 grain 向量做 pgvector 近邻；grain 未就绪/不可用 → 明确状态而不是现场嵌入 | 订阅内含 |
| 深读（按量） | `pa.brain.analyze`、`pa.brain.analysis`、`pa.brain.feedback`、`pa.brain.budget` | 每篇一次 Brain 分析（DeepSeek 调用，由 `brain_analysis` 计量项预留/核销） | 按篇或月度额度，硬上限 = `user_spend_limit` |

**费用边界（r1 P2-9）**：`triage` 的 url/text 入口就是一次捕获，会让用户已有的管线接手（grain 抽取用 `llm_text`、嵌入用 `embedding`，各自按用户准入）——与网关规格 §1 的边界说明相同，工具描述写明"保存会触发你账户内的常规处理（可能计费）"；"零 LLM"只约束网关进程。**不做**：网关内不运行任何 LLM（深读由既有 Brain worker 异步完成；规则打分由既有租约 worker 持久化，网关不现场评分）；不做跨用户相似/推荐（每个用户只在自己的库里找相似；无公共语料）；不替用户"读"——正文交给宿主 agent（网关规格 §4.5 的 `pa.knowledge.get`）；不做发布日期的网页抓取推断（§4 时效性先用可验证的数据，缺口单列）。

## 2. 作用域与授权

| scope | feature | 工具 |
|---|---|---|
| `brain:triage` | `knowledge_reader` ∧ `article_quality` | `pa.brain.triage`、`pa.brain.queue`、`pa.brain.policy.get`、`pa.brain.similar` |
| `brain:analyze` | `brain_machine` ∧ `BRAIN_MACHINE_ENABLED`（与 HTTP 适配器相同的功能检查，`http.js:150`）并要求用户有 `brain_analysis` 限额行（没有 → `SPEND_LIMIT_MISSING`，提示找 owner 开额度）；这些检查在网关 JS 与特权 RPC 内**各做一次**（r1 P2-2） | `pa.brain.analyze`、`pa.brain.analysis`、`pa.brain.feedback`、`pa.brain.budget` |

两者都在网关规格的 `agent` 令牌作用域集合里新增（迁移扩 CHECK）。深读工具描述必须写明"会消耗你的 Brain 分析额度（每篇约 X 元）"。

## 3. 工具契约

统一遵守网关规格 §4 的约定（白名单投影、`_notice`、裁剪、错误码、写工具幂等 RPC）。标识符用 `item_id`（`content_item.id`）；Brain 任务按 `saved_id`（`content_item.saved_url_id`）寻址，网关内部转换，不向 agent 暴露 `saved_id`。

| 工具 | 输入 | 调用 | 输出（投影） |
|---|---|---|---|
| `pa.brain.triage` | `item_id uuid` **或** `{type url\|text, content, title?, idempotency_key}`（后者先经网关规格的 `agent_capture` 保存，再对结果 `item_id` 读取） | `createReaderQueries(db,userId).item(id)`（用户限定查询成功即 `accessible:true`，与 `reading-queue-api.js:65` 相同）→ `loadReadPolicy` → `evaluateReadingCandidate({item, revision, score, reader, values, accessible:true, explicit_priority:false}, policy)`。**只读**：不评分、不写库；无分数时如实返回打分状态（r1 P2-3） | `{item_id, title, body_state ready\|waiting_body, score: {kind: 'rule'\|'coverage'\|'none', scoring_state: complete\|pending\|not_applicable\|waiting_body, reason_code?, score?, level?, max_score?, fast_rejected?, current_valid}, decision: {bucket, reason_code, policy_version}, read_minutes_estimate?（按正文字数/400 字每分钟，有正文才给）, hints: ["analyze"\|"similar"\|"retry"]}`。`kind:'coverage'` 时附 `note:"coverage score; not a reading judgment"`（r1 P2-5）；`pending`/`waiting_body` 附 `retry_after_s: 60` |
| `pa.brain.queue` | `limit (1..50)`, `cursor?` | 现有 `reading-queue-api.js` 的查询函数抽成 `loadReadingQueue(db, userId, {cursor, limit})`（`knowledge_read_candidates` RPC + `evaluateReadingMetadataCandidate`，HTTP 路由与网关共用） | `{priority[], automatic[]} {item_id, title, score.level, decision, first_seen_at}`, `scanned_count, has_more, next_cursor, policy_version` |
| `pa.brain.policy.get` | — | `loadReadPolicy(db, userId)` | `{rule_min, value_min, allow_personal_override, version}`（完整决策参数，r1 P2-4；只读，改策略仍在 PA 页面） |
| `pa.brain.similar` | `item_id uuid`, `limit (1..10, 默认 5)`, `min_similarity (0..1, 默认 0.75)` | 新 RPC `knowledge_similar_items(p_user, p_item, p_limit, p_min_similarity)`（§3.3） | `{state: ready\|not_ready\|unavailable, reason?: queued\|running\|skipped\|failed\|no_grains\|not_found, items[] {item_id, title, source_url, first_seen_at, similarity, matched_grains[] {seed_kind, candidate_kind, similarity}} (matched_grains ≤ 8)}`；`items` 按 `similarity` 降序；`first_seen_at` 只是**收藏时间**（r1 P3） |
| `pa.brain.analyze` | `item_id uuid`, `model? auto\|deepseek-flash\|deepseek-v4-pro 默认 auto`, `idempotency_key` | 网关 JS：`load {saved_id}` 取 canonical `pins`；**顺序**（r3 P2-2）：鉴权与删除围栏之后，网关先用 `(user_id, token_id, 'pa.brain.analyze', idempotency_key)` 查幂等记录（Redis 快路径或表），命中且 `request_hash` 相等 → 直接回放，**不**再做 `load`/模型解析（文章在首次成功后被删除也能拿回首响应）；未命中才进入下面的新请求路径。新请求：`load {saved_id}` 取 canonical `pins`；`auto` → `await currentBrainModel(db, userId)`（`lib/brain-cloud/model.js:9`，签名 `(db, userId, authorizationId?)`，内部吞错并回退 `deepseek-flash`——网关传入真实服务端客户端，r2 P2-3）解析为具体模型；幂等 `request_hash` 只含调用方输入（`item_id` + 请求的 `model` 字串），**不含**解析后的模型与 pins；功能/限额行检查；再调 RPC `agent_brain_enqueue`（§3.1） | `{job_id, state, model, estimated_cost_cny, expires_at, reused: boolean}`；`SPEND_LIMIT` → 错误 `BUDGET_EXCEEDED` 带 `remaining_cny`（取 SQL 返回的 `remaining`，`20261022130000:306`）；去重命中 → `reused:true` |
| `pa.brain.analysis` | `job_id uuid`（来自 `analyze`）**或** `item_id uuid`（取该来源最近的任务，语义同 `load`，可能是别的模型的已发布任务） | 新只读 RPC `agent_brain_job(p_user, p_job)`（§3.3）/ `brain_machine_access(p_user,'load',{saved_id})` | `{job_id, model, state, conclusion, summary(≤4000), topics, next_actions, dimensions[] {id, value, reason(≤500)}, claims[] {text(≤500), epistemic_type} (≤20), publication_receipt_id（`result.receipt_id`）, generated_at（来自 artifact）, feedback: {revision, value?, ack_state pending\|acked}}`；`pending`/`claimed` → `{state, retry_after_s}`；`held/failed/revoked` → `state` + `error_code`；无任务 → `state:'none'`（r1 P2-6/P2-7） |
| `pa.brain.feedback` | `job_id uuid`, `value useful\|not_useful\|needs_correction`, `expected_revision integer`（调用方从 `analysis` 读到的 `feedback.revision`，CAS，与前端一致 `useMachineAnalysis.js:52`）, `idempotency_key` | RPC `agent_brain_feedback` → `brain_machine_access(p_user,'feedback',{job_id, event_id, expected_revision, value})` | `{event_id, revision, delivery:'accepted'}`（回执由 Brain 异步经 `feedback_ack` 确认，之后 `analysis.feedback.ack_state` 变 `acked`；**不**伪造同步回执） |
| `pa.brain.budget` | — | `spend_status(p_user, 'brain_analysis')`（`20261010110000:205-222`） | `{meter, window, window_start, limit_cny, used_cny, reserved_cny, remaining_cny}` |

### 3.1 写工具的幂等 RPC

沿用网关规格 §4.2 骨架（`hold` → 令牌归属 → `agent_idempotency` 插入 → 业务写 → 同事务存响应），并在 RPC 内**重做授权**（内层 `brain_machine_access` 不是授权检查，r1 P2-2）：
- `agent_brain_enqueue(p_user, p_token, p_key, p_hash, p_saved_id, p_pins jsonb, p_model text)`：RPC 内的幂等插入仍在业务写之前（骨架不变），所以即使网关侧的预查未命中而并发首事务刚提交，RPC 也会回放；RPC 内先 `public.has_feature(p_user,'brain_machine')`，否则 `FEATURE_NOT_GRANTED`；`p_model ∈ ('deepseek-flash','deepseek-v4-pro')`（`auto` 已在网关 JS 解析，RPC 拒绝 `auto`）；`authorization_id := gen_random_uuid()`；调用 `brain_machine_access(p_user,'enqueue', {saved_id, pins, authorization_id, model, authorize_external_processing:true})`。pins 不匹配（源在两步之间变化）→ 内层 `BRAIN_AUTHORIZATION_REQUIRED` → 对外 `SOURCE_CHANGED`（客户端重试 `analyze` 即可）；`SPEND_LIMIT` 由内层返回 `{ok:false, remaining, limit_micro_cny}`，外层把这个失败响应写入幂等行（重试得到同一答复，而不是再次尝试预留）。网关 JS 在调用前已做 scope ∧ feature ∧ `BRAIN_MACHINE_ENABLED` ∧ 限额行存在的检查；RPC 的重复检查是纵深防御。
- `agent_brain_feedback(p_user, p_token, p_key, p_hash, p_job, p_expected_revision, p_value)`：先校验 `job.user_id = p_user`（否则 `NOT_FOUND`），`event_id := gen_random_uuid()`，调用 `brain_machine_access(p_user,'feedback',{job_id, event_id, expected_revision, value})`；`BRAIN_FEEDBACK_CONFLICT`（版本不符）→ 对外 `STALE_UPDATE`。
- `agent_capture` 复用网关规格的定义（`triage` 的 url/text 入口）。

### 3.3 只读 RPC（`SECURITY DEFINER`，仅 `service_role`；r1 P1）

两个函数都经 `account_erase_private.wrap(fn, 'user', NULL)` 包装（r2 P1：删除围栏不是自动的，现有 RPC 都在迁移里显式包装，`20261012100000:1120-1125,1153,1225`），删除中的用户 → `ACCOUNT_DELETION_PENDING`；harness 并发删除用例：删除开始后对两函数的调用被拒。两个函数都显式 `REVOKE ALL … FROM PUBLIC, anon, authenticated, service_role` 后只 `GRANT EXECUTE TO service_role`（Supabase 默认授权直接给三个角色，`20261012100000:1183`）；`p_user` 由网关在鉴权后传入，RPC 内所有行都以 `user_id = p_user` 过滤；harness 以 `service_role` 直接调用并传入伪造的 `p_user`（不拥有该 item），断言返回 `not_found`，没有任何行泄露。
- `knowledge_similar_items(p_user, p_item, p_limit, p_min_similarity)`：
  1. 种子：`SELECT … FROM public.content_item c WHERE c.id = p_item AND c.user_id = p_user AND c.removed_at IS NULL`，不存在 → `{state:'unavailable', reason:'not_found'}`。
  2. 种子 grain：`SELECT id, kind, embedding FROM public.grain g WHERE g.user_id = p_user AND g.content_item_id = c.id AND g.revision_id = c.current_revision_id AND g.embedding IS NOT NULL AND g.kind IN ('claim','conclusion','data') ORDER BY ordinal LIMIT 8`。为空 → 若 `c.current_revision_id IS NULL` → `{state:'not_ready', reason:'waiting_body'}`；否则查 `knowledge_grain_job(user_id = p_user, item_id = c.id)`（状态集 `queued|leased|done|skipped|failed`，`20261008100000:15`，r2 P2-4）：`queued` → `not_ready/queued`，`leased` → `not_ready/running`，任务的 `revision_id <> c.current_revision_id` → `not_ready/queued`（触发器已重排），`done` 但零 grain → `unavailable/no_grains`，`skipped|failed` → `unavailable/<state>`，**无任务行** → `unavailable/no_job`（触发器只在插入/revision 变化时跑，不会自动补，网关不承诺修复；运维可用现有 backfill 语句）。
  3. 候选（r4 P2：**先按文章聚合、再截断**，一篇文章最多 24 个 grain，`20261008100000:169,184`，按 grain 取前 N 会被它占满）：对每个种子 grain，`SELECT DISTINCT ON (c2.id) c2.id, 1 - (g.embedding <=> seed.embedding) AS similarity, g.kind FROM public.grain g JOIN public.content_item c2 ON c2.id = g.content_item_id WHERE g.user_id = p_user AND c2.user_id = p_user AND c2.id <> p_item AND c2.removed_at IS NULL AND g.revision_id = c2.current_revision_id AND g.embedding IS NOT NULL AND 1 - (g.embedding <=> seed.embedding) >= p_min_similarity ORDER BY c2.id, g.embedding <=> seed.embedding`，即每篇候选文章对该种子只保留最近的一个 grain（阈值在 grain 级先过滤，候选条件同 `search_grains_vector`，`:242-251`，两侧都要求当前 revision，r1 P2-8）。为控制成本，内层先用 HNSW 取该种子最近的 `p_limit × 24` 个 grain 再做 DISTINCT ON；若其中不同文章数 < `p_limit` 且仍有命中达到阈值，再扩大到 `p_limit × 24 × 4` 一次（最多两段）。
  4. 聚合：把所有种子的 `(c2.id, similarity, seed.kind, g.kind)` 合并，按 `c2.id` 取最大 `similarity`，按 `similarity` 降序取 `p_limit`；`matched_grains` 为该候选上各种子命中的 `(seed_kind, candidate_kind, similarity)` 前 8 条。回归夹具：一篇 24 个近重复 grain 的文章 + 四篇达到阈值的文章，`limit:5` 必须返回五篇。
  5. 返回 `{state:'ready', items[]}`。不嵌入、不调外部服务；索引用现有 HNSW。
- `agent_brain_job(p_user, p_job)`：`SELECT j.*, r.payload, r.receipt_id, r.created_at FROM brain_machine_private.job j LEFT JOIN brain_machine_private.result r ON r.job_id = j.id WHERE j.id = p_job AND j.user_id = p_user`，附最新 `feedback` 行与是否已有 `feedback_receipt`；不存在 → `not_found`。**锁序**（r6 P2）：`agent_brain_job` 进入后**第一步**与 `brain_machine_access` 相同——`SELECT … FROM public.knowledge_capture_account WHERE user_id = p_user FOR UPDATE`（`20261022130000:279-280`；`source()` 也取同一锁，`20260923180000:63`），之后才锁 job 行、做过期转移与 `source()`；夹具：并发的 `load` 与按 `job_id` 轮询同时命中一个过期任务，两者都完成且无死锁、预留只释放一次。**过期**（r5 P2）：在上述账户锁之下复制 `brain_machine_access` 对 `load` 的过期处理（`20261022130000:284-285`）——`j.state = 'pending' AND j.expires_at <= clock_timestamp()` 的任务在同一事务内置 `held` 并 `spend_release(j.spend_reservation_id)`（与 `load` 相同的原子转移；对账 cron 不碰 `pending/claimed` 的预留，`20261022160000:74-75`，所以这里必须做）；因此 `agent_brain_job` 虽是"只读"工具，底层 RPC 是 `VOLATILE`，仍走 `wrap` 围栏。夹具：过期的未领取任务、pins 不变、无 worker 调用、只按 `job_id` 轮询 → 返回终态 `held` 且预留已释放。**来源有效性**（r2 P2-2，复制 `load` 的规则 `20261022130000:445-449`、`20260923180000:68`）：`s := brain_machine_private.source(p_user, j.saved_id)`，若 `NOT (s->>'ok')::boolean` 或 `s->'pins' IS DISTINCT FROM j.pins` → 不返回 `payload`，返回 `{state:'source_invalid', reason: removed|changed}`（pending/claimed 任务同时像 `load` 一样置 `held`——这是现有语义，不是新写）。投影在网关 JS 完成（§3 `analysis` 行）。

### 3.2 "AI agent 替你读"的推荐流程（写进分发的 `SKILL.md`）

`triage` → `decision.bucket = excluded` 时按 `reason_code` 分流（r1 P2-5）：`rule_below_threshold` / `after_read_below_threshold` → "不值得读"；`completed` → "你已读完"；`removed` / `inaccessible` → "不可用"；`current_valid_score_required`（含 `waiting_body`、`pending`、`not_applicable`、只有覆盖度分）→ "暂时无法判断，稍后重试或直接读"——**不**把它们说成不值得读；`automatic`/`priority`：`similar` 列出库里相关篇；用户或策略允许花钱 → `analyze` → 轮询 `analysis`（`retry_after_s`）→ 用 `conclusion/summary/claims` 向用户汇报；需要原文时 `pa.knowledge.get`（网关 §4.5）；最后 `feedback`。写操作（`analyze`、`feedback`）只在用户明确同意时调用（网关规格 G5）。

## 4. 时效性（owner 的第三个诉求）

可验证的现状：PA 没有发布日期，只有 `first_seen_at`。因此第一阶段的"时效"只能表达为**收藏先后**（`first_seen_at`），工具输出里诚实命名为 `first_seen_at`，不叫 `published_at`。`similar` 的结果按相似度排序并带 `first_seen_at`，宿主 agent 若要"相关里最新收藏的一篇"，应降低 `min_similarity` 或提高 `limit` 后自行按 `first_seen_at` 排——网关不宣称找到"最新的相关文章"（top-N 内最新 ≠ 全库最新，r1 P3）。补齐路径（单独的小包，不阻塞本包）：抽取管线在 `knowledge_content_revision.source_metadata` 写入 `published_at`（来源：HTML `article:published_time`/`datePublished` JSON-LD、IMA/微信导入的发布时间字段），`similar` 与 `queue` 输出随之增加 `published_at?`，缺失时为 `null`。不做基于正文的日期猜测。

## 5. 计费与额度

- 深读的计量不新造：`agent_brain_enqueue` 走 `brain_machine_access('enqueue')` 的 `spend_reserve('brain_analysis')`，发布/失败按 Phase 3 §4 核销，`brain-spend-reconcile` 对账（`20261022160000`）。`pa.brain.budget` 只读账本。
- **月度额度缺口（r1 P2-10）**：`user_spend_limit.window ∈ day|total`。"月度额度 + 硬上限"要在**一处**扩展并全链路生效：`spend_window_start(p_window)` 增加 `'month' → date_trunc('month', now() AT TIME ZONE 'UTC')::date`（`20261010110000:69`，`spend_reserve`/`spend_status` 都经它，`:217`）；`user_spend_limit` 的 CHECK 与 `admin_set_spend_limit` 的校验加 `month`（`:239`）；`spend_status` 返回 `window_start` 已含，`budget` 工具据此给 `resets_at := window_start + 1 month`。**切换窗口的迁移规则（r2 P2-5）**：账本只有 `window_start` 日期、没有窗口种类（`:53,130,222`），`day` 的 10 月 1 日与 `month` 的 10 月 1 日会碰撞，把旧的已结清日支出算进新月窗口。因此 B-c 给 `user_spend_ledger` 增加 `window_kind text NOT NULL CHECK (window_kind IN ('day','month','total'))`，由 `spend_reserve` 从限额行写入，`spend_status`/`spend_reserve`/**`spend_reserve_raise`**（`20261022130000:170-174`，增额路径，r3 P2-1）三处聚合同时匹配 `(window_kind, window_start)`；harness：day→month 切换后 enqueue → claim → raise 不把当月 1 日的旧结清算进去；迁移回填：现有行按该用户该 meter **当前**限额的 window 回填（唯一可知的历史语义）。换窗口 = 从切换日重新计数：旧 kind 的行自然不再匹配；仍有 `reserved` 行时 `admin_set_spend_limit` 拒绝（`SPEND_RESERVED_OUTSTANDING`），要求先跑 `brain-spend-reconcile`。harness：10 月 23 日 day→month 切换后，10 月 1 日的旧结清不计入。这是 B-c 的完整范围，由 Phase 3 预算代码的 owner 复核。订阅方案由 owner 在 `/settings/users` 为用户设置限额行（现有 admin 能力），插件市场只负责分发。
- 费用提示：`estimated_cost_cny` 取 `brain_machine_access('enqueue')` 预留的 `bound_micro_cny`（上界），`analysis` 返回里不暴露 `cost_usd`、`provider`、`producer_commit`（供应商与部署细节是 PA 的内部信息）。

## 6. 不变量

- **B1 零 LLM 于网关进程**：`triage/queue/policy/similar/budget/analysis` 不调用任何提供方、不现场评分、不嵌入；`similar` 只读已有向量。测试以 fetch/embed 桩断言零次调用。捕获与深读引发的异步费用由各自计量项准入（§1 费用边界）。
- **B2 按用户**：所有查询 `user_id = p_user`，种子 item、种子 grain、候选 grain、候选 item 四处都带谓词；RPC 仅 `service_role` 可执行；测试：两用户相同文本互不可见 + `service_role` 伪造 `p_user` 得 `not_found`。
- **B3 scope ∧ feature ∧ 额度**：`brain:analyze` 还要求 `brain_analysis` 限额行存在；缺失 → `SPEND_LIMIT_MISSING`，不是静默跳过。
- **B4 幂等**：`analyze`/`feedback` 走幂等 RPC；`enqueue` 的去重命中返回已有任务。
- **B5 投影与裁剪**：`analysis` 的 `summary/claims/dimensions.reason` 按 §3 上限裁剪并标 `truncated`；`evidence` 的字节区间不暴露（agent 用不上，且与正文版本绑定）。
- **B6 删除**：本包不新增表；`agent_idempotency` 已在网关规格的擦除计划中；`knowledge_similar_items` 为只读函数；`agent_brain_job` 只做与 `load` 相同的过期/持有转移，无新表。
- **B8 诚实的状态**：`triage` 把 `rule/coverage/none` 与 `scoring_state` 原样区分；`similar` 把 `not_ready/unavailable` 与原因区分；`analysis` 的回执来自 `result.receipt_id`，反馈回执只在 `feedback_ack` 之后标 `acked`。
- **B7 诚实的时效字段**：输出只用 `first_seen_at`，直到 §4 的 `published_at` 落地。

## 7. 实施拆分

| 包 | 内容 | 验证 |
|---|---|---|
| **B-a** 相似与守门 | 迁移 `20261023140000_brain_pack.sql`：`knowledge_similar_items`、`agent_brain_job`（四角色 REVOKE 后仅 `service_role`）、`agent` scope CHECK 扩展 `brain:triage`/`brain:analyze`；`reading-queue-api.js` 抽出 `loadReadingQueue`；工具 `triage/queue/policy.get/similar` | DB harness：两用户隔离、伪造 `p_user`、`not_ready/unavailable` 各原因、双侧当前 revision 条件、`min_similarity` 过滤、聚合正确；vitest：triage 对 `rule/coverage/none` 的投影与 `reason_code` 直通、零 LLM 桩；信任边界 gate |
| **B-b** 深读 | RPC `agent_brain_enqueue`/`agent_brain_feedback`（内含 feature 重检）；网关 JS 的 `auto` 解析与 pins 获取；工具 `analyze/analysis/feedback/budget` | harness：`SPEND_LIMIT` 写入幂等行并回放；首次成功后文章被删 → 同键重试回放首响应（不碰 `load`）；去重命中 `reused`；pins 变化 → `SOURCE_CHANGED`；`agent_brain_job` 按 `job_id` 读到被别的模型遮住的任务；`expected_revision` 冲突 → `STALE_UPDATE`；投影不含 `cost_usd/provider`；gate |
| **B-c** 月度窗口 | `spend_window_start` 加 `month`；`user_spend_limit` CHECK 与 `admin_set_spend_limit` 校验；`SPEND_RESERVED_OUTSTANDING` 守卫；`budget` 的 `resets_at` | 现有 spend harness 扩展：月窗口计数、跨月重置、`window_kind` 回填与日期碰撞不混算、换窗口时有 `reserved` 行被拒 |
| **B-d** 分发 | 网关插件包里新增 `skills/brain-gatekeeper/SKILL.md`（§3.2 流程）与工具描述的费用声明 | 端到端 + 对抗用例 |
| **B-e**（后续小包） | `published_at` 进 `source_metadata` | 抽取/导入测试 |

## 8. 待 owner 确认

1. 深读定价形态：按篇还是月度额度（B-c 只在选月度时需要）。
2. 相似文章是否也对 `excluded` 的文章开放（默认开放：帮助判断"这篇其实我已经有更好的版本了"）。

## 9. 审计记录

- r1（gpt-6-astra medium）：1 P1 / 9 P2 / 1 P3，见文首摘要；全部吸收（标 r1）。
- r2：1 P1 / 4 P2，全部吸收（标 r2）。
- r3：0 P1 / 2 P2，全部吸收（标 r3）。
- r4：0 P1 / 1 P2，已吸收（标 r4）。
- r5：0 P1 / 1 P2，已吸收（标 r5）。
- r6：0 P1 / 1 P2，已吸收（标 r6）。
- r7：NO_P1_P2（终版）。r6 → 0 P1 / 1 P2（过期写在取账户锁之前，与 `load` 的锁序相反，可能死锁），已吸收（标 r6）。r5 → 0 P1 / 1 P2（按 `job_id` 轮询不处理过期：worker 离线时过期的未领取任务一直 `pending`，预留悬着），已吸收（标 r5）。r6 → 0 P1 / 1 P2（过期写在取账户锁之前，与 `load` 的锁序相反，可能死锁），已吸收（标 r6）。r4 → 0 P1 / 1 P2（按 grain 取前 20 再按文章聚合，会被一篇 24 个近重复 grain 的文章占满），已吸收（标 r4）。r5 → 0 P1 / 1 P2（按 `job_id` 轮询不处理过期：worker 离线时过期的未领取任务一直 `pending`，预留悬着），已吸收（标 r5）。r6 → 0 P1 / 1 P2（过期写在取账户锁之前，与 `load` 的锁序相反，可能死锁），已吸收（标 r6）。r3 → 0 P1 / 2 P2（`spend_reserve_raise` 是第三处按 `window_start` 聚合的地方；`analyze` 在幂等回放之前先做 `load`，文章被删后丢失响应的重试无法回放），全部吸收（标 r3）。r4 → 0 P1 / 1 P2（按 grain 取前 20 再按文章聚合，会被一篇 24 个近重复 grain 的文章占满），已吸收（标 r4）。r5 → 0 P1 / 1 P2（按 `job_id` 轮询不处理过期：worker 离线时过期的未领取任务一直 `pending`，预留悬着），已吸收（标 r5）。r6 → 0 P1 / 1 P2（过期写在取账户锁之前，与 `load` 的锁序相反，可能死锁），已吸收（标 r6）。r2 → 1 P1 / 4 P2（新只读 RPC 没有删除围栏；按 `job_id` 读会暴露来源已失效的分析；`currentBrainModel` 签名写错且吞错；grain 任务状态集漏 `leased`、"无任务会自动补"不成立；按日→按月切换时 `window_start` 日期碰撞会把旧的已结清支出算进新窗口），全部吸收（标 r2）。r3 → 0 P1 / 2 P2（`spend_reserve_raise` 是第三处按 `window_start` 聚合的地方；`analyze` 在幂等回放之前先做 `load`，文章被删后丢失响应的重试无法回放），全部吸收（标 r3）。r4 → 0 P1 / 1 P2（按 grain 取前 20 再按文章聚合，会被一篇 24 个近重复 grain 的文章占满），已吸收（标 r4）。r5 → 0 P1 / 1 P2（按 `job_id` 轮询不处理过期：worker 离线时过期的未领取任务一直 `pending`，预留悬着），已吸收（标 r5）。r6 → 0 P1 / 1 P2（过期写在取账户锁之前，与 `load` 的锁序相反，可能死锁），已吸收（标 r6）。
