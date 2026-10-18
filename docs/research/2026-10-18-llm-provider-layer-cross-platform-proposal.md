# 跨应用 LLM 供应商配置层：调研与提案（讨论稿）

2026-10-18。起因：owner 提出"LLM provider 配置能不能做成一个适配层，网页版、macOS Swift 版、Vox Agent 的 mac/Windows 版都能用"。本文是调研结论和一个可讨论的架构提案，**不是**已定规格。配套：`2026-10-18-tokenhub-llm-provider-study.md`（TokenHub 学习）、`docs/superpowers/specs/2026-10-18-llm-provider-learnings-design.md`（PA 五项改进，已过 Codex 三轮，实现中）。

## 1. 现状：同一件事已经写了四份

| 应用 | 语言 | 供应商目录 | 适配器 | 密钥 | 模型默认值 | 测试/资格 |
|---|---|---|---|---|---|---|
| PA（web） | JS/Next | `lib/llm/providers.js` 12 家，protocol = openai_compatible / gemini（原生） | `buildRequest / parseResponse` + 流读取器 | Vercel env | `known-models.js` 手敲（本次改为 models.dev 生成） | `list_models`（GET /models）+ 模型真实调用，配额 60/h |
| Vox Agent macOS | Swift | `LLMProvider` enum 13 家（含 Doubao、Ollama）；Gemini 走 OpenAI 兼容路径 `/v1beta/openai` | `OpenAICompatibleLLMConfig<Tag>` + `ClaudeChatClient` | Keychain | enum 里的 `modelOptions` 手敲 | — |
| Vox Agent Windows | Python engine + Tauri | allowlist resolver 5 家（OpenAI、Qwen、Doubao、自定义兼容端点、Ollama）+ Claude | 一个 chat-completions 客户端 + Anthropic Messages | OS 凭据库 | 默认模型常量 | `provider-qualifications` 读模型（contract `2026-07-19.2`，三轴：support / readiness / probe_status） |
| TokenHub（学习对象） | Go | 160 个 `plugin.yaml` 预设 | 按协议族的适配器 + 策略记录 | AES-GCM 入库 | `catalog.json`（models.dev 格式） | 草稿 GET /models + 保存后真实探测 |

已经出现的分歧：Gemini 一边原生、一边兼容路径；MiniMax 一边 `/v1`、TokenHub 预设 `/anthropic/v1`；模型名与价格四处手敲、各自过期。

## 2. 社区怎么做（可核对的证据）

**数据层有事实标准。**
- models.dev（opencode 用它建目录）：TOML 按供应商/模型组织，生成 `api.json`。供应商字段 `name / env / npm / api / doc`；模型字段 `limit{context,input,output}`、`cost{input,output,reasoning,cache_read,cache_write}`（USD/百万 token）、`modalities{input,output}`、`reasoning / tool_call / structured_output / attachment / temperature`、`release_date / last_updated / knowledge`、`status`、`base_model` 继承、`canonical_model_id`。模型 id 与 AI SDK 一致。
- LiteLLM `model_prices_and_context_window.json`：`litellm_provider`、`mode`、`max_input_tokens`（缺省回落 `max_tokens`）、`aliases`、`supports_*` 能力位、`deprecation_date`。更偏计费侧。

**适配层接口有事实标准（TS）。** Vercel AI SDK `ProviderV4 / LanguageModelV4`：`doGenerate / doStream`，返回 content parts（text / tool-call / reasoning / file / source）、`usage{inputTokens, outputTokens, totalTokens, reasoningTokens?, cachedInputTokens?}`、`finishReason ∈ {stop, length, content-filter, tool-calls, error, other}`、warnings；`@ai-sdk/openai-compatible` 一个工厂覆盖绝大多数供应商。

**客户端把"注册表"做成独立包。** Cherry Studio `@cherrystudio/provider-registry`：`data/providers.json + models.json + provider-models.json`，Zod schema 是唯一真源；供应商按**端点类型**配置 `endpointConfigs{ 'openai-chat-completions' | 'anthropic-messages' | … → { adapterFamily, baseUrl, reasoningFormat.wire(字段改写操作) } }`；`EndpointDialect{ streamOptions, developerRole, reasoningSummary }` 描述一个主机对同一协议的偏差；`AuthConfig` 是判别联合（api-key / oauth / iam-aws / …）；`availableInEditions: ['global','cn']`；`compat/v1,v2,v3-validator` + 兼容性基线脚本保证旧客户端读新数据不炸；`creators/*.ts` 从上游生成。
LobeChat `@lobehub/model-runtime`：`runtimeMap` + `openaiCompatibleFactory / anthropicCompatibleFactory` + `RouterRuntime`（同一供应商多 SDK 通道，`sdkType: 'openai' | 'anthropic'`），模型卡与定价在独立包 `model-bank`。

