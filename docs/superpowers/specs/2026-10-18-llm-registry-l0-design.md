# `packages/llm-registry`：跨应用 LLM 供应商注册表 L0 v0（设计）

2026-10-18。背景与决定：`docs/research/2026-10-18-llm-provider-layer-cross-platform-proposal.md` §4、§7、§8。owner 决定 PA 先做；Vox Agent 在其 session 跟进，并已提出两点要求：注册表要**发布 id 映射**（Vox Keychain 账户名 `tf_llm_<provider>`、Vox enum id 与 PA id 不同），以及**能力位要带 thinking 关闭方式与 reasoning_split**。
审计：Codex gpt-6-astra r1 → 3 P1（kimi 映射自相矛盾、Keychain 命名与提案不一致；公开端点会把 owner 配置里的私有模型名发出去；配置降级态 builtin/stale 会被当作 owner 权威价缓存）+ 12 P2（别名唯一性与多对一上游映射冲突；部分覆盖在上游删模型后变残缺；能力位缺 stream/json_needs_keyword 且不可覆盖；价格单位与优先级未定；owner 自有模型的覆盖层未定；CDN 缓存≠限速；additive 枚举会炸强类型消费方且允许静默改绑；URL 拼接语义；thinking 关闭字段未定类型；迁移基线未冻结 key 顺序；缺 CORS；trust-boundary 基线必变），全部并入下文。r2 → 5 P2（qwen-flash 上下文 128k→1M 与冻结基线冲突；Gemini chat URL 含模型名无法用纯拼接表达；`currentConfig()` 冷启动会阻塞且缓存私有；builtin 策略与上一份覆盖层的优先级矛盾；trust-boundary 每个方法有四个主体变体，不止两条），并入 §3.1/§4/§5/§6/§8。

## 1. 目标与非目标

目标
- 一份语言无关、版本化、带 JSON Schema 的数据包：`providers.json` + `models.json`；PA 先成为第一个消费方（`providers.js` / `known-models.js` 改为从它派生，**线上地址与密钥绑定逐字不变**）。
- 数据是 PA 12 家 ∪ Vox 13 家的并集；每家带各应用的 id 别名与上游数据源映射。
- 一个只读 HTTP 端点把注册表 + owner 在 PA 确认过的**公开目录模型**价格发出去（阶段 1 的"统一拿价格"）。

非目标（v0 不做）
- 不实现 Anthropic / OpenAI Responses 的 L1 适配器（schema 有端点类型，PA 运行时不支持的标 `unsupported`）。
- 不改 PA 配置文档 `pa-llm-config-v1`、不改 `validate.js` 字段集合、不动密钥存放。
- 不发布 owner 自有（不在公开目录中）的模型名与价格（见 §6，留 `publish` 开关给后续）。
- 不做网关（阶段 3）；schema 以多端点 + `default_endpoint` 留位。

## 2. 包结构

```
packages/llm-registry/
  package.json                   "@osborn-pa/llm-registry" 0.1.0  type: module  main: ./src/index.js  files: data/ schema/ src/ fixtures/
  schema/providers.schema.json     JSON Schema draft 2020-12
  schema/models.schema.json
  data/providers.json              手工维护（schema 校验 + 身份基线校验）
  data/models.overrides.json       手工维护：核验过的返回名 / 人民币官方价 / 中文提示 / 能力修正
  data/models.json                 生成：models.dev ⊕ overrides（运行时不联网）
  scripts/sync-models.mjs          从 apps/web/scripts/llm-known-models-sync.mjs 迁入并扩展
  src/index.js                     loadProviders() / loadModels() / validateProviders() / validateModels()（ajv，测试与脚本用）
  src/derive.js                    deriveProviders(appId) / unsupportedProviders(appId) / deriveKnownModels(appId) / resolveUrl(endpoint, path)
  fixtures/urls.json               每个端点的最终 discovery URL 与 chat URL（Swift / Python 消费方的对拍样本）
  fixtures/request-patches.json    thinking 关闭补丁施加后的请求体样本
  fixtures/pa-baseline-v1.json     PA 现有 12 家的 { protocol, base, keys(有序) } 与现有 known-models 的有效默认值快照
  compat/baseline-v1.json          字段清单 + 枚举值 + 身份绑定（id / secret.id / 各端点 base_url / secret.env 顺序）
  test/registry.test.mjs
```
加入 root `workspaces`；`apps/web` 依赖 `"@osborn-pa/llm-registry": "0.1.0"`。

