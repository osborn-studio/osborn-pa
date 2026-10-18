# `/settings/llm` 供应商优先重做（大语言模型配置 · 第二阶段）设计

2026-10-18。owner 决定：**1A** 密钥继续只放 Vercel 环境变量（页面永不显示、不输入密钥）；新增供应商 **Kimi、智谱、MiniMax、OpenRouter**；**3A** 整页重做。审计：Codex gpt-6-astra r1 → 1 P1（价格留空会被费用准入拒绝）+ 1 P2（测试只读已保存配置）；r2 → 2 P2（测试须与保存版本一致；任务选择器须解释 translate/digest 的校验条件）；r3 → 2 P2（输出上限条件适用于所有任务；返回模型名不按供应商预填、以核验为准）；r4 → 2 P2（任务目录全部 12 项；在途测试响应按 seq/版本/编辑代次匹配）；r5 → 1 P2（返回名不匹配的测试失败要带实际返回名供修复）；r6 → 1 P2（该诊断信息如何从 client.js 穿透到 admin.js 并与§2 非目标相容），均已并入 §3②/§3③/§6/§9。参考：Vox Agent `LLMSettingsCard.swift` / `ModelListFetcher`（先选服务商 → 一键刷新模型列表 → 点选填入 → 摘要卡 + 测试/修改）。上一阶段设计：`2026-09-29-pa-llm-config-design.md`（§5 密钥绑定、§4 配置文档、§11 页面）全部沿用，本文只改页面与一个新接口。

## 1. 问题

现页面按"任务 → 模型 → 供应商"排布，与人的思路（我有哪家的 key → 这家有什么模型 → 哪个任务用它）相反；"添加模型"要手打模型名，提示只有 6 条硬编码；新模型 11 个空白输入框不知如何填；密钥是否可用藏在最后一个只读 tab 里；没有"测试连接"。

## 2. 目标与非目标

- 目标：不看文档也能在 3 分钟内把一家已配置密钥的供应商的某个模型接到某个任务上；每一步页面都告诉你"下一步做什么"和"为什么不能做"。
- 非目标：不改配置文档结构（`models` / `tasks` / 版本与历史照旧）；不改运行时调用链 `lib/llm/client.js` 的**行为**（允许两处只增不改的接口扩展：`testModel()` 可接收配置快照；`LLM_MODEL_MISMATCH` 错误对象附带经校验的实际返回名作为诊断信息，业务调用忽略它）；不在页面输入或存储密钥；不做 Brain 模型切换（仍只读展示）；不做 Ollama/本地模型（PA 跑在 Vercel 上）。

## 3. 信息架构：三步流（单页，纵向）

```
① 供应商        每家一张卡：状态 / 密钥变量 / 已启用模型数 / [测试连接] [刷新模型列表] [展开]
② 模型          展开卡片后：可勾选的模型列表（来自刷新结果 ∪ 已配置 ∪ 内置建议），勾选即加入；
                 每个已加入模型一行摘要（上下文 / 输出 / 能力 / 价格 / 最近测试），点开改参数、[测试调用]
③ 任务          服务端任务目录 `tasks.js` 的**全部**条目（现 12 项；translate / digest / polish / grain 只是例子），
                 每项：首选 → 回退1 → 回退2 选择器（按供应商分组、显示能力标签）+ 一句话说明用途与改动后果
──────────────  历史 / 用量：保留现有两个视图，移到页面底部的折叠区
```

保存模型不变：所有编辑进同一份草稿，底部一条"保存（备注）"；`expected_version` 乐观锁、保存后重载、保存期间锁定编辑——沿用现有实现。

### ① 供应商卡

