# LLM 供应商层借鉴 TokenHub 的五项改进（设计）

2026-10-18。来源：`docs/research/2026-10-18-tokenhub-llm-provider-study.md`（TokenHub 学习笔记）。owner 决定全部执行。审计：Codex gpt-6-astra r1 → 2 P1（流式 `stream_options` 会改变翻译产物配方哈希、让已有译文失效；`finish()` 不等待时结算 RPC 失去请求保活）+ 4 P2（失败路径丢弃已知 usage；只在覆盖表里的模型丢能力字段；换算价缺数值校验；动作文案接线位置与 404 语义）+ 1 P3（过滤正则与排序和选择器不一致），均已并入 §2.1/§2.2/§5/§6。r2 → 3 P2（`finish_reason: length` 立即抛错会错过尾部 usage 帧；token 数要受 PG `integer` 上限约束、成本要是安全整数；`reader.read()` 的原始错误文本会被路由原样发到 SSE）+ 1 P3（await 时序测试要证明"响应关闭在结算之后"），并入 §5.2/§5.3/§5.4/§7。上一阶段设计 `2026-10-18-llm-settings-provider-first-design.md`（下称"供应商优先设计"）继续有效，本文只改其中明确列出的点。

## 1. 范围

| 项 | 内容 | 改动面 |
|---|---|---|
| A | 内置默认值的数据来源改成 models.dev 格式 JSON（脚本生成），手工文件只保留"核验过的返回名 / 中文提示 / 人民币价"等覆盖项 | `lib/llm/known-models.js` + 新 `known-models.data.json` + 新脚本 |
| B | 模型发现（`GET /models`）改成按协议的策略记录，不再在 `models-list.js` 里 if gemini | `lib/llm/providers.js`、`models-list.js` |
| C | 测试分两级展示：卡片顶部 = 连接（GET /models 的延迟与模型数），模型行 = 真实调用；卡片级"真实调用测试连接"按钮移除 | `models-list.js`（加 `latency_ms`）、`ProviderCard.jsx`、`LlmSettings.jsx` |
| D | OpenAI 兼容流式请求带 `stream_options.include_usage`，流结束时按供应商上报的 usage 当场结算，不再挂到对账 | `providers.js`（供应商开关）、`adapt.js`、`client.js`、`knowledge/translation-stream.js`、`knowledge-translate/route.js` |
| E | 错误文案给动作：401/403 → 换 key；402 → 充值；404 → 刷新列表；429 → 稍后；5xx → 稍后 | `components/settings/llm/shared.js`、`ModelRow.jsx`、`ProviderCard.jsx` |
| F | MiniMax 路径核对：`https://api.minimaxi.com/v1/models` 与 `api.minimax.io/v1/models` 无 key 均返回 401（路径存在）。真实调用由 owner 在生产页用 key 完成，结果记入 ops 文档 | 无代码 |

非目标：不改密钥存放（仍只在 Vercel 环境变量）；不加 Anthropic 协议（B 只是让"以后加"变成加一条数据）；不做跨调用的供应商冷却/熔断；不改配置文档结构与 `validate.js` 的字段集合。

## 2. A：内置默认值来自 models.dev

### 2.1 数据文件 `apps/web/app/api/lib/llm/known-models.data.json`

由脚本生成、提交进仓库（运行时不联网）。结构：

```json
{ "meta": { "source": "https://models.dev/api.json", "fetched_at": "2026-10-18", "usd_cny": 7.1, "generator": "scripts/llm-known-models-sync.mjs" },
  "providers": { "deepseek": { "deepseek-v4-flash": { "context": 1000000, "output": 393216, "structured_output": true, "reasoning": true,
      "cost_usd": { "input": 0.15, "output": 0.6 }, "release_date": "2026-10-17" } } } }
```

