# OSBORN PA 技术设计与接口契约

设计基线 0.1 · 2026-09-13。通用契约已有部分本地实现；实际范围见 [实施状态](IMPLEMENTATION-STATUS.md)。与 [产品设计](design-provenance.md#product-context) 配套。字段和路径标为“拟新增”的内容并不存在于生产；正式 migration 编号在同步主线后分配。

## 1. 基线与必须处理的差距

设计基线采集时，本地 HEAD 为 `348c0a0`，缓存的 origin/main 为 `27a394f9`。新账号系统在后者中；设计阶段仅用 `git show` 阅读。实施阶段另建隔离分支，以 `27a394f9` 为起点，原工作区未覆盖。逐文件 SHA-256 见 [仓库证据](design-provenance.md#original-baseline)。生产数据库、已启用的标志和部署版本尚未读取，不能以源码或历史 changelog 代替生产验收。

最新范围：一次分享自动取得微信/小红书/小宇宙完整内容为硬验收；人工补充只能是救援。渠道可行性、手机路径和媒体处理补充以 [渠道关卡](channel-feasibility.md) 为准。本文“首期”若涉及任务/接口，以后续实施backlog阶段为准，不再沿用上一轮两人12周全量交付假设。

| 已有实现 | 本轮需要的变化 | 实施边界 |
|---|---|---|
| Next 16.2.11、React 19.2.7、Node≥22、Supabase；版本来自 package.json | 复用原技术栈 | 不先做全仓 TypeScript 改写 |
| `knowledge-save` 服务同步提取、保存、尝试本地落盘或排队 | 新版客户端可选先持久化收据再异步处理 | 旧请求、旧响应保持兼容 |
| `content_item`、`source_asset` 旁路 best-effort 写入 | 新路径以云端事务持久化为成功依据 | canonical 失败不能给新版客户端成功收据 |
| 身份 UUID 由标题+URL 等推导 | 先解析已有实体、再补充别名 | 标题补全不另造收藏 |
| `recordKnowledgeLifecycle` 建立行动审阅；canonical 默认个人 workspace | 自动发现须使用独立发现存储 | 未采用候选不进入 saved_urls、个人 workspace 或行动队列 |
| `ReadingPanel` 原文、摘要、翻译、TTS；30 秒写 read_at | 增加本人价值分、明确完成、正文版本 | 历史 read_at 只作 legacy 状态 |
| knowledge-list 是 owner gate，部分读取依赖 `MULTI_TENANT_READS` | 新接口始终显式按用户限制 | 新账号可登录 ≠ 知识库已可多人使用 |

主要源码：`apps/web/app/api/lib/services/knowledge-save.js`、`.../knowledge/canonical-store.js`、`.../knowledge/canonical-identity.js`、`.../auth/integration-auth.js`、`apps/web/components/knowledge/ReadingPanel.jsx`。旧知识库路径不能在试用多用户时成为绕过入口。

## 2. 部署拓扑与处理路径

```mermaid
flowchart LR
 C[浏览器 / 微信 / Web 主动剪藏] --> I[knowledge-save 兼容入口]
 I --> TX[认证 + 事务收据 + 实体 + 首次收藏事件 + outbox]
 TX --> DB[(PA Cloud / Supabase)]
 S[来源计划] --> J[持久化任务队列]
 TX --> J
 J --> W[独立 Node worker]
 W --> E[正文提取 / 确定性规则评分]
 E --> D[个人资料或发现候选]
 D --> R[阅读器 + 本人反馈]
 R --> A[本人采用候选]
 A --> I
 DB --> M[原有 materializer]
 M --> O[Obsidian Markdown]
 R --> P[带引用的 PA 草稿]
```

首期建议独立 Node worker，由现有 Mac mini 运行，云端持久化任务不依赖它在线。它属于服务器处理角色，不能成为数据权威。若需要面向外部用户保证可用性，迁到常驻 Linux worker；代码和任务协议保持一致。实际区域、主机与月预算等待用户确认，见 [未知项](decisions-and-unknowns.md)。不把长音频处理放进 Web 请求生命周期。

调度器只为到期来源入队，worker 拉取任务。首期沿用一种调度设施，禁止 Mac 定时器与 Vercel Cron 同时各自产生逻辑任务。Vercel Cron 使用 Bearer `CRON_SECRET`；处理重复触发、并发和失败重试由应用负责。[官方说明](https://vercel.com/docs/cron-jobs/manage-cron-jobs)

## 3. 数据模型：小步增加，避免全量迁库

以下使用 snake_case，与现有服务一致。所有个人表 `user_id NOT NULL`，用户值从服务器认证取得，不能相信请求体中的 user_id。对象关系不仅检查 UUID 存在，还必须检查同一用户；跨表使用 `(user_id, id)` 唯一键与复合外键，或具有等效验证的唯一 RPC。service-role 能绕过 RLS，因此 worker 也要有显式用户范围。[Supabase RLS 文档](https://supabase.com/docs/guides/database/postgres/row-level-security)

### 首期表与约束

| 表 / 改动（拟新增） | 关键字段 | 约束与用途 |
|---|---|---|
| `content_item` 增量列 | `identity_version`, `current_revision_id`, `row_version`, `removed_at` | 复用原 id/canonical_id；不重新哈希历史 ID |
| `knowledge_identity_alias` | user_id、item_id、kind、alias_hash、normalization_version | 同用户 kind+hash 唯一；可变别名映射，不当事件幂等键 |
| `knowledge_capture_receipt` | user_id、client_event_uuid、request_hash、item_id、captured_at、timezone、local_date、origin_kind、result | UNIQUE(user_id,client_event_uuid)；同 key 异 payload →409 |
| `knowledge_collection_event` | user_id、item_id、receipt_id、local_date、event_kind | 首次主动收藏 partial UNIQUE(user_id,item_id)；归档重存不再增加 |
| `knowledge_content_revision` | user_id、item_id、revision_id、body_hash、body_text 或 asset_path、format、language、extraction_state、extractor_version、source_metadata | 不可变正文快照；source_asset 保留原载体；全文只存一处权威副本 |
| `knowledge_rule_score` | user_id、revision_id、applicability、score、max_score、level、details、engine_version/hash、config_hash、normalization_version | 唯一 revision+engine+config+normalization；body_hash 不可由客户端代填 |
| `knowledge_reader_state` | user_id、item_id、opened_at、progress_revision_id、progress_anchor、completed_at、row_version | 进度与显式完成独立；旧 read_at 不回填 completed_at |
| `knowledge_value_feedback` | user_id、item_id、phase、value、reasons、revision_id、row_version、updated_at | value 为0～100整数；phase=expectation/after_read；最新值唯一(user,item,phase)，变更留审计事件 |
| `knowledge_read_policy` | user_id、version、rule_min、value_min、allow_personal_override、source_preferences、active_at | 启用版本唯一；显式用户修改，历史版本保留 |
| `knowledge_source_subscription` | user_id、feed_url、enabled、next_run_at、ETag、Last-Modified、scope、budget、policy_version | 首期 RSS；来源状态 ready/degraded/paused，不能无限失败 |
| `knowledge_discovery_candidate` | user_id、subscription_id、candidate_id、url_norm、body/asset引用、body_hash、extraction_state、score_snapshot、adopted_item_id、expires_at | 独立候选，无 saved_urls/workspace 自动映射；用户采用时移交不可变内容版本并记录关联 |
| `knowledge_job`（同时作事务 outbox） | user_id、kind、target_kind/id/revision、dedupe_key、payload_version、state、attempts、next_run_at、lease_token、lease_until、policy_version、error_code | UNIQUE(user_id,dedupe_key)；入队和创建目标同事务；worker 不能跨 target_kind 误写 |

不用现在就新增完整通用事件平台。首期事件只覆盖收藏、反馈修改、明确完成及任务状态。正文资产使用私有 bucket；签名 URL 短时有效，不能在可公开 CDN 缓存个人正文。

M4 后才增加 `knowledge_annotation`（版本+quote+prefix/suffix+offset、定位状态）、`knowledge_derivation`（生成内容、来源版本、生成器及用户接受状态）、个人策略建议与 PA 产物关联。两人版本首期保留文章级文本笔记，不承诺复杂划线定位。

### 事务、并发与兼容桥

新路径采用数据库 RPC 一个事务完成：验证收据幂等键 → 解析用户范围 URL/外部ID别名 → 复用或新建实体 → 写正文/链接元数据 → 写收据 → 尝试首次主动收藏事件 → 插入 job → 必要的 saved_urls 兼容投影。任一步失败则不返回 durable=true。

对相同规范化 URL 使用唯一别名插入作为并发仲裁；冲突方重新读取已解析实体，不能以“先查后插”避免不了的竞态重复计数。内容哈希只是辅助信号，标题相同不能自动合并不同来源。发现候选的采用在同事务内更新 adopted_item_id；重复采用得到同一个实体。

对于两个已经存在的实体，不在首期自动跨平台语义合并。日后合并必须锁定双方、重挂收据和事件、保留审计、重算热力图并显示修正；有冲突的人评分/笔记不静默覆盖。

已核实 `knowledge/supabase.js` 中 saved_urls 与 articles_queue 均经Supabase `.from()` 写Postgres，因而可纳入同库事务，不是未知的外部存储。改造不能永久留下两个canonical写入口：先把旧/新路径的身份解析收敛到同一RPC，旧路径保留同步提取/物化行为和兼容响应，独立标legacy_unknown。事务的saved_urls与articles_queue兼容列/非空约束在staging核对后实现；任何Notion或文件投影都在事务外由outbox执行。

物化占位必须有 `waiting_for_body` 与超时到期分支；complete/failed/blocked时转ready，worker不在线而超时到期也可写链接笔记。后续正文到达再幂等更新，避免无限等待。旧消费者暂不懂占位时不得启用异步响应；需升级物化消费者并用T11/T26验收。

别名竞争采用事务锁或savepoint+唯一插入处理：冲突方回滚本事务新建的空实体，再复用已提交胜者，不留下孤儿。规范化升级先查仍有效的旧版本别名；回填新增别名遇不同实体冲突进入待审，不批量自动合并。

request_hash 使用版本化的canonical JSON固定字段（type、来源内容、正文内容hash、意图、采集时间/时区等已确认语义字段），忽略JSON键顺序与request_id/trace等传输字段。客户端outbox冻结语义payload，重试不修改时区和正文；正文补充另用新event。缺省值由首次版本规则确定；改变捕获日期等语义应409，不能为了自愈变duplicate吞掉实质冲突。409仅对同认证用户返回原receipt_id及冲突字段类别，不泄漏内容；由UI说明已存原请求并保留新草稿。

旧路径保留原返回逻辑；其新增活动只能在实体确认后写桥接事件，且 `origin_kind=legacy_unknown` 不计主动热力图。不要靠缺字段推断历史手动行为。先只把升级过、发送事件 ID 的浏览器/Web/微信入口计入新热力图，UI 说明开始统计日期和已接入渠道。

### 身份与日期

客户端产生 UUID `client_event_uuid` 并把原请求保存在 outbox；重试不得换 UUID。`captured_at` UTC + IANA `capture_timezone`；服务端用二者计算冻结的 local_date。无有效时区则用账户时区并记录 `timezone_source=account_fallback`。时间明显在未来（>5分钟，建议阈值）时返回可解释的校正标记并使用服务器日期；允许正常离线历史事件，不把批量导入假扮离线。热力图按冻结日期聚合。

可恢复移除只变 removed_at；再次收藏不增加首次事件。彻底删除由专门删除流程清理正文、资产、别名、反馈和个人活动，撤销搜索/缓存；之后重存可以算新收藏。删除进行中用短期删除操作记录阻止正在执行的 worker 复活资料；完成后清理带私人标识的操作记录，日志只保留不含内容的处理统计。Obsidian 是单独的持久副本，UI 必须明确云端删除不会自动删除本地原笔记，除非用户另外选择并授权同步删除。

删除后重放采用账户级 `capture_epoch` 防护，不永久保存逐文章墓碑：新版提交绑定设备已获知epoch，彻底删除事务递增epoch；旧epoch返回409 `CAPTURE_EPOCH_CHANGED`。客户端停止自动重放并让用户核查本机待同步项，不能后台改epoch重发。未删除的旧待同步资料也会需要重新确认，这是明确的UX代价；新用户主动操作才能取得新event/epoch。旧客户端不具备epoch能力，启用强删除前必须升级生产者并停用该账户legacy捕获凭据；否则UI不能承诺防止旧客户端重建。将其设为删除功能发布前的契约门，数据库保留账户epoch不含资料标识。

epoch读取/检查必须在ingest事务内，和erase在同一账户行上串行锁定；一次幂等erase（含批量）只增一次。微信等中继也必须升级：第一次接受可信源事件时绑定消息ID、原始发生时间、epoch，后续重试沿用冻结载荷；不允许收到旧投递后临时读取新epoch冒充新事件。没有已有receipt且可信原始时间早于账户epoch变更时间的迟到中继事件进入核查，不自动创建。未升级中继属于强删除防重放门的阻断项，不能假定它与扩展outbox一样工作。

兼容旧路由是迁移期要求；对启用强删除的账户，先完成所有生产者升级并停用其legacy捕获凭据，之后不需要每次删除都轮换token。不得在有无法停用的legacy共享凭据时声称已实现完整防重放。保留期间允许旧捕获，但该账户的强删除功能不可宣布就绪；界面与发布清单显示这一依赖。

### 短链接身份尚未解析时

收据事务不能发网络请求。对只有不稳定短链接的输入，先持久化receipt和provisional item，响应 `identity_state=pending_resolution`、`first_manual_collection=null`；暂不写已确认首次事件、不增加热力图，UI显示“已收藏，正在确认是否重复”。worker取得经验证的同平台stable ID后，在一个事务内仲裁别名、重挂本次收据、创建唯一首次事件；若目标新实体无任何用户数据，可回收该空实体。若已有本人反馈/笔记，不自动丢弃或覆盖，进入显式身份冲突处理，pending计数继续独立显示。

这是同平台标识解析，不是语义相似合并。平台ID/URL参数规则需X02～X04实际证据确定，不能照模型猜测字段直接删签名参数。受限短链解析失败允许保存资料但保持identity unresolved，不承诺精确去重；当日格子可在后台确认后增加。收据的最初响应保留，processing接口返回最新identity_state；网络重放返回同receipt并可附最新投影，不能篡改原始审计事实。

## 4. 状态契约：不可压成一个 status

| 维度 | 状态 | UI 与恢复 |
|---|---|---|
| receipt | local_pending / durable / failed | 待同步 / 已收藏 / 保存失败可重试 |
| extraction | link_only / pending / running / complete / partial / failed / blocked | “链接已存，全文待补”；失败有原因和粘贴入口 |
| scoring | not_requested / pending / running / complete / not_applicable / failed / stale | 显示等待、重试或不适用；旧分标明旧版，不冒充当前分 |
| materialization | 继续原有 materialized / pending_sync / already_exists 等 | 不占据阅读器主状态；云端可读不依赖本地落盘 |
| reader | unopened / in_progress / completed_by_user | 完成可撤销；打开30秒不自动完成 |
| value | absent 或0～100，读前/读后分别 | 未评分与0分绝不混同 |

媒体另有axis：每个image/audio资产为absent/pending/available/failed；每个OCR/transcript派生为not_enabled/pending/running/complete/partial/failed/budget_paused。`capture_method=user_supplied`是来源字段，不是完整性枚举；本人提供的完整文章仍可以按适用性评分，只是不计渠道自动完整获取成功。图像已取得而OCR未启用不能一概标“图片获取失败”。标注anchored/orphan属于独立axis，M4启用。

正文版本改变时：指向新 revision；旧 score 和标注保留其旧 revision；新分排队；队列采用当前 revision 的有效分，不能用旧正文高分让新内容入选。用户的资料级价值判断仍可见，标注“基于旧版”；不会自动覆盖为新标签训练数据。

## 5. API 设计

### 兼容入口：POST /api/knowledge-save

旧 type/content/channel 继续有效。拟新增可选请求：

```json
{
  "type": "url", "content": "https://example.com/article", "channel": "chrome_clipper",
  "capture": {
    "contract_version": 2, "client_event_uuid": "cf267e8b-5409-4a01-a2aa-652447f43bf1", "capture_epoch": 1,
    "captured_at": "2026-09-13T10:00:00Z", "capture_timezone": "Asia/Shanghai",
    "intent": "manual", "processing_mode": "async",
    "supplied_body": {"format": "markdown", "text": "用户明确提交的正文", "coverage": "full_page"}
  }
}
```

intent 只是请求意图；服务端结合凭据与入口决定 origin_kind。系统 worker 不得凭 intent=manual 计数。客户端声称 full_page 不等于提取校验 complete，必须检测登录页、摘要截断等。正文请求大小首期建议最大2MiB，超过走文件上传流程（后续），不能静默截断后按全文评分。

新增响应字段并保留 status/title/path 等旧字段：

```json
{
  "status": "queued",
  "capture": {"receipt_id": "uuid", "durable": true, "first_manual_collection": true, "local_date": "2026-09-13"},
  "canonical": {"content_item_id": "uuid", "canonical_id": "uuid", "source_url": "https://example.com/article"},
  "processing": {"extraction": "pending", "scoring": "not_requested", "revision_id": null},
  "materialization_state": "pending_sync",
  "links": {"reader": "/knowledge?item=uuid", "processing": "/api/knowledge/items/uuid/processing"}
}
```

这里 queued 仍表示原有物化排队；**必须实际写入物化队列占位并有消费者能等待正文或写链接笔记**，不能用 queued 代指评分任务。异步模式灰度期间先验证此兼容桥；无法满足则保持同步路径，不发布名义上的快速收据。接入SDK时以现有字段命名为准，示例中的新嵌套 canonical 不替换现有顶层 metadata。

### 同步收据 `receipt`（已实现）

`POST /api/knowledge-save` 的同步成功响应（旧保存、渠道导入、IMA 导入、旧采集 RPC 适配）在不改动任何现有键的前提下新增顶层对象 `receipt`：`version/path/status`、五个相互独立的标识（`saved_id`、`canonical_id`、`content_item_id`、`revision_id`、`source_version_id`）、`source_url/canonical_path/saved_at/external_id`、`materialization_state`、`duplicate`、`links`（仅由配置的 `APP_URL` 构造）与 `provenance`（每个非空键来自 `rpc|row|derived`）。请求体拷贝回来的值一律为 `null`。机器可读定义见 `apps/web/app/api/lib/knowledge/save-receipt.schema.json`（同步导出到两个剪藏端的 `generated/`）。**它不是**本节所述的异步采集合同（`capture.contract_version 2`、`receipt_id/durable`），协议 v2 响应与所有错误响应不含 `receipt`。规格：`docs/superpowers/specs/2026-10-23-knowledge-save-receipt-v2-design.md`。

### 新接口（拟新增）

| 接口 | 请求/返回 | 身份、并发及分页 |
|---|---|---|
| GET `/api/knowledge/items` | scope=collection、filter、cursor、limit≤50；items+next_cursor | 普通会话，固定用户范围；created_at+id 稳定游标；旧 knowledge-list 保留 |
| GET `/api/knowledge/items/:id` | 原文版本、处理状态、评分、本人值 | 同用户才返回；未知和无权限均404 |
| GET `/api/knowledge/items/:id/processing` | 状态、reason_code、next_retry_at | ETag；前台短时轮询后退避，离开页面停止 |
| PUT `/api/knowledge/items/:id/value` | phase、value、reasons、based_on_revision_id、expected_version、event_uuid | 乐观锁；409 返回 current_version，不覆盖本地草稿 |
| PUT `/api/knowledge/items/:id/reading` | progress 或 explicit_complete/reopen，expected_version | 完成用显式事件；progress 单独合并，不能把撤销完成顶回去 |
| GET `/api/knowledge/reading-queue` | scope=collection 或 discovery；policy_version、cursor | 两范围不混合；返回 inclusion_reason、score_version |
| GET `/api/knowledge/activity` | from、to，首期最多366天 | 冻结 local_date+count+counting_version；可查询当日资料 |
| GET/POST `/api/knowledge/sources` | URL、enabled、limits、processing_policy | 自己的来源；首次配置先测试连接，未通过不启用计划 |
| GET `/api/knowledge/discovery` | 达标候选、状态、来源健康、cursor | 不走 saved_urls/默认个人检索 |
| POST `/api/knowledge/discovery/:id/adopt` | event_uuid、时间时区 | 内部调用同一 canonical ingest 事务；重复返回已有收据 |
| POST `/api/knowledge/items/:id/reprocess` | stage、revision、event_uuid | 同一阶段只允许一个有效任务；返回202操作ID，不复用 saved/queued |
| GET/PUT `/api/knowledge/read-policy` | 当前/候选策略，expected_version | 保存新版本，显式启用；不原地改历史分 |

新增写 API 错误格式 `{error:{code,message,retryable,request_id,current_version?}}`；400坏参数、401未登录、404不可访问、409版本或幂等冲突、413过大、429配额、503暂时不可用。旧 API error 格式不强改。游标必须绑定用户、过滤器与排序版本，失效返回 `CURSOR_EXPIRED` 并允许刷新；日期查询以 ISO 日期严格验证。

实施还需以下辅助接口：POST `/items/:id/remove`、`restore`、`erase`与GET `/operations/:id`（幂等删除与进度）；GET `/items/:id/revisions`；POST `/assets/upload-intent`与`/assets/:id/complete`（仅用户明确上传救援，服务端核对实际类型/大小/hash后提交）；GET/PUT `/processing-policy`（来源/模型/预算版本，修改需expected_version）；POST/GET/DELETE `/devices/capture-tokens`（签发明文只返回一次）；GET `/ops/jobs`与`/ops/worker-health`（owner运维权限）。以上路径均在 `/api/knowledge` 下，均为拟新增，具体request/response fixture在各ticket先于实现冻结。新增设备表、处理策略/预算账户/预算预留表、worker心跳表分别在对应切片落地，不能用内存变量实现限额。

### 认证升级路线

本人试用继续兼容现有 owner 集成入口；新增浏览器 Web 会话写入独立校验，不能用会话 user_id 加上不加范围的旧查询。CORS 的通配符只适用于无 cookie 的旧 bearer 路径；会话请求限同源，外源明确 allowlist，不与 credentials 通配混用。

外部邀请前新增可撤销的每设备 capture token（随机高熵、数据库只存哈希、scope=capture、绑定 user/device、到期与撤销）；不需要先实现自建OAuth授权服务器。签发必须由已登录会话确认，扩展存储其自身凭据；legacy共享 token 只映射owner、限写限流、不读取个人内容。所有知识端点按普通用户开放时必须一起审计 owner gate、workspace成员权限与service-role查询。新账号系统的 profile migration 和知识授权迁移分开验收。

## 6. 持久任务与来源处理

`knowledge_job` 是 at-least-once：ready → leased → succeeded；失败进入 retry_wait，达到5次（建议初值）进入 dead；策略撤销/资料删除进入 cancelled。Postgres事务中用行锁+`SKIP LOCKED` 领取小批任务，数据库时间生成 lease；锁跳过适用于队列消费，不用于用户列表一致性查询。[PostgreSQL 文档](https://www.postgresql.org/docs/current/sql-select.html)

建议首期每worker并发2、一次领取5、lease60秒、15秒续租；按任务deadline约束全文抓取30秒。指数退避1/5/30/120分钟并抖动；尊重 Retry-After。写结果需同时匹配 job_id+lease_token+目标revision，旧worker失去租约后不得提交。长任务将来单独队列，不能靠无限延长 Web 请求。

事务已写任务后进程崩溃仍可恢复；成功结果与任务完成同事务提交。外部LLM请求另存 provider_request_id、预算预留和请求状态；超时未知结果不直接重复扣费，先核对可用provider状态，无查询能力则记录可能重复费用并受硬预算限制。

所有worker业务写入只走受限RPC：用job_id+lease_token从DB解析user/target/revision，调用者payload不能另指定任意用户，RPC核查目标同所有者与删除状态。service-role仅存在于服务环境，维护实际使用点清单；不能用可任意伪造的session变量替代权限验证。长音频采用独立任务种类/并发池和异步provider operation，不占短任务租约；建议10分钟lease、2分钟续租，实际provider能力先验证。

预算账户按(user,provider,kind,period_start,currency)唯一，period时区在周期开始时冻结；用户改时区不重置当月预算。每job唯一预留、结算、释放，全部DB事务；超时未知外调继续占预留直到核对，不当作失败立即释放再发请求。worker heartbeat包含env/version/capabilities/last_seen，过3个预期心跳周期才显示离线，实际部署时确定周期。

RSS 首期每账户最多3源、每源每天50候选、正文2MiB、抓取间隔建议6小时，均为容量起始值，不是用户已批准套餐。优先完整 feed body，才调用既有提取器；ETag/Last-Modified 与 `next_run_at` 持久化。摘要、登录页、反爬提示不标全文完成。连续失败进入 degraded 并有最后成功时间，不通知每一篇失败。

获取任意URL要防SSRF：只允许http/https，拒绝loopback、私网、链路本地、云元数据地址；DNS解析及每次重定向复查，限制跳转、下载体积、时间，禁file/data等协议；用网络出口策略抵御DNS重绑定。提取HTML要sanitize，图片/链接加载不得执行脚本。[OWASP SSRF 指南](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)

暂停源先禁止新入队；未执行任务cancel，正在运行任务每次提交/外部调用前检查 policy_version。暂停不是撤销已经发出的请求；UI显示“正在完成的1项可能已产生费用”。配额同时覆盖用户、来源、provider，先预留后结算；达到预算暂停可选富化，已保存内容仍可阅读。

## 7. 评分与个人规则的可执行顺序

先运行适用性外层，不支持语言/领域/格式/不完整正文则 `not_applicable`；不默认为finance。适用中文长文使用已发布 Skill 2.0.0-osborn.1 固定引擎；从供应链固定SHA与配置hash，不让用户上传任意可执行JS进入worker。规则110分、Hub包94分、个人100分三个含义分别显示。

收藏精读队列的判定顺序：

1. 排除不可访问、removed、明确completed（回顾另入口）。
2. 本人指定优先 → 放入“我指定优先”，与自动达标范围分开。
3. 当前正文版本必须complete且applicable且有当前有效规则分。
4. 规则分≥rule_min（默认80），若读后本人值存在，必须≥value_min（默认75）。
5. 若用户显式允许本人高分覆盖规则门槛，则高本人值可进“我指定优先”；不会伪装成规则达标。
6. 合格候选按选定的时间/来源/主题排序，已知50中性不作负训练标签，但不满足75门槛。读前期待不能替代读后标签。

评分失败不变成0分；没有达标文章不自动降门槛。评分规则版本升级采用影子评分→用户比较→启用；个人策略更改另行版本化。M4排序器评估要按文章来源/近重复簇与时间划分训练验证，避免同文泄漏；小样本只展示样本量与实际命中，不承诺预测概率。

## 8. 可观测性与数据导出

结构化日志保留request_id、job_id、阶段、耗时、错误码与模型成本；不记录正文、私聊、令牌。用户正文搜索与embedding必须按用户/访问范围隔离，公共候选不能污染默认个人检索。

导出使用原canonical ID、source URL、revision、评分engine/config、本人反馈、来源/生成关系；Markdown frontmatter增量扩展，不覆盖用户现有正文。物化记录 version 与结果hash，重复同步不增新文件；用户本地编辑冲突留下对比副本或待处理状态。知识收集MVP的试用不以完成全套双向笔记同步为前置。