| 状态 | 卡片表现 |
|---|---|
| 密钥已配置 | 正常色；"密钥：已配置（`DEEPSEEK_API_KEY`）"；按钮全部可用 |
| 密钥未配置 | 灰显；"未配置密钥 —— 在 Vercel 项目 `tidecalendar-web` 的 Production 环境添加变量 `MOONSHOT_API_KEY`，重新部署后生效"；只保留[展开]看已配置模型 |
| ~~测试连接~~（2026-10-18 作废，见 `2026-10-18-llm-provider-learnings-design.md` §4：卡片级改为 GET /models 的连接测试，真实调用只在模型行） | ~~用该供应商**第一个"已保存且启用且已填价格"的模型**调现有 `test`（`testModel()` 只读已保存配置）；没有则禁用并提示"先保存一个带价格的模型"；结果显示在卡上：`qwen-flash · 812 ms · 12/7 tokens · ¥0.0001` 或失败类别 |
| 刷新模型列表 | 调新接口 `list_models`（§5）；显示"N 个可用模型，x 分钟前刷新"；失败显示原因类别（密钥被拒 / 供应商不支持列表 / 超时），**并退回到内置建议列表**，不阻塞手动输入 |

### ② 模型列表与加入

- 列表 = 刷新结果 ∪ 已配置模型 ∪ 内置建议（`known-models.js`），去重，已配置的打勾且不可取消（取消在"已加入模型"里做"停用/移除"）。
- 默认过滤"聊天模型"：隐藏 id 含 `embedding|embed|tts|whisper|audio|transcri|image|dall|realtime|moderation|rerank|vision-only` 的条目；可关过滤；可搜索。
- 勾选即把模型加入草稿：默认值来自 `known-models.js`（上下文 / 输出上限 / `json_mode` / `json_needs_keyword` / `stream`，以及**建议价**）；未知模型用保守默认 128000 / 8192 / false / false / false，价格留空。
- **价格是调用的前提，不是可选项**（审计 P1）：`client.js` 对每次调用（含测试）先做费用准入，`admission.js` 在缺任一单价时拒绝为 `SPEND_BOUND_UNAVAILABLE`。因此：有建议价的模型预填并标"建议价 · 请按供应商价目核对"；没有价格的模型可以保存，但摘要行红字"未填价格：调用会被预算准入拒绝"，[测试调用] 禁用并给出提示，任务选择器里该模型显示为不可选项（"缺价格"）。不绕过费用准入。
- 手动输入仍然保留（任何供应商接受的模型名），放在列表底部"自定义模型名"。
- 每个已加入模型：一行摘要 + 展开编辑（现有全部字段，含 `expect_response_model`、价格）+ [测试调用] + [停用] + [移除]（移除会被 `validate.js` 挡住，如果任务链还在用它——页面先提示哪些任务在用）。
- **测试与保存的版本一致**（审计 r2 P2-1）：`test` 操作新增必填 `expected_version`；服务端直接从数据库读 `llm_config_current`（不经 `currentConfig()` 的 30 s/15 min 缓存），版本不等则返回 `LLM_CONFIG_CONFLICT` 要求页面重载，相等则用**这份快照**构建测试调用（`testModel()` 增加可选的配置快照参数；业务调用链的缓存策略不变），费用按同一快照的价格计算，响应带 `config_version`。这样"保存落到实例 A、测试落到实例 B 的旧缓存"不再可能测到旧配置。
- **在途测试响应与当前状态必须匹配才显示**（审计 r4）：两个测试入口（供应商卡"测试连接"、模型行"测试调用"）发起时记录 `{ seq, config_version, model_edit_generation }`；响应到达时三者仍与当前一致才写入结果和"采用返回名"按钮，否则丢弃。编辑模型字段使该模型的 `model_edit_generation` +1；保存/重载使 `config_version` 变化。编辑期间不锁定输入，只靠这个匹配规则防止旧结果回灌。
- **测试的对象永远是已保存配置**（审计 P2）：新加入但未保存的模型，[测试调用] 禁用并提示"保存后可测试"（沿用现页面语义）；已保存模型有未保存改动时同样禁用并提示"有未保存改动，保存后再测"；任何对该模型的编辑都清除它上一次的测试结果，避免旧结果误导。