PA 供应商 id → models.dev 供应商 id 的映射固定在脚本里：`dashscope_cn→alibaba-cn`，`dashscope_intl→alibaba`，`dashscope_us→alibaba`，`openai→openai`，`deepseek→deepseek`，`gemini→google`，`kimi_cn→moonshotai-cn`，`kimi_intl→moonshotai`，`zhipu→zhipuai`，`minimax_cn→minimax-cn`，`minimax_intl→minimax`，`openrouter→openrouter`。

筛选（脚本内，输入视为不可信数据）：
- id 必须匹配 `^[A-Za-z0-9._:/-]{1,100}$`；`modalities.output` 含 `text`；id 不匹配 `NON_CHAT`。`NON_CHAT` 正则搬到新的共享模块 `lib/llm/model-filter.js`，`ModelPicker.jsx` 与脚本都从那里导入（同一条正则，现有 `vision-only` 等保留，并补 `live|veo|lyria|deep-research|computer-use`）。
- `limit.context` 为 1024..10,000,000 的安全整数，`limit.output` 为 1..1,000,000（超出按上限截断并在脚本输出里告警，而不是写入非法值）；缺任一则丢弃该模型。
- `cost.input/output` 非负有限数才记录，否则 `cost_usd: null`。
- `--usd-cny` 必须是有限数且 `0 < rate < 100`，否则脚本以非零退出、不写文件。换算后的微元价必须是 `0..1_000_000_000_000` 的安全整数（与 `validate.js` 一致），否则该模型 `cost_usd: null` 并在脚本输出里告警；绝不写入被截断/夹紧的价格。
- `openrouter` 只保留 id 前缀在 `deepseek/ anthropic/ google/ openai/ moonshotai/ qwen/ z-ai/ minimax/` 内且不含 `:free`/`:nitro`/`:floor` 的条目，避免 390 个全进来。
- 每家上限 80 条，按 release_date 新→旧截断。
- 只保留白名单字段；描述文字等一律不进文件。

脚本 `apps/web/scripts/llm-known-models-sync.mjs --from <api.json> --usd-cny <rate> --out <path>`；`--fetch` 才联网下载到临时文件。汇率是输入参数、写进 `meta.usd_cny`，不内置。脚本不读任何环境变量中的密钥。

### 2.2 合并规则（`known-models.js`）

```
defaults(provider, id) = OVERRIDES[provider][id] ⊕ base(provider, id)
```
`base` 来自数据文件：
- `context_tokens = context`，`max_output_tokens = output`
- `stream = protocol === 'openai_compatible'`；`json_mode = structured_output === true && protocol === 'openai_compatible'`；`json_needs_keyword = PROVIDER_JSON_KEYWORD[provider] === true`（目前只有三个 dashscope）
- `price`：`cost_usd` 存在时 `input/output = round(cost_usd × usd_cny × 1e6)`（微元/百万 token），`as_of = meta.fetched_at`；否则 `null`
- `response_model = null`，`response_model_verified_at = null`
- `hint`：有换算价时为 `参考价由 models.dev 美元价 × ${usd_cny} 折算，保存前请核对供应商官网`，否则 `null`

`OVERRIDES` 分两类条目：
- **部分覆盖**（模型在数据文件里）：只写要覆盖的字段（核验过的 `response_model` + 日期、人民币官方价 + 日期、中文 `hint`、个别 `max_output_tokens` 修正）；按字段逐项覆盖 base，`price` 作为整体覆盖。
- **完整条目**（模型不在数据文件里，如 `deepseek-chat`、`deepseek-reasoner`，models.dev 已不列）：必须是完整记录（现在的 `m()` 写法：`context_tokens / max_output_tokens / json_mode / json_needs_keyword / stream` 全部显式），合并时整条采用。测试断言：OVERRIDES 中每个不在数据文件里的条目都带这五个字段；`deepseek-chat` 合并后 `stream === true && json_mode === true && expect_response_model === 'deepseek-chat'`，且仍满足 translate 任务的资格条件。

