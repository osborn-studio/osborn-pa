# `/api/knowledge-save` 统一收据（`receipt`）—— 实施规格（W11，r5）

2026-10-23，Fable 起草。上位：`AGENTS.md`（PA Cloud 是规范记忆权威；客户端只展示状态、重复、诊断与深链；"响应更丰富但不破坏现有客户端"）。本规格**只定义同步入口的补充收据**；`docs/knowledge-implementation/architecture-contracts.md` §5 描述的异步采集合同（`capture.contract_version 2`、`receipt_id/durable`、物化队列）是另一个工程（backlog P11），本文不重写它、不冒充它。

审计：Codex gpt-6.1-sol low。r1 → 9 P2（漏掉第四个响应生产者；渠道导入字段清单错误；IMA 的 `canonical.id` 语义不是 saved_urls.id；`version_id` 与 `revision_id` 不是同一标识；并非每条路径都能填满字段；渠道 duplicate 的 `materialization_state:'pending'` 与 `sync_status:'already_exists'` 自相矛盾；请求 origin 不可信；"同一字段表 + 合并"定义不清；测试可被伪造收据通过）。r2 吸收后再审 → 7 P2 / 1 P3（D 路径其实有 `canonical` 对象且字段齐全；A duplicate 的格子引用了 helper 拿不到的局部变量；C 的请求 URL 不可用于收据、B 的回落来源也须标明；路由有两个成功出口且无生产者判别；`knowledge-capture-entry.test.js:40` 整体 `toEqual` 会被新键打破；`NEXT_PUBLIC_APP_ORIGIN` 不存在，应用 `APP_URL`；测试若 mock 掉 service 则生产者可伪造；schema 要真正校验）。r3 再审 → 4 P2 / 1 P3（§4 仍写 `NEXT_PUBLIC_APP_ORIGIN`；B queued 的 `source_url/external_id` 与 C 的 `external_id` 其实来自请求体而非 RPC/行；A 路径有五处各自构造 result，只标两个构造器会漏；`new URL()` 不等于 http(s) 公开 origin；"零改动"措辞未更新）。r4 再审 → 1 P2 / 1 P3（A 路径的 `external_id` 来自请求体 `external.id` 回落（`knowledge-save.js:424,516`）而插入投影不含 `external_id`（`knowledge/supabase.js:135`、`repositories/knowledge-supabase.js:42`），duplicate 分支的 `source_url` 也可能回落到请求内容；`provenance` 行与说明矛盾）。r5 = 本文，逐条吸收。r6：待。

## 0. 现状（main 62a0a558）——四个响应生产者

| # | 路径 | 文件 | 顶层键（现状） | `canonical` 内（现状） |
|---|---|---|---|---|
| A | 旧保存（owner 直写/排队；非 owner canonical-only） | `services/knowledge-save.js` `buildCanonicalMetadata`/`buildDuplicateResult` | `ok,title,folder,tags,status,obsidian_path,canonical,lifecycle,materialization,duplicate?` | `id`(=saved_urls.id)`,canonical_id,canonical_key,identity_signal,content_item_id,source_asset_id,version_id`(=pa_source_version.version_id，普通持久化为 null)`,bridge_state,source_url,obsidian_path,canonical_path,saved_at,external_id,deep_link_candidates{web_reader,source_url,obsidian_path}` |
| B | 渠道导入（canonical ingest） | `knowledge/channel-import.js:178-218` | `ok,id,status,…,canonical,lifecycle,materialization,materialization_state:'pending',duplicate,duplicate_reason?` | 与 A 同一组键（含 `revision_id`，`version_id:null`）+ `source_url,obsidian_path,canonical_path,saved_at,external_id,deep_link_candidates` |
| C | IMA 连接器导入 | `knowledge/ima-import.js:55-62` | `ok,id`(=saved_id)`,channel:'ima',external_id,status,materialization_state:'pending'`(queued)`,duplicate_reason?,analysis?` | queued：`{id:=canonical_id, item_id, revision_id}`；duplicate：`{id:=canonical_id|null, item_id|null}` —— **`canonical.id` 在这里是去重身份，不是 saved_urls.id**，连接器把它记为 `paId`（`ima-connector.mjs:95`） |
| D | 旧采集 RPC 适配 | `knowledge/legacy-capture-adapter.js:55-64`（`knowledge_capture_legacy`，RPC 明确不返回 revision 字段：`20260920170000:151`） | 直接返回 RPC 结果：含采集/处理元数据、队列详情、`duplicate`（重复时），reader 链接为 `/knowledge/reader?item=…` | RPC 返回的 `canonical{id, canonical_id, content_item_id, source_url, canonical_path, saved_at, external_id}`（`20260920170000:100`），无 revision/version |