### ③ 任务

`TaskChains` 遍历 `state.tasks`（服务端 `TASKS` 目录）的每一项，保留现有每项全部字段（模型链、温度、输出上限、单次超时、总截止）；页面未展示的字段原样保留在草稿里，保存不会丢失（审计 r4）。现有表格语义不变，改进：选择器按供应商分组 `<optgroup>`；选项文字 `qwen-flash · 128k · JSON`；每个任务下方一句说明（例：`digest —— 文章摘要（产物任务，只能一个模型；改动后已有摘要不再显示，直到重新生成）`）；产物任务的警告保留。

**每个任务的可选条件在选择器里直接可见**（审计 r2 P2-2，条件来自 `validate.js`，页面只是预先解释，服务端校验不放宽）：

| 任务 | 模型必须满足 | 不满足时选择器显示 |
|---|---|---|
| 所有任务 | 已启用；已填价格；`max_output_tokens ≥ 该任务的 max_tokens`（`validate.js:43`，对每个任务都成立） | `（已停用）` / `（缺价格）` / `（输出上限 4096 < 任务 6000）` |
| `translate` | 另加 `stream: true` | `（不支持流式）` |
| `digest` | 另加 `expect_response_model` 非空 | `（未填返回模型名）` |
| `polish` / `grain` | 无额外条件 | — |

任务的 `max_tokens` 被修改时，选择器的可选状态随之重算（已选中但不再满足的模型高亮为红并说明原因，保存仍由服务端拒绝）。

不可选项以禁用 `<option>` 呈现并带原因；任务行旁一个"去修改模型参数"链接滚动到该模型的编辑区。`expect_response_model` **不按供应商统一预填**（审计 r3：别名如 `gpt-4o-mini` 的实际返回名是快照名 `gpt-4o-mini-2024-07-18`，统一预填会让严格匹配失败）。只有 `known-models.js` 里带 `response_model`（经实际调用核验、附核验日期）的条目才预填；别名和未知模型留空，流程是"先测试 → 摘要行出现'采用返回名 `xxx`'一键按钮 → 保存 → 才能分配到 digest"。业务调用的严格匹配不放宽。
**已保存的返回名失效时同样可修**（审计 r5/r6）：`client.js` 在抛出 `LLM_MODEL_MISMATCH` 的那一处（解析结果仍在手上）把实际返回名经 `^[A-Za-z0-9._:/-]{1,100}$` 校验后放进错误对象的 `responseModel`（不合法则 `null`），最终 `LLM_ALL_FAILED` 包装保留 `lastCode` 与该字段；`admin.js` 的 `test` 分支按 `lastCode === 'LLM_MODEL_MISMATCH'` 识别，在测试专用失败响应里带 `response_model` 与 `config_version`，仍标记为失败；业务调用对该字段不作任何处理；页面经 seq/版本/编辑代次匹配后显示"采用返回名 `xxx`"，保存后重测。只有 `test` 操作返回这个字段，业务调用的 `LLM_MODEL_MISMATCH` 行为不变。

## 4. 供应商目录扩充（`lib/llm/providers.js`，部署时固定）