`knownDefaults / defaultsFor / suggest` 签名与返回形状不变；`KNOWN_MODELS` 继续导出（合并后的只读视图），现有测试仍成立。`suggest()` 列表变长（每家最多 80）；排序不做承诺——`ModelPicker` 合并三个来源后仍按 id 字母序排列（现状），靠搜索和聊天过滤找模型。

### 2.3 验收

- 用一个 6 个模型的迷你 `api.json` fixture 跑脚本，输出与期望 JSON 逐字相等；非法 id、缺 limit、非聊天模型、超长 output 各一个被过滤/截断。
- `KNOWN_MODELS` 每一条经 `defaultsFor → validateConfig` 通过（现有测试）。
- `deepseek-chat` 的 `expect_response_model` 仍为 `deepseek-chat`（覆盖项保留）；`gpt-4o-mini` 的仍为 `null`。
- gemini 条目 `stream/json_mode/json_needs_keyword` 全 false（现有测试）。
- 数据文件里不出现 `description` 字段、不出现任何 URL 以外的长文本。

## 3. B：模型发现策略

`providers.js` 新增按协议的 `DISCOVERY`：

```js
export const DISCOVERY = Object.freeze({
  openai_compatible: { path: '/models', auth: 'bearer', extract: 'openai' },
  gemini: { path: '/models?pageSize=200', auth: 'header', header: 'x-goog-api-key', extract: 'gemini' },
});
export function discoveryRequest(providerId, key) → { url, headers }   // 以后加 anthropic：{ path:'/v1/models', auth:'header', header:'x-api-key', headers:{'anthropic-version':'2023-06-01'}, extract:'openai' }
```
`models-list.js` 改为调用 `discoveryRequest` 并按 `extract` 选解析器，行为与现在逐字节一致（现有测试不改即过）。新增测试：每个协议都有策略；`discoveryRequest` 对未知供应商返回 null；bearer 策略 URL 不含 key。

## 4. C：两级测试展示

- `listModels` 结果新增 `latency_ms`（本次 GET 的毫秒数；缓存命中时沿用缓存时的值）。失败对象也带 `latency_ms`。
- `ProviderCard`：刷新成功显示 `连接正常 · {latency_ms} ms · {n} 个模型 · {x 分钟前刷新}`（`data-connection-result`）；失败显示 `连接失败：{listFailure}`，保留"重试"。按钮文案 `测试连接并刷新列表`（首次）/ `重新测试`（已有结果）/ `测试中…`，aria-label 保持 `${p.id} 刷新模型列表` 以兼容浏览器脚本。
- 移除卡片级真实调用按钮（`测试连接`）、`connectionModel`、`connections` 状态、`conn:` 前缀的 `runTest` 与 `connectionHint`。模型行的 `测试调用` 不变。供应商优先设计 §3① 表中"测试连接"一行据此作废，本文为准。
- 页顶说明文字改为：`① 选一家已配置密钥的供应商，测试连接并刷新列表 → ② 勾选模型、核对价格、保存后在模型行测试调用 → ③ 把模型分配给任务`。

## 5. D：流式 usage 当场结算

### 5.1 请求（不触碰翻译产物配方）
- `providers.js` 每个 `openai_compatible` 供应商条目新增 `stream_usage: true`（gemini 无此字段）。有供应商拒绝该字段时把它改 false 即可，不改代码。
- `attemptOf` 复制 `stream_usage` 进 attempt。
- **`requestParameters()` 不变**：它被 `translation-artifacts.js` 哈希进产物配方（`recipe_version`），加字段会让所有已存译文失效并触发付费重译。新增独立函数 `adapt.js: transportOptions(attempt, output)`，仅在 `output === 'stream' && attempt.protocol === 'openai_compatible' && attempt.stream_usage` 时返回 `{ stream_options: { include_usage: true } }`，否则 `{}`。只有 `client.js` 在构造请求时把它合进参数：`buildRequest(…, { ...requestParameters(a, s.output), ...transportOptions(a, s.output) }, key)`。
- 测试：种子配置下 `recipeForContract(translationContract(attempt))` 与改动前逐字相等（现有"历史配方逐字节"测试即是）；`stream_usage` 为 true/false 两种取值下配方哈希相同；`transportOptions` 对非流式 / gemini / `stream_usage:false` 返回 `{}`。