协议 v2 分发（`capture.contract_version 2`）不在本文范围，保持原样。

## 1. 不变量

- **I1 严格加法**：四条路径现有的每个键、每个值、每个状态码不变（含 B 的 `materialization_state:'pending'` 与 `sync_status:'already_exists'` 并存，含 C 的 `canonical.id` = 去重身份）。新内容只放在一个新的顶层对象 `receipt` 里，**不触碰**现有键。现有测试不改期望；唯一例外是对真实路由做整体 `toEqual` 的断言（已知 `apps/web/__tests__/knowledge-capture-entry.test.js:40`；它 mock 了 service，返回值无标记，按"无标记不加收据"实际不会变——若实现改动后它变了，只允许改成"去掉 `receipt` 后相等 + `receipt` 存在"，并在 PR 里列出）。
- **I2 一个嵌套对象、一张表**：`receipt` 的键集合在四条路径上**完全相同**（§2 表），值可为 `null`；`null` 表示"该路径此刻不可得"，并由 `receipt.provenance` 说明来源。
- **I3 标识各自独立、不互推**：`receipt.saved_id`（`saved_urls.id`，可变主键）、`receipt.canonical_id`（去重身份）、`receipt.content_item_id`、`receipt.revision_id`（内容 revision）、`receipt.source_version_id`（桥接 `pa_source_version.version_id`，与 A 的 `canonical.version_id` 同值）。任何两者不得互相代入。
- **I4 不编造元数据**：`saved_at`（= `saved_urls.created_at`）、`source_url`、`external_id`、`canonical_path` 只从 RPC 返回或既有行读取；拿不到就 `null`，**不用请求体或当前时间代替**。本包不新增 RPC 字段、不加查询。C 路径的 RPC 不回传 URL → `source_url` 为 null（r2 允许 `'request'` 来源，r3 撤回）。B 路径在重复行读取失败时现有代码用请求值回填 `canonical.source_url/external_id`（`channel-import.js:159-174`）：该情况生产者必须给 helper 一个内部提示（见 §3 `receiptHints`），收据把这两个键置 null 并在 `provenance` 中不列出。
- **I5 物化状态词表**：`receipt.materialization_state ∈ {materialized, pending, canonical_only, already_exists, unknown}`，由各路径的既有信号推导（§2），与旧字段并存、不改旧字段。
- **I6 链接只用配置的公开 origin**：origin = 现有配置 `APP_URL`（`apps/web/app/api/lib/settings/clipper-tokens.js:48` 已用它），经 `new URL()` 校验，**协议必须是 `http:` 或 `https:`** 且 `origin !== 'null'`，规范化为 `scheme://host[:port]`；缺失、非法或非 http(s)（`ftp:`、`file:`、`javascript:` 等）→ `links.*` 全为 null；**绝不**回落到请求的 `Origin`/`Host`/`X-Forwarded-*`（不复用 clipper-tokens 里带请求回落的 helper）。`links.reader = ${origin}/knowledge?open=<saved_id>`；路径 D 另给 `links.reader_item = ${origin}/knowledge/reader?item=<content_item_id>`。响应里永远没有令牌。
- **I7 路径策略在服务端**：`canonical_path` 来自 PA；客户端不推导。

## 2. `receipt` 字段表与各路径来源