## 3. `providers.json`

```json
{ "schema": "osborn-llm-registry/providers@1", "updated_at": "2026-10-18",
  "endpoint_types": ["openai-chat-completions", "openai-responses", "anthropic-messages", "gemini-generate-content"],
  "providers": [ {
    "id": "kimi_intl",
    "label": { "zh": "Kimi（Moonshot · 海外）", "en": "Kimi (Moonshot, global)" },
    "region": "intl", "editions": ["global"],
    "aliases": { "vox": "kimi", "vox_keychain_account": "tf_llm_kimi" },
    "sources": { "modelsdev": "moonshotai", "litellm": "moonshot" },
    "secret": { "id": "kimi_intl", "env": ["MOONSHOT_INTL_API_KEY", "MOONSHOT_API_KEY"], "required": true },
    "auth": { "type": "api-key", "header": "Authorization", "prefix": "Bearer " },
    "endpoints": {
      "openai-chat-completions": { "base_url": "https://api.moonshot.ai/v1", "chat_path": "/chat/completions", "discovery_path": "/models",
        "dialect": { "stream_options": true, "reasoning_split": false, "temperature": true,
                     "thinking_disable": { "path": "thinking.type", "value": "disabled" } } },
      "anthropic-messages": { "base_url": "https://api.moonshot.ai/anthropic", "chat_path": "/v1/messages", "discovery_path": "/v1/models" } },
    "default_endpoint": "openai-chat-completions",
    "links": { "docs": "https://platform.moonshot.ai/docs/api/chat", "api_key": "https://platform.moonshot.ai/console/api-keys" },
    "status": "active" } ] }
```

### 3.1 字段规则（全部进 schema）
- `id`：`^[a-z][a-z0-9_]{1,31}$`，全局唯一。
- `aliases`：**应用侧别名**，每个命名空间内值唯一（`vox`、`vox_keychain_account`、`tokenhub`…）。
- `sources`：**上游数据源 id**，允许多对一（`dashscope_intl` 与 `dashscope_us` 都指 models.dev 的 `alibaba`）。命名空间 `modelsdev`、`litellm`。
- `region ∈ {cn, intl, us, local}`；`editions ⊆ {cn, global}`。
- `secret.id` 默认等于 `id`；`secret.env` 是**有序**数组（PA 取第一个已配置的）；`required=false` 表示可无密钥（Ollama）。
- `auth.type ∈ {api-key, none}`。`api-key` 时 `header` 必填，`prefix` 可为空串。Gemini：`header: "x-goog-api-key"`，`prefix: ""`。
- `endpoints` 至少一项；键 ∈ `endpoint_types`。每个端点 **显式**给 `base_url`、`chat_path`、`discovery_path`（不靠类型默认，避免 `/anthropic/v1` + `/v1/models` 这类重复）。`chat_path` 可含占位符 `{model}`（Gemini：`/models/{model}:generateContent`，流式 `stream_chat_path: "/models/{model}:streamGenerateContent?alt=sse"`），消费方用 **percent-encoding（JS `encodeURIComponent` 语义）** 替换；无占位符的端点模型名进请求体。`fixtures/urls.json` 对每个端点给出带样例模型名的最终 URL。
- `base_url`：`https://`（`region=local` 允许 `http://localhost` / `http://127.0.0.1`），无尾斜杠、无 query / fragment / 凭据。`*_path` 以 `/` 开头。
- **URL 拼接语义是字符串拼接**：`url = base_url + path.replace('{model}', encode(model))`，不是 URL 解析（解析会把 `/v1` 吃掉）。`src/derive.js: resolveUrl(endpoint, which, { model })` 是参考实现（`which ∈ {chat, stream_chat, discovery}`），`fixtures/urls.json` 列出每个端点三种 URL，Swift / Python 对拍。
- `dialect`（可缺省）：`stream_options`（默认 true）、`developer_role`（默认 false）、`reasoning_split`（默认 false）、`temperature`（默认 true）、`thinking_disable`（默认 null，**类型化补丁** `{ path: "a.b", value: <json> }`，消费方按点路径写入请求体顶层对象；fixtures 给每种补丁施加后的请求体）。目前取值：Kimi / DeepSeek / Doubao `{thinking.type: "disabled"}`，DashScope `{enable_thinking: false}`，智谱 `{reasoning_effort: "none"}`，Ollama `{think: false}`。模型级覆盖在 `models.json` 的 `capabilities`（§4）。
- `default_endpoint` ∈ `endpoints` 的键。
- `status ∈ {active, deprecated}`。
- **身份绑定不可变**：`id`、`secret.id`、`secret.env` 的顺序、已存在端点的 `base_url` 一旦进入 `compat/baseline-v1.json` 就不能改；要换地址 = 新端点键或新 provider id + 旧的 `deprecated`。测试：当前 JSON 的身份绑定 ⊇ 基线且逐项相等。
- **未知值处理（写进 schema description 与 README）**：消费方遇到未知 `endpoint_types` 成员、未知 `dialect` 键、未知 `status` 时必须按"不支持 / 忽略"处理而不能崩；强类型语言用 `unknown` 兜底 case。`test/` 里有一个"旧读者"（只认 baseline-v1 字段与枚举的最小校验器）跑当前数据必须通过。