### 5.2 读取
`readTranslationStream(body, onProgress, sink = {})`：
- 任一帧的 `usage.prompt_tokens / completion_tokens` 为安全非负整数时暂存（后帧覆盖前帧）；帧上的 `model` 匹配 `^[A-Za-z0-9._:/-]{1,100}$` 时暂存。
- 只有在收到 `[DONE]` 哨兵之后，暂存值才写入 `sink.usage = { inputTokens, outputTokens, responseModel }`——此时供应商已经按这份 usage 计费，与流是否被判定 INCOMPLETE 无关。没有 usage 帧或没到 `[DONE]`（网络断、超时、提前错误）时 `sink.usage` 保持 `undefined`。
- **语义性完成错误延后抛出**：`finish_reason !== 'stop'`（如 `length`）、`refusal`/`tool_calls`、stop 之后又来 delta、index ≠ 0 这类"流本身仍在正常传输"的错误，先记下 `deferred`，继续在现有上限内（8 MB、2 M 字符、调用方的超时信号）把流读到 `[DONE]`，写入 `sink.usage`，再抛出 `deferred`。供应商协议错误（`event.error`、非 JSON 帧、UTF-8 非法）仍立即抛出——那时流已经不可信。
- token 上限：`prompt_tokens / completion_tokens` 必须是 `0..2_147_483_647` 的整数（用量表 `input_tokens/output_tokens` 是 PG `integer`），否则整份 usage 视为无（`sink.usage` 不写）。
- **传输错误归一化**：`reader.read()` / 解码之外的底层拒绝（body 被重置、运行时错误）一律转成 `Error('TRANSLATION_STREAM_FAILED')`，并把原错误放在 `cause`；原错误 `name` 为 `TimeoutError` / `AbortError` 时复制到新错误的 `name`，让路由现有的类别映射（timeout / network）继续工作。原始 message 不向上传。
- 返回值仍是文本字符串；旧调用方不传 `sink` 不受影响。

### 5.3 结算
`client.js` 流式分支：返回前**不再**立刻 `spend.keep()`；`finish(okFlag, cls, usage)` 返回 Promise：
- usage 行带 `input_tokens / output_tokens / response_model / cost_micro_cny`（有 usage 时）。
- `usage` 非空且成本可算 → `spend.settle(cost)`（成功与失败都结算：供应商已经计费）；否则 `spend.keep()`。"成本可算"= `costMicroCny()` 返回 `0..1_000_000_000_000` 的安全整数（`spend_settle` 参数是 bigint，用量表 `cost_micro_cny` 也是 bigint；按 1e12 的价格上限 × 2^31 token 算仍在安全整数内，但仍显式校验）；否则按无 usage 处理（`keep`，用量行不写 token 数）。
- 第二次调用 `finish` 无效（现状）。
- **调用方必须 `await call.finish(...)`**：`admission.once()` 只有在 3 秒等待后仍未落地时才把 RPC 交给 `after()` 保活，而 `after()` 必须在请求生命周期内注册；不 await 就可能在响应关闭后才注册。`knowledge-translate/route.js` 的四处 `finish` 都改成 `await`（它们都在 SSE 的 `start()` 里，响应此时仍打开）。
- 调用方从未调用 `finish`（进程异常）→ 预留保持，对账照旧处理，与现在的 `keep()` 终态一致。