| 键 | A 保存 | A duplicate | B queued | B duplicate | C queued | C duplicate | D |
|---|---|---|---|---|---|---|---|
| `version` | `1` | `1` | `1` | `1` | `1` | `1` | `1` |
| `path` | `'legacy_save'` | 同 | `'channel_import'` | 同 | `'ima_import'` | 同 | `'legacy_capture'` |
| `status` | 顶层 `status` 原值 | 同 | 同 | 同 | 同 | 同 | 同 |
| `saved_id` | `canonical.id` | `canonical.id`（= `duplicate.existing_id`） | 顶层 `id` | `duplicate.existing_id` | 顶层 `id` | 顶层 `id` | `canonical.id` |
| `canonical_id` | `canonical.canonical_id` | 同 | 同 | 同 | `canonical.id` | `canonical.id` | `canonical.canonical_id` |
| `content_item_id` | `canonical.content_item_id` | `canonical.content_item_id`（duplicate 构造器里为 null） | `canonical.content_item_id` | 同（可能 null） | `canonical.item_id` | `canonical.item_id` | `canonical.content_item_id` |
| `revision_id` | null（旧路径不建 revision） | null | `canonical.revision_id` | null | `canonical.revision_id` | null | null（RPC 不返回） |
| `source_version_id` | `canonical.version_id` | null | `canonical.version_id` | null | null | null | null |
| `source_url` | `canonical.source_url`（保存成功时它来自提取结果 `sourceUrl`；若生产者标记 `source_url_fallback` 则 null） | `canonical.source_url`（duplicate 构造器用 `existingRecord.url || fallbackUrl`，`:102`；生产者在走了 `fallbackUrl` 时标记提示 → null） | null（B 的 `canonical.source_url` 是请求输入的拷贝，`channel-import.js:172`，RPC 不回传） | 重复行读取成功时为行值，否则 null | null（RPC 不回传） | null | `canonical.source_url` |
| `canonical_path` | `canonical.canonical_path` | 同 | 同 | 同 | null | null | `canonical.canonical_path` |
| `saved_at` | `canonical.saved_at` | `canonical.saved_at`（= `duplicate.saved_at`） | `canonical.saved_at` | 同（查不到为 null） | null | null | `canonical.saved_at` |
| `external_id` | null（A 的 `canonical.external_id` 是请求 `external.id` 的拷贝，`:424,516`，而插入/覆写投影不写 `external_id`） | `canonical.external_id` 仅当来自 `existingRecord.external_id`，生产者按来源打提示 | null（请求输入的拷贝） | 重复行读取成功时为行值，否则 null | null（顶层 `external_id` 是请求输入的拷贝，`ima-import.js:55`；URL 重复可能复用外部身份不同的行） | null | `canonical.external_id` |
| `materialization_state` | `materialized`/`pending`/`canonical_only` 按 `materialization.sync_status` | `already_exists` | `pending` | `already_exists` | `pending` | `already_exists` | `unknown` |
| `duplicate` | null | `{behavior, existing_saved_id, reason}` | null | 同 | null | `{behavior:'reuse_existing', existing_saved_id, reason}` | 重复时从 RPC `duplicate` 映射，否则 null |
| `links.reader` | 按 I6 | 同 | 同 | 同 | 同 | 同 | 同 |
| `links.reader_item` | null | null | null | null | null | null | 按 I6 |
| `provenance` | 每个非 null 键的来源：`'rpc'|'row'|'derived'` | 同 | 同 | 同 | 同 | 同 | 同 |

`provenance` 是 `{键: 来源}` 对象，只列非 null 键，取值枚举 `'rpc'|'row'|'derived'`；schema 用 enum 拒绝其他值（含 `'request'`）。凡生产者用请求输入回填的值，收据一律 null 且不出现在 `provenance`。

## 3. 变更

- 新模块 `apps/web/app/api/lib/knowledge/save-receipt.js`：`attachReceipt(result, {origin})` 返回 `{...result, receipt}`，**只新增** `receipt` 键（浅层新增一个键，不合并、不递归、不改任何旧键）；路径判别与回落提示来自 result 上的**不可枚举**属性 `result[RECEIPT_META]`（`Symbol.for('pa.receipt-meta')`，`Object.defineProperty(..., {enumerable:false})`，因此不进入 JSON、不影响任何现有 `toEqual`）：`{producer: 'legacy_save'|'channel_import'|'ima_import'|'legacy_capture', hints: {source_url_fallback?: true, external_id_fallback?: true}}`（A 的五处构造按各自是否走了 `fallbackUrl` / `external.id` 回落打提示）。生产者各自打标，**每一个 `return { result }` 都经过同一个包装函数** `tagResult(result, producer, hints)`（放在 `save-receipt.js` 里导出）：`services/knowledge-save.js` 的五处构造（`:91` duplicate、`:260` skip、`:291` ask、`:411` URL 保存、`:503` 文本保存）、`channel-import.js`（含"重复行读取失败"提示）、`ima-import.js`、`legacy-capture-adapter.js`；`runtime/composition.js` 不再需要判别（标记随 result 走）。缺少标记的成功响应 → 不加 `receipt`，`console.warn('[knowledge-save] receipt_meta_missing')`，永不抛错；§4 的测试对每条成功分支断言 `receipt` 存在，所以漏标会被测出。
- 调用点：`route.js` **两个**成功出口都调用 `attachReceipt`：个人令牌 IMA 出口（`:147`）与通用出口（`:239`，在 `autoAnalyze` 之后）；协议 v2 分发（`:159`）与所有错误响应不加。
- JSON Schema `apps/web/app/api/lib/knowledge/save-receipt.schema.json`（`receipt` 对象：必需键齐全、每键类型 `string|null` 等，`additionalProperties:false`）；`scripts/export-domain-artifacts.mjs` 增加导出此 schema 到 `apps/clipper-chrome/generated/` 与 Safari 资源（现有 `--check` 覆盖它）；剪藏端代码不变。
- `docs/knowledge-implementation/architecture-contracts.md` §5 增加一小节"同步收据 `receipt`（已实现）"并指明它不是异步合同。