### 3.2 密钥平台映射（唯一权威版本，README 与 schema description 同文）
| 平台 | 位置 |
|---|---|
| PA（Vercel） | 环境变量，按 `secret.env` 顺序取第一个非空 |
| macOS / iOS Keychain | **service `osborn.llm`，account `<secret.id>`**；过渡期双读旧位置：service `com.voxlog.scalar` 与 `com.voxlog.grouped`，account = `aliases.vox_keychain_account` |
| Windows 凭据库 | target `osborn.llm/<secret.id>` |
| Linux Secret Service | attributes `{ "service": "osborn.llm", "account": "<secret.id>" }` |
| Android Keystore | alias `osborn.llm.<secret.id>` |
提案 §7 的写法以本表为准（已更正）。

### 3.3 v0 收录（并集）与 Vox 映射（唯一权威表，测试断言**精确值**）
| id | Vox enum → `aliases.vox` | Keychain account | 端点 |
|---|---|---|---|
| dashscope_cn | bailian | tf_llm_bailian | openai（enable_thinking） |
| dashscope_us | bailianUS | tf_llm_bailianUS | openai |
| dashscope_intl | — | — | openai |
| openai | openai | tf_llm_openai | openai + openai-responses |
| deepseek | deepseek | tf_llm_deepseek | openai（thinking.type） |
| gemini | gemini | tf_llm_gemini | gemini-generate-content（默认）+ openai（`https://generativelanguage.googleapis.com/v1beta/openai`，Vox 现用） |
| kimi_cn | — | — | openai + anthropic |
| kimi_intl | kimi | tf_llm_kimi | openai + anthropic（Vox 的 defaultBaseURL 是 `api.moonshot.ai`） |
| zhipu | zhipu | tf_llm_zhipu | openai（reasoning_effort）+ anthropic |
| minimax_cn | minimaxCN | tf_llm_minimaxCN | openai（reasoning_split: true）+ anthropic |
| minimax_intl | minimaxIntl | tf_llm_minimaxIntl | openai（reasoning_split: true）+ anthropic |
| openrouter | openrouter | tf_llm_openrouter | openai |
| doubao | doubao | tf_llm_doubao | openai（thinking.type），env `ARK_API_KEY` |
| claude | claude | tf_llm_claude | anthropic-messages（temperature: false） |
| ollama | ollama | tf_llm_ollama | openai，region local，required=false，`http://localhost:11434/v1` |