`knowledge-translate/route.js`：`const sink = {}; rawTranslation = await readTranslationStream(call.body, onProgress, sink)`；成功 `await call.finish(true, undefined, sink.usage ?? null)`；流错误与段落编号校验失败都 `await call.finish(false, cls, sink.usage ?? null)`——编号错误时流已正常结束、usage 完整，费用照记。

### 5.4 验收
- `transportOptions`：流式 + openai_compatible + stream_usage → `{ stream_options: { include_usage: true } }`；非流式、gemini、`stream_usage:false` → `{}`。`requestParameters` 的现有测试不变。
- 配方不变：种子 translate 模型的 `recipe_version` 与改动前相等（固定字符串断言）。
- `readTranslationStream`：`{choices:[], usage:{prompt_tokens:12, completion_tokens:7}}` 后接 `[DONE]` → `sink.usage = {12, 7, …}`；usage 帧后流被截断（无 `[DONE]`）→ `sink.usage` 为 undefined；`prompt_tokens: 1.5` 或负数 → 视为无 usage；没有 usage 帧 → undefined。
- `complete()` 流式：`await finish(true, undefined, {12,7})` → `settle(cost)` 被调用、`keep` 未调用，返回的 Promise 在 settle 的 RPC 完成后才 resolve（用一个延迟 50 ms 的假 settle 验证）；`finish(true)` → `keep`；`finish(false, 'invalid_output', {12,7})` → 记失败行且 `settle`。
- `readTranslationStream` 延后抛错：`finish_reason: 'length'` → usage 帧 → `[DONE]` 的流抛 `TRANSLATION_INCOMPLETE` **且** `sink.usage` 已写入；`event.error` 帧立即抛且不读后续帧（用计数的 reader 断言）。
- token 上限：`prompt_tokens: 2147483648` → `sink.usage` 不写；`complete()` 收到 `{inputTokens: 2147483648, …}` → `keep`。
- 传输错误：reader 以 `new Error('secret-bearing text')` 拒绝 → 抛出的错误 message 是 `TRANSLATION_STREAM_FAILED`，`cause.message` 才是原文；`name: 'TimeoutError'` 的拒绝保留 name。
- 路由级：usage 帧完整但段落编号错误 → 响应是 TRANSLATION 错误，且 `settle` 被调用一次（用假 admission gate 断言）。
- 路由级 await 证明：假 settle 延迟 50 ms（< 3 s）→ 断言 SSE 流关闭（最后一个 `data:` 帧到达）**晚于** settle 完成；再用 `SETTLEMENT_WAIT_MS` 调小到 10 ms、settle 延迟 100 ms 的组合，断言 keepAlive 注册发生在流关闭之前且此时 settle 仍未完成。
- 路由出错帧只发白名单：`err.message` 匹配 `^[A-Z][A-Z0-9_]{2,60}$` 才原样发出，否则发 `TRANSLATION_FAILED`；用带 `secret` 文本的 reader 拒绝做端到端断言 SSE 里不出现它。
- 现有 translate 路由测试全部通过。

## 6. E：错误文案给动作

`shared.js` 新增 `actionFor(op, status, { keyName })`，按**操作**给动作：

| 状态 | `op = 'test'`（模型行真实调用） | `op = 'list'`（卡片测试连接 / 刷新列表） |
|---|---|---|
| 401 / 403 | `密钥被拒绝：到 Vercel 项目 tidecalendar-web 更换 \`${keyName}\` 后重新部署` | 同左 |
| 402 | `供应商账户余额不足：先充值再测` | 同左 |
| 404 | `该账号没有这个模型：先"测试连接并刷新列表"，再从列表重新选择` | `该供应商不提供模型列表接口：用内置建议或手动输入模型名`（不引导再刷新） |
| 429 | `触发限流：等一分钟再试；持续出现就降低并发或换一档模型` | `触发限流：等一分钟再试` |
| 408 / 5xx | `供应商服务异常：稍后再试；持续出现换回退模型` | `供应商服务异常：稍后再试` |