**Swift 侧同样三件套。** SwiftLLMKit：`LLMProvider` 协议 `send(messages:tools:)`；目录 = `/models` ∪ 内置元数据 ∪ LiteLLM ∪ 用户覆盖；密钥只进 Keychain；`ModelProber` 探真实能力。AnyLanguageModel（Hugging Face）：与 Apple FoundationModels 同形的接口覆盖 OpenAI/Anthropic/Gemini/Ollama/MLX。

**Vox Agent 自己已经写下两条好原则。** `provider-qualification-contract`：资格是证据不是凭据存在；`support / readiness / probe_status` 三轴，`configured_unverified` 直到显式探测；响应永不含凭据。`windows-shared-llm-provider-routing`：一个 allowlist resolver + 一个有界客户端；自定义端点只收有界 HTTPS 且不带凭据/查询串；错误只含供应商和 HTTP 状态。

## 3. 从这些实践里抽出的共同骨架

1. **事实是数据，不是代码。** 供应商、端点、模型、价格、能力都是版本化、可生成、带 schema 校验的 JSON；代码只认协议族。
2. **适配器按协议族，不按供应商。** 四个族基本够：`openai-chat-completions`、`openai-responses`、`anthropic-messages`、`gemini-generateContent`（Ollama 走 openai 兼容）。供应商 = 协议族 + baseUrl + 鉴权方式 + 方言开关。
3. **一家供应商可有多个端点。** 智谱 / Moonshot / MiniMax 同时提供 OpenAI 与 Anthropic 端点，思考格式只在某一端可用。
4. **密钥永远在平台的 secret store**（Vercel env / Keychain / Windows 凭据库）。注册表只写"需要哪个 secret id"。
5. **配置 ≠ 证据。** 三轴状态；探测显式、有成本、留证据。
6. **两级测试。** 目录级 GET /models（无成本）与模型级真实调用分开。
7. **统一错误分类 + 处置。** auth / quota / model_unsupported / rate_limited / transient / client / policy；每类标明可否转移、是否计入熔断。
8. **统一用量结构。** input / output / total / reasoning / cached_input + 成本，按每次尝试计。
9. **兼容性承诺。** schema 只加不减，旧客户端能读新数据，有兼容测试。

## 4. 提案：三层 + 一包（草案）

```
L0  osborn-llm-registry        纯数据：providers.json / models.json / JSON Schema / 生成脚本 / 兼容测试
                               npm 包 · SwiftPM 资源包 · Python 包 —— 同一份 JSON
L1  adapters（每种语言一份，薄） 四个协议族：buildRequest · parseResponse · parseStreamEvent · listModels · classifyError · usageOf
                               用同一套 golden fixtures（请求/响应/流/错误 JSON）在 JS / Swift / Python 跑同一组断言
L2  应用层（各 app 自己）        密钥存储 · 配置持久化 · 任务→模型路由 · 预算与计费 · UI
                               UI 状态词汇共用：support / readiness / probe_status + 两级测试文案
```

### L0 `providers.json` 的一条（示意，字段名尽量沿用 Cherry / models.dev 已有命名）
```json
{ "id": "zhipu", "label": { "zh": "智谱 GLM", "en": "Zhipu GLM" }, "region": "cn", "editions": ["cn", "global"],
  "secret": { "id": "zhipu", "env": ["ZHIPU_API_KEY"] },
  "auth": { "type": "api-key", "header": "Authorization", "prefix": "Bearer ", "required": true },
  "endpoints": {
    "openai-chat-completions": { "baseUrl": "https://open.bigmodel.cn/api/paas/v4", "dialect": { "streamOptions": true } },
    "anthropic-messages":      { "baseUrl": "https://open.bigmodel.cn/api/anthropic" } },
  "defaultEndpoint": "openai-chat-completions",
  "discovery": { "endpoint": "openai-chat-completions", "path": "/models" },
  "modelsSource": { "modelsdev": "zhipuai" },
  "links": { "docs": "https://docs.bigmodel.cn/", "apiKey": "https://open.bigmodel.cn/apikey/platform" } }
```
`models.json` 直接用 models.dev 的模型形状 + 我们的 `overrides`（核验过的返回名、人民币官方价、中文提示），由现在的 `llm-known-models-sync.mjs` 扩展生成。

### L1 契约（语言无关的描述，三语言各实现一次）
- `buildRequest(endpoint, model, messages, params, secret) → { url, headers, body }`
- `parseResponse(endpointType, json) → { text, finish, usage, responseModel, refusal }`
- `parseStreamEvent(endpointType, frame) → { delta?, finish?, usage?, responseModel? }`（usage 只在终帧权威）
- `listModels(endpoint, secret) → ids`
- `classifyError(status, bodyHint?) → { class, disposition }`
- golden fixtures：`fixtures/<endpointType>/<case>.json` 含请求期望、响应样例、流样例、错误样例；三语言的测试读同一目录。