## 4. `models.json`

```json
{ "schema": "osborn-llm-registry/models@1",
  "meta": { "source": "https://models.dev/api.json", "fetched_at": "2026-10-18", "usd_cny": 7.1, "generator": "packages/llm-registry/scripts/sync-models.mjs" },
  "providers": { "deepseek": { "deepseek-v4-flash": {
      "source": "models.dev", "context": 1000000, "output": 393216, "structured_output": true, "reasoning": true,
      "cost_usd": { "input": 0.15, "output": 0.6 }, "release_date": "2026-10-17",
      "capabilities": { "temperature": true },
      "price_cny_micro": null, "response_model": null, "response_model_verified_at": null, "hint_zh": null } } } }
```
- 生成规则沿用 `2026-10-18-llm-provider-learnings-design.md` §2.1（id 正则、NON_CHAT、模态、limit 范围、价格可换算、openrouter 前缀白名单、输入不可信），每家上限 **120** 条按 release_date 新→旧。models.dev 的供应商 id 取 `providers.json` 的 `sources.modelsdev`；脚本不内置映射表。
- **单位与换算**：`cost_usd` 是美元 / 百万 token；`price_cny_micro` 是微元 / 百万 token（与 PA 配置相同）。换算 `round(cost_usd × meta.usd_cny × 1e6)`，必须是 `0..1_000_000_000_000` 的安全整数，否则不换算。
- **价格优先级**（消费方统一）：owner 确认价（§6 覆盖层，input 与 output 都非 null）＞ `price_cny_micro`（覆盖表）＞ `cost_usd` 换算（标"参考价"）＞ null（页面留空）。`0` 是合法价格（免费模型），不是缺失。
- `models.overrides.json` 条目：`price_cny_micro{input,output,as_of} / response_model(+verified_at) / hint_zh / context / output / structured_output / reasoning / capabilities.*`，以及完整条目（上游没有的模型：`source: "override"`，必须带 `context / output / structured_output / reasoning`）。**生成失败规则**：某个部分覆盖找不到上游条目（上游删模型或被 120 上限挤掉）→ 脚本报错、不写文件，由维护者把它补成完整条目或删除；绝不生成残缺记录。测试：fixture 里删掉 `qwen-flash` 的上游条目 → 生成抛错。
- `capabilities`（模型级，可覆盖端点 dialect）：`temperature`（bool）、`thinking_disable`（同类型化补丁或 null）、`reasoning_split`。
- 适配器级的 `stream / json_mode / json_needs_keyword` **不是**模型事实，由各 app 的 derive 决定（§5），不进 models.json。

## 5. PA 作为第一个消费方（`src/derive.js` + apps/web 改动）

`deriveProviders('pa')` → 现 `PROVIDERS` 形状 `{ protocol, base, keys, label, region, stream_usage }`：
- `default_endpoint` 类型 `openai-chat-completions` → `protocol: 'openai_compatible'`；`gemini-generate-content` → `'gemini'`；其他类型进 `unsupportedProviders('pa')`，形如 `{ id, reason: 'unsupported_endpoint_type' | 'local_only' }`，设置页灰显"PA 暂不支持该协议 / 本地模型"。
- 排除 `region: 'local'`。
- `base = endpoints[default_endpoint].base_url`；`keys = secret.env`（顺序保留）；`label = label.zh`；`stream_usage = dialect.stream_options !== false`。
- 结果：PA 现 12 家 **逐字不变**（`fixtures/pa-baseline-v1.json` 冻结每家的 `protocol / base / keys 有序`，测试逐项相等，并把所有候选变量都填上后断言选中的变量名不变）+ 新增 `doubao`；`claude` / `ollama` 进 unsupported。