`keyName` 缺失时 401/403 文案退化为 `密钥被拒绝：到 Vercel 更换该供应商的密钥变量后重新部署`，永不渲染 `undefined`。
- `testFailure(b, { keyName })`：在 `LlmSettings.runTest` 里格式化（那里已经把结果写成 `test.text`），`keyName = state.providers.find(p => p.id === model.provider)?.key_in_use`。`ModelRow` 不改接口。
- `listFailure(b, { keyName })`：在 `ProviderCard` 里调用，`keyName = p.key_in_use`。
- 两者都在现有"类别 · HTTP 码"之后追加 ` → ${action}`；`LLM_HTTP_xxx` 从 `last_code`（test）或 `code`（list）解析；无 HTTP 码的失败（超时、网络）不加动作。文案不含上游文本。
- 测试：渲染层断言——模型行 401 显示含变量名的换 key 文案；卡片列表 404 显示"不提供模型列表接口"而不是"刷新列表"；`keyName` 缺失不出现 `undefined`。

## 7. 安全与边界

- 脚本输入（models.dev JSON）是不可信数据：只解析 JSON、白名单字段、正则校验 id、数值范围校验；脚本不触碰任何密钥。
- `latency_ms`、`usage`、`response_model` 都是数字或经正则校验的名字，响应里仍然没有上游文本。
- `knowledge-translate` 的 SSE 错误帧改为白名单：只有形如 `TRANSLATION_*` / `CANONICAL_IMPORT_REQUIRED` 这类 `^[A-Z][A-Z0-9_]{2,60}$` 的代码原样发出，其他一律 `TRANSLATION_FAILED`（r2：底层 `reader.read()` 拒绝的原始 message 此前会被原样发出）。
- 流式 usage 只用于结算与用量行；仍不信任供应商报告的 `model` 作为业务判断（与 `LLM_MODEL_MISMATCH` 的诊断用法一致）。
- D 引入的行为变化：流式预留从"保持到对账"变为"有 usage 就当场结算"；对账逻辑对已结算行是幂等的（`spend_settle` 的 `replayed`）。翻译产物配方不变（§5.1）。

## 8. 测试清单

单元：`llm-known-models.test.js`（扩：完整条目五字段、deepseek-chat 能力）、新 `llm-known-models-sync.test.js`（fixture 跑脚本函数：过滤、截断、汇率校验、价格上限）、`llm-providers.test.js`（DISCOVERY / stream_usage）、`llm-models-list.test.js`（latency_ms）、`llm-adapt-usage.test.js`（transportOptions；requestParameters 不变）、`knowledge-translate.test.js`（配方逐字不变；sink.usage；编号错误仍结算；finish 被 await）、`llm-client.test.js`（流式 settle/keep、finish Promise 时序）、`llm-settings.test.jsx`（卡片两级文案、按钮、动作文案、无 undefined）、`model-filter` 共享正则。
全量：vitest 全套、trust-boundary gate（无 RPC 变化，预期基线不变）、`scripts/test-llm-settings-browser.mjs`。
生产：F 项由 owner 点击确认。

## 9. 实施切片（单 PR，提交按序）

1. B 策略记录 + models-list 改造（纯重构，测试不变）
2. A `model-filter.js` 共享正则 → 脚本 + fixture 测试 → 生成数据文件 → known-models 合并
3. C latency_ms + ProviderCard/LlmSettings 改造 + 测试
4. D 请求字段 + 流读取 usage + client 结算 + 路由
5. E 动作文案
6. 文档：供应商优先设计 §3① 注记作废；ops 文档 `2026-10-18-llm-add-provider.md` 补"更新内置默认值"步骤

## 10. 增补（2026-10-23，W5 设计复审）