### 对 PA 正在做的五项的影响
A（models.dev 数据）就是 L0 的生成器；B（DISCOVERY 策略记录）搬进 L0 的 `discovery`；D（`stream_options.include_usage`）就是 `dialect.streamOptions`（与 Cherry 同名）；C / E 是 L2 的 UI 词汇，建议直接采用 Vox 的三轴。五项不浪费，但 **A/B 的 JSON 形状应以 L0 schema 为准**再定稿，否则 PA 又多一种只属于自己的格式。

## 5. 未知的未知：需要和 owner 一起定的

1. **归属与仓库**：独立仓 `osborn-studio/llm-registry`，还是先放 PA monorepo `packages/llm-registry/` 发包？Vox Agent 仓是"reviewed source snapshot"，没有 monorepo 共享路径——跨仓只能靠发包或 git 子模块。
2. **数据真源**：models.dev（AI SDK id 体系、更新快、国产模型价是 USD 且偶有滞后）vs LiteLLM（计费字段全、有 aliases）vs 自维护。倾向 models.dev 为上游 + overrides。**价格权威**仍留在各 app（PA 现状：结算用 owner 确认价，注册表只给参考价）——同意吗？
3. **协议族范围**：现在只需 openai-compatible / anthropic / gemini。要不要现在就把 OpenAI Responses（GPT-5 系列新语义）和 Ollama 本地纳入 schema（可以只占位）？
4. **多端点的默认选择**：MiniMax / 智谱 / Moonshot 的 OpenAI 端点与 Anthropic 端点能力不同（thinking 格式、工具）。谁决定 `defaultEndpoint`——注册表给默认、app 可覆盖？
5. **secret 命名统一**：PA 用 env 名，Vox 用 Keychain 条目。注册表给 `secret.id`，各平台自己映射（env 名 / Keychain service / 凭据库 target）？
6. **目录是并集还是交集**：Vox 有 Doubao、Ollama，PA 没有；Cherry 用 `editions` 过滤。倾向并集 + app allowlist。
7. **兼容承诺与节奏**：schema additive-only、兼容测试；models.dev 每天变——谁跑同步、多久一次、怎么审（Codex 审 + 契约测试）？
8. **Swift 侧自研还是用现成库**：SwiftLLMKit / AnyLanguageModel 已成熟，可用 L0 数据喂它们；Vox 现有 `OpenAICompatibleLLMConfig<Tag>` 自研路线继续也行。这是 Vox 的决定。
9. **本地模型**（Ollama / MLX / FoundationModels）算不算目录的一部分？Vox Windows 已有 Ollama；PA 跑 Vercel 用不上。
10. **探测的费用与证据**：谁付费（PA 配额 60/h）、证据存哪、存什么（Vox 只存 provider / latency / 字节数 / 哈希，不存内容）。
11. **用量结构要不要现在就扩**：AI SDK 形状多了 `reasoningTokens / cachedInputTokens`；PA 用量表只有 input / output。additive 加列成本低，但要定。
12. **治理**：注册表改动的权限与审查流程（owner 批准、Codex 审、golden fixtures 必过）。

## 6. 可选的下一步（给 owner 选）

- **A. 先定 L0 schema v0（推荐）**：在 PA 仓 `packages/llm-registry/` 写 `providers.json + models.json + JSON Schema + 生成脚本 + 兼容测试`，内容取 PA 12 家 ∪ Vox 13 家；PA 的 `providers.js / known-models.js` 改为从它生成；Vox 先只加一个"能读这份 JSON 并与自己 enum 对账"的测试脚本，不改运行时。
- **B. 五项里与 L0 无冲突的 C / D / E 继续做完**（UI 两级、流式 usage、动作文案），A / B 等 L0 schema 定了再接上。
- **C. 独立仓 + 三语言 SDK 全套**：量大，建议 A 跑通一个消费方之后再做。

## 来源
- models.dev README（schema、api.json / models.json / catalog.json）：https://cdn.jsdelivr.net/gh/anomalyco/models.dev@dev/README.md ；opencode 用法：https://opencode.ai/v2/docs/models
- LiteLLM 定价文件字段：https://docs.litellm.ai/docs/provider_registration/add_model_pricing
- AI SDK 自定义 provider（ProviderV4 / LanguageModelV4）：https://ai-sdk.dev/providers/community-providers/custom-providers ；provider registry：https://sdk.vercel.ai/docs/ai-sdk-core/provider-management
- Cherry Studio provider-registry：https://github.com/CherryHQ/cherry-studio/tree/main/packages/provider-registry （`data/providers.json`、`src/schemas`、`compat/`）
- LobeChat model-runtime：https://github.com/lobehub/lobe-chat/tree/main/packages/model-runtime/src
- SwiftLLMKit：https://github.com/drewster99/swift-llm-kit ；AnyLanguageModel：https://www.infoq.com/news/2025/11/anylanguagemodel
- Vox Agent 决策：`docs/decisions/2026-07-19-provider-qualification-contract.md`、`docs/decisions/2026-07-19-windows-shared-llm-provider-routing.md`（osborn-studio/vox-agent）
- TokenHub：https://github.com/astaxie/TokenHub
