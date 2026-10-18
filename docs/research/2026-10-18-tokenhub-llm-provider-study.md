# TokenHub 学习笔记：大模型配置与供应商接口调通（2026-10-18）

来源：https://github.com/astaxie/TokenHub ，浅克隆在 `~/Developer/CodeX/_study/TokenHub`（HEAD 52aafeb，只读，未运行任何代码）。
对照对象：PA `apps/web/app/api/lib/llm/`（providers.js / known-models.js / models-list.js / client.js / admin.js）。

## 一、TokenHub 怎么配置一个供应商

三层表（`backend/internal/server/types.go`）：

| 层 | 作用 | 关键字段 |
|---|---|---|
| `Provider` | 一个供应商 | type（适配器类型）、base_url、api_key（`json:"-"`，永不返回）、priority、headers、options |
| `ProviderResource` | 同一供应商下的一个账号/一把 key | 自己的 base_url/api_key、权重、RPM/TPM、并发上限、熔断状态（failure_count / cooldown_until） |
| `ModelRoute` | 对外模型名 → 供应商 + 上游模型名 | priority、weight、quality/cost score、sticky session |

**160 个供应商预设全是数据，不是代码**：`data/builtin-plugins/providers/<id>/plugin.yaml` + `catalog.json`。
Moonshot、智谱、MiniMax、OpenRouter、Ollama 等都声明 `host_adapter: openai_compatible` 加一个 `default_base_url`；真正的代码适配器只有 openai / openai_compatible / anthropic / gemini / azure / deepseek 等十来个。
`catalog.json` 用 models.dev 格式：`limit.context / limit.output`、`cost.input / output / cache_read`（美元每百万 token）、`modalities`、`reasoning`、`tool_call`、`structured_output`。

**密钥**：AES-GCM 加密后存库，前缀 `enc:v1:`，密钥来自环境变量 `TOKENHUB_SECRET_KEY`（`store_helpers.go:136`）。响应里不是打码而是直接清空；PATCH 时空字符串 = 保留原 key，`clear_api_key: true` 才清除（`store_providers.go:145`）。

**超时不按供应商配**：流式空闲超时是全局环境变量，测试连接固定 15 s，巡检 2 min。

## 二、怎么和各家接口调通

- 适配器接口 `ProviderAdapter { Chat, ChatStream, Responses, Embeddings }`（`providers.go:17`），可选能力用类型断言探测：`ProviderHealthProber`、`ProviderResourceModelCataloger`、`ProviderImageGenerator`…
- 每种适配器带一份**策略记录**（`adapter_registry.go`）：是否必须 key、哪些 header 由适配器托管（用户不能覆盖）、模型发现的 path / 鉴权方式 / query 参数名 / 额外 header、错误画像、默认 base_url。
- Anthropic 适配器：OpenAI 格式 → `/v1/messages`（抽 system、工具、thinking），`x-api-key` 或 bearer 可选，`anthropic-version` 默认 2023-06-01 可在 options 覆盖；SSE 回译成 OpenAI chunk；用量 = input + cache_creation + cache_read，5 分钟/1 小时缓存写分开记。
- Gemini 适配器：`{base}/models/{model}:generateContent?key=`，流式用 `:streamGenerateContent?alt=sse`；函数声明 schema 要清洗。
- DeepSeek 单独一个适配器，只为保留 `reasoning_content` 回传；Azure 则强制剥掉。
- OpenAI 兼容流式一律带 `stream_options.include_usage: true`，否则拿不到 usage。
- 上游错误体先脱敏（OpenAI 会把打码 key 回显在错误里），再分类。

## 三、测试连接与健康

两条路：

1. **保存前的草稿测试** `POST /api/admin/providers/test-connection`（`admin_providers_http.go:634`）：拿未保存的表单，只做一次 `GET {base}/models`（按适配器策略决定鉴权），返回 `{healthy, latency_ms, models_count}`。不发聊天请求。前端拿到结果直接预填模型列表。
2. **已保存供应商的探测** `POST /providers/{id}/test`：逐个 resource 探测；实现了 `ProviderResourceProber` 的才发一条真实小请求（可选模型、prompt、reasoning_effort），其余还是模型发现。结果写进 `ProviderObservation`。

巡检：每 5 分钟一次集群租约任务，最多 4 个并发（`provider_monitoring_scheduler.go`）。

熔断：连续失败超过阈值后冷却窗口指数翻倍到上限（`provider_resource_recovery.go:87`）；冷却期间用带条件的 UPDATE 只放一个"半开"试探请求；只有真正成功才关熔断，客户端断线不算。**不会自动禁用供应商**，只是停一会。

## 四、模型发现与目录合并

- `GET /models` 走 SSRF 防护，响应体上限 5 MB，空列表视为错误。
- 上游模型归一化成 `ProviderCatalogModel`（上下文、每百万 token 价格含缓存档、模态、能力）；内置供应商的元数据从 `catalog.json` 补。
- **导入 ≠ 发布**：选中的模型先进 `ProviderModel` 库存（带 source、last_seen_at），对外可见还要再建 `Model` + `ModelRoute`。

## 五、错误分类与故障转移

`classifyProviderStatus`（`provider_error_classification.go:70`）：