| id | 显示名 | 地址 | 密钥变量（按序取第一个存在的） | 协议 |
|---|---|---|---|---|
| 现有 6 项不变 | | | | |
| `kimi_cn` | Kimi（月之暗面 · 国内） | `https://api.moonshot.cn/v1` | `MOONSHOT_API_KEY` | openai_compatible |
| `kimi_intl` | Kimi（Moonshot · 海外） | `https://api.moonshot.ai/v1` | `MOONSHOT_INTL_API_KEY`, `MOONSHOT_API_KEY` | openai_compatible |
| `zhipu` | 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `ZHIPU_API_KEY` | openai_compatible |
| `minimax_cn` | MiniMax（国内） | `https://api.minimaxi.com/v1` | `MINIMAX_API_KEY` | openai_compatible |
| `minimax_intl` | MiniMax（海外） | `https://api.minimax.io/v1` | `MINIMAX_INTL_API_KEY`, `MINIMAX_API_KEY` | openai_compatible |
| `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | openai_compatible |

目录条目新增 `label`（显示名）和 `region`（cn / intl / us）供页面分组；密钥绑定规则（§5 上一阶段）不变：一个密钥只会发往它绑定的地址。owner 在 Vercel 加变量后重新部署即出现"已配置"。

## 5. 新接口 `list_models`

`POST /api/llm-config` `{ action: 'list_models', provider_id, force?: boolean }`，与其他操作同一鉴权（owner 浏览器会话、同源、有界输入）。

- 校验 `provider_id ∈ PROVIDERS`，否则 422 `INVALID_INPUT`；无密钥 → 200 `{ ok:false, code:'LLM_PROVIDER_NOT_CONFIGURED' }`。
- 请求：openai_compatible → `GET {base}/models`，`Authorization: Bearer`；gemini → `GET {base}/models?pageSize=200`，`x-goog-api-key`。`redirect:'error'`，总超时 8 s，响应体上限 1 MB（超出即 `LLM_MODELS_TOO_LARGE`）。
- 解析：openai 兼容取 `data[].id`；gemini 取 `models[].name` 去掉 `models/` 前缀，只保留 `supportedGenerationMethods` 含 `generateContent` 的。只接受符合 `^[A-Za-z0-9._:/-]{1,100}$` 的 id（与 `validate.js` 同一正则），去重、排序，最多 500 条。
- 响应：`{ ok:true, provider_id, models:[{ id, known:boolean }], fetched_at, cached:boolean }`。`known` = 在 `known-models.js` 有默认值。**绝不回传密钥、请求头或上游原文**。
- 失败分类沿用现有 `LLMError.cls`：`auth`（401/403）、`bad_request`（400/404 → 页面文案"该供应商不支持列表接口"）、`rate_limited`、`server_error`、`timeout`、`network`；响应 `{ ok:false, code, class }`，HTTP 200（不是服务端错误，是上游结果）。
- 缓存：进程内 `Map<provider_id, {models, fetched_at}>`，10 分钟；`force:true` 绕过。Vercel 多实例各自缓存，可接受。
- 速率：复用 `llm_test_reserve` 的思路？不——列表调用不计费、不进用量；只在服务端对同一供应商 10 秒内的重复请求直接返回缓存，防止抖动点击。
- 不写数据库，不改配置版本。

## 6. 内置默认值 `lib/llm/known-models.js`

`{ [provider_id]: { [model_name]: { context_tokens, max_output_tokens, json_mode, json_needs_keyword, stream, price?: { input, output, as_of }, hint } } }` + `suggest(provider_id)` 返回建议列表（替代现有 `PRESETS`）。`price` 为建议价（微元/百万 tokens，带 `as_of` 日期），页面预填并标"请核对"；表里没有的留空。价目会过期，表只是起点，用量页记的成本以 owner 保存的价格为准。首批：qwen-flash/turbo/plus/max（128k/8k，json_needs_keyword true）、deepseek-chat/reasoner（128k/8k；reasoner json 关）、gpt-4o-mini/4.1-mini/4.1（128k/16k json_mode true）、gemini-2.0-flash/2.5-flash（1M/8k，json 两项强制 false，与 `validate.js` 一致）、kimi-k2 系列（128k/8k）、glm-4.5/4.6（128k/8k）、MiniMax-M2 系列（200k/8k）、OpenRouter 常用 id 按 `vendor/model` 前缀匹配默认。表只影响**预填**，任何值保存前都经 `validate.js`；不认识的模型用保守默认并在摘要行标"默认值，未核对"。

## 7. 安全与边界

- 密钥：只在服务端 `providerKey()` 解析；`list_models` 响应与错误里不含任何请求头、URL 查询串或上游响应原文（与现有 `test` 同一纪律）。
- 页面与接口仍 owner-only、同源、`Cache-Control: private, no-store`。
- 模型 id 进入配置前经 `validate.js`；列表接口的 id 正则一致，防止把奇怪字符串写进配置。
- 刷新/测试按钮在请求中禁用，防重复；所有网络失败都显示为可重试状态，不显示空列表当"没有模型"。
- 信任边界门：新操作只读、不新增 RPC、不新增表；`http` 层会出现新的 action 分支，baseline 可能需要更新（`--update-baseline` 本地执行并审阅）。

## 8. 兼容与迁移

配置文档格式不变，无数据库迁移。现有 13 个 `llm-settings.test.jsx` 用例按新结构改写（任务选择器、保存 `expected_version`、产物任务警告、价格校验等语义全部保留）。`PRESETS` 删除，由 `known-models.js` 取代。

## 9. 测试与验收

- 单元：任务可选状态计算（输出上限对所有任务生效；translate 流式；digest 返回名；缺价；停用；任务 max_tokens 改动后重算）；`known-models` 只对带核验 `response_model` 的条目预填，别名留空；`test` 带 `expected_version`：版本不等→`LLM_CONFIG_CONFLICT`；相等→用数据库快照（模拟另一实例缓存着旧配置，仍测到新模型、费用按新价）；响应含 `config_version`。`list_models` 两种协议解析与过滤、1 MB 上限、超时与重定向拒绝、失败分类、缓存与 `force`、无密钥与目录外供应商；`known-models.suggest`；`providers.js` 新条目的密钥绑定（任何配置都不能让 `MOONSHOT_API_KEY` 发往非 moonshot 地址——沿用现有绑定测试模式）。
- UI（jsdom）：全部 12 个任务可见，编辑并保存后未展示字段不丢；测试中编辑模型 / 保存 / 重载后旧响应最后到达 → 被丢弃不显示；供应商卡状态三态；刷新成功→勾选→草稿出现带默认值和建议价的模型；刷新失败→退回建议列表且可手动输入；测试连接禁用条件（无已保存启用带价模型）；**缺价模型：可保存、测试禁用、任务选择器不可选、红字提示**；**新加入未保存 / 已保存有改动的模型测试禁用，编辑清除旧测试结果**；任务选择器分组；保存携带 `expected_version`；价格校验；移除被任务引用的模型时的提示。
- 回归（走真实 `admin → testModel → complete` 链路，只 mock 上游 HTTP 响应，不 mock `testModel`）：digest 已引用的模型返回名不匹配 → 测试失败但带实际返回名 → 采用 → 保存 → 重测成功；返回名不合法（超长/非法字符）时不提供采用按钮。
- 浏览器（Playwright chromium，本地）：完整路径 "刷新 → 勾选 → 填价 → 保存 → 测试 → 分配到 polish 与 digest（后者先补返回模型名）→ 保存 → 重载后仍在"；translate 分配时对不支持流式的模型显示禁用原因；320px 与桌面宽度各一遍，截图写 `./artifacts`（提交前删除）。
- 信任边界门 `http,table,rpc`（+ 本地 `browser`）通过。
- 验收：owner 在生产用 DeepSeek 卡"刷新模型列表"看到真实列表并加入一个模型 → 未填价格时测试被禁用并有提示 → 填价保存后测试调用成功；未配置密钥的 Kimi 卡显示应设的变量名。

## 10. 实施切片（单 PR，提交按序）

1. `providers.js` 目录扩充 + `label/region` + 绑定测试。
2. `known-models.js` + 测试。
3. `list_models` 接口（`lib/llm/models-list.js` + `admin.js` 分支）+ 测试。
4. 页面重做：`components/settings/llm/{ProviderCard,ModelPicker,ModelRow,TaskChains,HistoryUsage}.jsx` + `LlmSettings.jsx` 装配 + jsdom 测试改写。
5. 浏览器用例 + 文档（本文附验收记录；`docs/operations` 一页"如何接入一家新供应商"）。