`deriveKnownModels('pa')` → 现 `KNOWN_MODELS` 形状：
- `context_tokens = context`、`max_output_tokens = output`；
- `stream = protocol === 'openai_compatible'`；`json_mode = structured_output && protocol === 'openai_compatible'`；`json_needs_keyword = provider ∈ {dashscope_cn, dashscope_intl, dashscope_us}`（PA 适配器的事实，写在 derive.js 的 `PA_RULES`，带注释）；gemini 三者为 false（现有测试）；
- `price` 按 §4 优先级（无 owner 层）；`hint` = `hint_zh` ?? 参考价提示；`response_model` 只来自覆盖表。
- **有效默认值基线**：`fixtures/pa-baseline-v1.json` 里冻结现 `known-models.js` 全部手工条目的 `defaultsFor()` 输出。派生结果对这些模型的 `json_mode / json_needs_keyword / stream / expect_response_model / known` **必须逐字段相等**；`context_tokens / max_output_tokens / price` 是**有意接受的漂移**（models.dev 的真实上限与参考价取代手敲值，如 qwen-flash 128k→1M），基线文件里每个漂移字段写 `accepted_drift: { field, from, to, reason }`，测试断言"要么相等，要么在 accepted_drift 里"。这是 r1 指出"validateConfig 接受错误布尔值"的补救。

`DISCOVERY` 改为从端点类型派生（`discovery_path` + `auth`）；`models-list.js` 不变。apps/web 的 `known-models.data.js` 与 `llm-known-models-sync.mjs`（未提交草稿）删除，测试迁到包内。

## 6. 只读端点（阶段 1）

`GET /api/llm-registry/v1/providers.json`、`GET /api/llm-registry/v1/models.json`、`OPTIONS` 同路径。
- 无鉴权、不读 cookie、不读 `Authorization`。CORS：`Access-Control-Allow-Origin: *`、`Access-Control-Allow-Methods: GET, OPTIONS`、`Access-Control-Allow-Headers: If-None-Match`、`Access-Control-Expose-Headers: ETag, X-Registry-Owner-Overlay`、`Access-Control-Max-Age: 86400`。
- 缓存：`Cache-Control: public, max-age=300, stale-while-revalidate=3600`；`ETag` = 响应体 sha256 前 16 字节（覆盖层状态参与哈希）；`If-None-Match` 命中 → 304。
- **限速**：进程内按客户端 IP 的令牌桶（60 次 / 分钟 / IP，超出 429 + `Retry-After`），在任何配置读之前执行。
- **非阻塞配置读**：`config.js` 新增 `peekConfig()`（只看内存缓存，返回 `{ version, config, at, builtin } | null`，绝不发起读）与 `refreshConfigInBackground()`（复用现有去重的 `refresh()`，错误吞掉）。端点只用这两个：缓存为空 → 返回无覆盖层（`unavailable`）并触发后台预热；缓存存在 → 用它并按 `at` 判 `fresh / stale`，超过 30 s 时顺手触发后台刷新。测试：冷启动 + 卡死的 loader → 端点 200 且不等待；缓存过期 15 min 以上 → 仍服务且标 `stale`。
- `providers.json` 原样发出（不含密钥值；`secret.env` 是变量名）。
- `models.json` = 注册表 ⊕ **owner 覆盖层** `owner_overlay`（独立 map，键 `provider:model`，**只对注册表里存在的模型**生成；owner 配置里不在公开目录的模型名一律不发——它们可能是私有微调 / 部署 id）：`{ enabled, price_cny_micro: {input, output} | null, config_version }`。不发 `expect_response_model`、任务路由、用量。
- **覆盖层状态头** `X-Registry-Owner-Overlay: fresh | stale | unavailable`，判定顺序固定：(1) `peekConfig()` 给出非 builtin 缓存 → 由它生成覆盖层并记为本进程"上一份确认过的覆盖层"，`at` ≤ 30 s 为 `fresh`，否则 `stale`；(2) 缓存为空或 `builtin: true`（种子不是 owner 的决定）→ 若有上一份确认过的覆盖层则用它、标 `stale`，否则不发覆盖层、标 `unavailable`。`stale` / `unavailable` 响应的 `Cache-Control` 改为 `public, max-age=60`，避免把降级结果缓存 5 分钟。测试覆盖 `LLM_CONFIG_OUTAGE_POLICY=builtin` + 有上一份覆盖层的组合（必须 `stale`，不能丢）。
- 全文断言：响应不含 `sk-`、任何 env 变量**值**、UUID、`usage`、`tasks`。
- 信任边界：HTTP 层会自动枚举新路由，每个导出方法生成四个主体变体，两条路由 × (GET, OPTIONS) 至少 16 条新基线项。验收规则：**新增条目只允许出现在这两条新路由路径下**，其余所有条目逐字不变；新条目逐条 review（无鉴权、只读、字段白名单）后 `--update-baseline`。