## 4. 测试

- `apps/web/__tests__/knowledge-save-receipt.test.js`：用**真实路由 + 真实 composition + 真实生产者**，只 mock 数据库/网络边界（Supabase client 的 `rpc/from`、fetch），跑四条路径（含个人令牌与环境令牌两种 IMA 分发、B 的 A 回落与重复行读取失败分支） × {saved/queued, duplicate, needs_decision, canonical-only, 桥接 `bridge_state` 两种}，fixture 里 saved/canonical/item/revision/version 五个 id 各不相同，断言 `receipt` 每个键的值与来源，`null` 必须对应表里的 null 格，每个收据用 schema **真正校验**（仓库若无 JSON Schema 校验器则在测试里写一个覆盖 type/enum/required/additionalProperties 的最小校验器，并加反例：错误枚举、嵌套多余键、错误类型必须失败）；现有顶层键逐字节不变（去掉 `receipt` 后与原响应相等）；错误响应与协议 v2 响应没有 `receipt`；`APP_URL` 未设 / 非法 / `ftp:`、`file:`、`javascript:` → `links.*` 全为 null；合法 `https://…` → 用它；设置 `NEXT_PUBLIC_APP_ORIGIN` 或任何其他变量不起作用；带敌意 `Origin`/`Host`/`X-Forwarded-Host`/`X-Forwarded-Proto` 的请求不改变链接；C 路径 URL 重复且既有行外部身份不同时 `external_id` 为 null；A 路径用与真实插入投影一致的 fixture（`knowledge/supabase.js:135`、覆写 `repositories/knowledge-supabase.js:42`）：保存/覆写后 `external_id` 为 null，外部身份重复且既有行无 URL 时 `source_url` 为 null，`provenance` 不含这些键；协议 v2 分发的响应没有 `receipt`（保持原样）。
- 连接器：`ima-connector` 的 `safePaId` 单测断言仍取 `canonical.id`，新键存在不影响。
- 导出器：`node scripts/export-domain-artifacts.mjs --check` 通过。
- DB harness：不新增（无 SQL）。信任边界门：零差异。

## 5. 不做

- 不改 RPC、不加查询、不改去重/物化语义、不改剪藏 UI、不改异步合同、不改路径策略。

## 6. 文件所有权

`apps/web/app/api/lib/knowledge/{save-receipt.js,save-receipt.schema.json}`、`apps/web/app/api/knowledge-save/route.js`、`scripts/export-domain-artifacts.mjs`、`apps/clipper-*/generated/*`（生成）、`apps/web/__tests__/knowledge-save-receipt.test.js`、`docs/knowledge-implementation/architecture-contracts.md`。

## 实现记录（W11 实施，2026-10-23）

按规格 r5 实现，无结构性偏离。实现层面的取舍：

1. **`note://` 占位符**：文本笔记在 `saved_urls.url`（NOT NULL）里存的是生成的 `note://…` 占位 URL，A 路径的插入投影会把它返回。收据把 `note://` 前缀视为"不是来源 URL"→ `source_url:null`（渠道导入的既有 `legacyResult` 已按同一规则处理；旧响应键 `canonical.source_url` 不变）。A、B（重复）、D 三处统一用同一个 `sourceUrl()`。
2. **`provenance` 的范围**：除数据键外，也列出非空的 `version/path/status/materialization_state/duplicate/links`（来源 `derived`）；`propertyNames` 枚举限定 schema 中允许出现的键。
3. **A 路径 `external_id`**：保存/覆写一律 `null`（投影不写 `external_id`）；仅 duplicate 分支采用既有行的值，并保留 `external_id_fallback` 提示位以便将来的生产者声明回落。
4. **提示位**：A 的五处构造设置 `source_url_fallback`（`savedRecord?.url` / `existingRecord?.url` 缺失而回落到请求内容时）；B 在重复行读取失败时设置 `source_url_fallback` 与 `external_id_fallback`。
5. **测试**：使用仓库已有的 `ajv`（apps/web 依赖）校验 schema，而非自写校验器；LLM 传输（`callLLM`）与本机"遗留消费者退休标记"（家目录文件）作为边界被替换，其余（路由、composition、各生产者、仓储、canonical-store）均为真实代码，Supabase 由按列投影的内存假库替代。
6. 现有测试未改动（`knowledge-capture-entry.test.js:40` 因 service 被 mock、结果无标记而不受影响）。