背景：C/D/E 已在 2026-10-18 随 `1d22cb47`、`40dfc0fb` 实现并经 #138 合入 main；其后设置中心（#132）、供应商优先页（#130/#131）与 llm-registry（#135–#138）改动了周边代码。本次 Codex（gpt-6.1-sol, low）把 §4–§8 对着今天的代码重新审了一遍：**P1 无**，P2 五条、P3 七条。处置如下。

| # | 级别 | 结论 | 处置 |
|---|---|---|---|
| 1 | P2 | 流式 `finish()` 只校验 token，未校验成本在 `0..1e12` | 已修：成本不合法按"无 usage"处理（`keep`，用量行不写 token/成本）；非流式 `settleFrom` 同样的边界；两处都有边界测试 |
| 2 | P2 | 非流式 `parseResponse` 接受超 `integer` 的 token、未校验 Gemini 输出之和与任意 `response_model` | 已修：`count()` 限 `0..2147483647`，Gemini 候选+思考之和同样受限，`response_model` 走与流式相同的正则；`llm-providers.test.js` 覆盖 |
| 3 | P2 | 卡片列表失败对所有 `bad_request` 都写"不支持列表接口"（402 会自相矛盾） | 已修：只有 HTTP 404 用该摘要，其他沿用类别文案；测试覆盖 402 / 400 |
| 4 | P2 | 结算失败（`once()` 先关闭句柄、RPC 失败只记日志；`usage.js` 写用量也可能丢）没有本流程内的恢复 | **不在本包修**：这是对账的职责，已落到 W4（`llm_spend_reconcile`：`llm_private.usage` 有记录按实际结清，无记录的流保持预留并计数）。本包保证的是"有 usage 就当场尝试结算，失败/未知保持 reserved"，与 §5.3 一致；`spend_settle` 的幂等性使 W4 重试安全。记入 W4 范围 |
| 5 | P2 | 缺路由级"结算慢于等待窗口"测试 | 已补：延迟 `SETTLEMENT_WAIT_MS + 300` ms 的 settle，断言 `keepAlive` 注册早于 SSE 关闭、此时 settle 未完成，之后才完成 |
| 6 | P3 | 密钥未配置的失败对象缺 `latency_ms` | 已修：`latency_ms: 0` |
| 7 | P3 | registry `deriveProviders` 对 Gemini 也给 `stream_usage: true`（§5.1 要求 gemini 无此字段） | **未改**：`packages/llm-registry` 被 Alpha/Vox 共用，且传输层按协议门控（`transportOptions` 要求 `openai_compatible`），不会向 Gemini 发该字段；改动共享包的收益小于风险，留给 registry 的下一次发布 |
| 8 | P3 | 缺 `stream_usage` true/false 下配方相同的测试 | 已补（`translation-contract.test.js`） |
| 9 | P3 | 缺 `key_in_use` 缺失的渲染层测试 | 已补（`llm-settings.test.jsx`） |
| 10 | P3 | 协议错误"不再读"的测试把后续帧放进同一 chunk，无法发现多读 | 已改：每帧一个 chunk、`highWaterMark: 0`，断言 `read()` 恰好一次 |
| 11 | P3 | 生成器 fixture 无逐字节整份输出断言 | **未改**：脚本已迁到 registry 包（`llm-registry-models.test.js` 覆盖过滤与范围），整份 golden 属于该包 |
| 12 | P3 | `2026-10-11-spend-admission-rollout.md` 仍写"流预留保持到对账" | 已改：保留原文，追加 2026-10-23 更新段 |

DB harness：`test-llm-spend-wiring-db.mjs` 新增流式用例（请求带 `stream_options.include_usage`；有 usage → 账本 `settled` 且金额等于按价格折算的实际值、`llm_private.usage` 带 token；无 usage → 账本保持 `reserved`、用量行 token 为空）。`test-user-spend-db.mjs` 不需要扩展（`spend_settle` 契约未变）。