| 上游状态 | 对外 | 处置 |
|---|---|---|
| 400 / 422 / 413 | 原样 | Client：不转移 |
| 401 / 403 | 502 `provider_auth_error` | AuthBroken：转移 |
| 402 | 502 | QuotaExhausted：转移 |
| 404 | 502 `provider_model_not_found` | ModelUnsupported：未绑定会话时转移 |
| 408 / 429 / 502 / 503 / 504 / 5xx | 504 / 429 / 原样 / 502 | TransientSame：未绑定会话时转移 |

把上游 401 变成 502 是刻意的：调用方不该误以为是自己的网关 key 错了。内容策略拒绝（content_filter）既不转移也不计入熔断——换一家也会拒。
每次尝试单独计价（`gateway_http.go:796`），失败那次烧掉的 token 也记账；`UsageRecord` 区分 input / cached / cache_write_5m / cache_write_1h / reasoning / audio。

## 六、前端配置流程（`frontend/features/admin/`）

目录卡片选供应商 → 只填 API Key（标题就写"仅需 API Key"，带显隐和"获取 Key"文档链接）→ 测试连接（显示 ✓/⚠ + 毫秒；改任一连接字段即作废旧结果；成功后若尚未选模型则自动刷新列表）→ 搜索式开关选模型（`对外名 ← 上游 id · 系列 · 成本`）→ 保存。
高级项折叠：priority、鉴权模式、system prompt 变换、自定义 header（托管 header 会被拒）。
其他：批量导入 key（最多 200 行，207 返回逐行错误）、OAuth 账号续期/配额重置、SSRF 被拦时错误直接列出被拦 IP 和代理设置步骤（`resources/provider-network-errors.ts`）。

## 七、PA 已经一致的地方

- PA 的 `PROVIDERS` 目录就是"预设即数据"的思路，只是放在代码里；key 只在 Vercel 环境变量（比 TokenHub 加密存库更保守，符合 design §5）。
- `models-list.js` 的 `GET /models` 刷新、1 MB 流式上限、10 分钟缓存，与 TokenHub 的草稿测试本质相同。
- `errors.js` 的 `httpClass` + `FALLBACK_CLASSES`、`client.js` 对 auth/bad_request 跳过该供应商，与 TokenHub 的 disposition 一致；PA 的 Gemini 适配器也把 thoughts 计入输出 token。
- `testModel` 发真实的一词请求并校验 `response_model`，比 TokenHub 默认只 GET /models 更严格。

## 八、建议 PA 借鉴（按性价比排序）

1. **把 `known-models.js` 的数据来源换成 models.dev 格式 JSON**。TokenHub 160 个 `catalog.json` 直接给出上下文、输出上限、价格（含 cache_read）、是否 tool_call / structured_output。PA 可以写一个脚本从 models.dev 拉指定供应商生成 `known-models.json`（保留 PA 自己的 `response_model_verified_at`、`hint`、人民币价），不再手敲。
2. **模型发现改成按协议的策略记录**，而不是 `models-list.js` 里写 if gemini：`{ path, auth: 'bearer'|'header'|'query', headers }` 放进 `providers.js` 的 entry。将来加 Anthropic 协议（`/v1/models` + `anthropic-version`）只改数据。
3. **测试连接分两级**：轻量级 `GET /models`（已有，叫"刷新模型列表"）与现在的真实调用测试分开展示：卡片顶部给 `连接正常 · 123 ms · 48 个模型`，模型行再给真实调用结果。现在的"测试连接"按钮语义上是真实调用，可以在文案里讲清。
4. **冷却而非禁用**：PA 的 fallback 是每次调用内跳过失败供应商；若将来要跨调用记忆失败，照 TokenHub 做"指数冷却 + 单个半开试探"，不要自动把模型 `enabled=false`。
5. **错误文案给动作**：参考 `provider-network-errors.ts` 和 `i18n/provider-connection.tsx`，PA 的 `shared.js explain()` 已有雏形，可以把 401/402/404 的说明分别指向"去 Vercel 换 key / 去充值 / 该账号没有此模型，刷新列表"。
6. **流式带 `stream_options.include_usage: true`**（已核实：PA `client.js:139` 注明流式无 usage，预留额度一直挂到对账）。OpenAI 兼容供应商在请求里加这个字段后，最后一个 chunk 会带 usage，流式调用就能当场结算，不必等对账。Gemini 的流式 chunk 本来就带 usageMetadata。
7. **上游错误体脱敏**：PA 已不透传上游文本（design §6），保持；若以后要把上游错误片段显示给所有者，先做 TokenHub 那种 key 回显清洗。
8. **一个值得核对的事实**：TokenHub 的 MiniMax 预设 base_url 是 `https://api.minimaxi.com/anthropic/v1`（Anthropic 兼容路径），PA 用的是 `https://api.minimaxi.com/v1`（OpenAI 兼容路径）。两者官方都提供，但请在生产 `/settings/llm` 对 MiniMax 按一次"刷新模型列表 + 测试"确认 PA 的路径可用。

不建议借鉴：按供应商建表存加密 key（PA 的"key 只在部署环境"更简单也更安全）、ProviderResource 多账号加权（PA 单所有者用不上）、集群租约巡检（Vercel 无常驻进程，PA 已有 scheduler 槽位可复用）。