## 7. 兼容性承诺

- `schema` 带 `@1`；v0 内只允许 additive；去字段或改身份绑定 = 升主版本。
- `compat/baseline-v1.json`：字段清单 + 枚举值 + 身份绑定。测试：当前 JSON 字段 ⊇ 基线、枚举 ⊇ 基线、身份绑定逐项相等。
- "旧读者"测试（§3.1）保证新增枚举值不破坏只认 v1 的消费方。
- `models.json` 再生成的 diff 只能出现在 `providers.*` 与 `meta.fetched_at / meta.usd_cny`。

## 8. 测试清单

- schema 有效性（两份）；`default_endpoint ∈ endpoints`；所有 `*_path` 以 `/` 开头、`base_url` 无尾斜杠；别名命名空间内唯一；`sources.modelsdev` 多对一允许；`fixtures/urls.json` 与 `resolveUrl()` 逐条相等。
- Vox 映射精确表（§3.3 的三列）逐行相等；PA 12 家存在。
- `fixtures/pa-baseline-v1.json`：12 家 `protocol / base / keys` 逐项相等；全部候选 env 填满时选中的变量名不变；known-models 有效默认值逐字段相等。
- `unsupportedProviders('pa')` = `[claude(unsupported_endpoint_type), ollama(local_only)]`。
- 生成：fixture 删 `qwen-flash` 上游条目 → 抛错不写文件；价格换算边界；120 上限；`price_cny_micro` 覆盖 `cost_usd`。
- 旧读者校验器跑当前数据通过；身份绑定改动的 fixture 被测试拒绝。
- 端点：200 / ETag / 304；CORS 头；OPTIONS；覆盖层只含注册表模型且不含 `expect_response_model`；`builtin` 且无上一份 → `unavailable` 无覆盖层且 `max-age=60`；`builtin` 且有上一份 → `stale` 带上一份；冷启动 + 卡死 loader → 200 不等待；限速 61 次 → 429；全文不含敏感串；trust-boundary 新条目只在两条新路由路径下、其余逐字不变。
- URL：`fixtures/urls.json` 含 Gemini 带样例模型名（含需要编码的字符）的 chat / stream_chat / discovery URL，`resolveUrl()` 逐条相等。

## 9. 实施切片（两个 PR）

PR-1（本包 + PA 派生，无端点）
1. 包骨架 + 两份 schema + `providers.json`（15 家）+ `compat/baseline-v1.json` + `fixtures/urls.json` + 校验测试
2. `sync-models.mjs` 迁入 + `models.overrides.json`（从现 `known-models.js` 手工表转写）+ 生成 `models.json`
3. `derive.js` + `fixtures/pa-baseline-v1.json`（先用现代码生成基线，再切换实现，基线测试必须在切换前后都绿）+ `providers.js` / `known-models.js` / `models-list.js` 改为派生；删除 apps/web 草稿文件
4. 五项改进 B 的 `DISCOVERY` 从端点派生；D 读 `stream_usage`
PR-2（端点 + 覆盖层 + CORS + 限速 + trust-boundary 基线 + README + 通知 Vox）
