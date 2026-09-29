# PA 可配置大语言模型（第一阶段）设计

2026-09-29。owner 决定：先做 PA，Brain 放到第二阶段；润色默认 `qwen-flash`；密钥留在 Vercel 环境变量。
参考：`osborn-studio/osvox` 的 LLM 适配层（`runtime/llm_provider.py`、`provider_settings.py`、`engine/api/admin.py`），
以及 LiteLLM / Vercel AI SDK / OpenRouter 的通行做法。
修订 1：按 Codex 设计审计（2 个 P1、8 个 P2、1 个 P3）修改；修订 2、3：按第二、三轮复审修改。见文末“审计处理”。

## 1. 目标与边界

- 在一个后台页面（`/settings/llm`，仅 owner 浏览器会话）切换 PA 各类文字任务用的模型，例如把润色从 OpenAI 换到 Qwen，
  不改代码、不重新部署。
- PA 线上（Vercel）所有文字类 LLM 调用走同一个客户端：统一回退、截止时间、JSON 处理、用量与费用记录。
- **不在范围**：Brain 的文章分析模型（第二阶段，见 §10）；语音转写与 Whisper；向量嵌入（SiliconFlow）；
  图像理解（`callVision`）；TTS（MiniMax）；正文抽取（Jina）；
  离线导入脚本 `apps/web/scripts/import-document.mjs`（在本机运行、自带密钥，两处直连 OpenAI 保持现状，后续单独处理）。
- **不做**：自定义接口地址。新增供应商走代码评审（见 §5）。

## 2. 现状（2026-09-29，已逐处核对）

共用客户端 `apps/web/app/api/lib/llm.js`：

- `callLLM`：按“密钥是否存在”组成链 OpenAI（`gpt-4o-mini`）→ Qwen（国内地址，`DASHSCOPE_TEXT_API_KEY || DASHSCOPE_API_KEY`，
  `qwen-turbo`）→ Gemini（`gemini-2.0-flash`）；每个供应商最多试 2 次，任何错误都换下一个；超时 15 秒，全失败返回 `{ok:false}`。
- `chatCompletion`：`gpt-4o-mini` → 美国地址 `dashscope-us…` + `DASHSCOPE_API_KEY`，模型写成了语音识别模型 `qwen3-asr-flash-us`（缺陷）；
  任何错误都回退；回退时去掉 `response_format`；超时 30 秒。
- Gemini 把密钥放在 URL 查询串里（缺陷）；错误信息里带上游响应原文前 200 字。

调用点与本设计的任务名：

| 调用点 | 现用入口 | 任务名 | 输出 |
|---|---|---|---|
| `journal/route.js:47` 日记润色 | `chatCompletion` | `polish` | 文本 |
| `lib/knowledge/classify.js:30` 分类 | `callLLM` | `classify` | JSON |
| `lib/knowledge/classify.js:64` 标题生成 | `callLLM` | `title` | 文本 |
| `understand/route.js:65` 意图理解 | `callLLM` | `understand` | JSON |
| `prompt-kit understand-rules.js:65`（经 `understand/route.js:123,128` 注入）语义匹配 | `callLLM` | `understand_match` | 数字 |
| `knowledge-briefing/route.js:126` 简报 | `chatCompletion` | `briefing` | JSON |
| `lib/knowledge/grain-extract.js:78` 颗粒抽取 | `chatCompletion` | `grain` | JSON |
| `portal-translate/route.js:51` | 直连 OpenAI | `portal_translate` | 文本 |
| `reschedule/route.js:47` | 直连 OpenAI | `reschedule` | JSON |
| `voice-command/route.js:48` | 直连 OpenAI | `voice_command` | JSON |
| `knowledge-translate/route.js:124` 双语翻译（流式、按 25 段分批，最多 20 批） | 直连 OpenAI | `translate` | 流式文本 |
| `lib/knowledge/digest-artifacts.js:63` 摘要（锁定 `gpt-4o-mini-2024-07-18`，校验返回模型与 `finish_reason`） | 直连 OpenAI | `digest` | JSON |

持久化影响：翻译与摘要是**不可变产物**（recipe 键，见 §8）；日记润色结果会写回日记（`timeline-journal.js:61`），
颗粒按序号替换写入（`grain-store.js:45`）——没有 recipe 契约，但换模型会影响之后写入的持久数据。

## 3. 核心概念

| 概念 | 含义 | 谁能改 |
|---|---|---|
| 供应商 provider | 协议（`openai_compatible` / `gemini`）+ 固定接口地址 + 允许使用的密钥变量名（按顺序取第一个存在的） | **代码**（部署时固定，见 §5） |
| 模型 model | 供应商 id + 模型名 + 上下文与输出上限 + 能力（`json_mode`、`json_needs_keyword`、`stream`）+ 可选 `expect_response_model`（返回模型须完全相等）+ **带版本的单价**（人民币微元/百万 token，输入、输出） | 页面 |
| 任务配置 profile | 任务名 → 首选模型 + 有序回退列表 + 温度 + 输出上限 + 单次尝试超时 + 总截止时间 + 输出模式（文本 / JSON / 流式） | 页面 |

调用方写 `complete({ task: "polish", messages, ... })`，不写供应商或模型名。

## 4. 存储：一份带版本的配置文档

- 新 schema `llm_private`（`anon`/`authenticated` 无任何权限，只经服务端 API 访问）：
  - `config_version(id bigserial, config jsonb, created_by uuid, created_at, note text)`：最新一行就是当前配置；
    保存 = 整份校验后追加新版本；回滚 = 把旧版本内容再存为新版本。
    **只追加由数据库强制**：撤销所有角色（含 `service_role`）的 `UPDATE`/`DELETE`/`TRUNCATE`，并加 `BEFORE UPDATE OR DELETE` 触发器拒绝。
  - `usage`：见 §7。
- 保存走 RPC `llm_config_save(expected_version, config, note, actor)`：在同一事务里校验版本号（乐观并发，不符返回 `LLM_CONFIG_CONFLICT`）、
  追加版本、写 `audit_log`（谁、从哪个版本到哪个版本、变更摘要）。
- 读取与数据库故障（修订：**默认拒绝，不静默回到内置配置**）：
  - 每个服务端实例缓存最近一次成功读取的配置（last-known-good），30 秒后后台刷新。
  - 刷新失败时继续用 last-known-good，最长 15 分钟；超过 15 分钟或冷启动读不到时，LLM 调用返回 `LLM_CONFIG_UNAVAILABLE`（503）。
  - 只有部署环境变量 `LLM_CONFIG_OUTAGE_POLICY=builtin` 显式开启时，才在上述情况改用代码内置的初始配置（与首个版本相同）。
  - 说明：翻译、摘要本身还依赖数据库做来源核对、领取与发布，数据库整体不可用时它们无论如何都会失败，内置配置不能让它们继续工作。
- 首个版本（迁移写入）**逐项复现当前行为**，只有润色改为 `qwen-flash`（§9 列出全部行为变化）。

## 5. 密钥与目标地址（修订：凭据绑定到地址，不可由配置改动）

- 密钥只在 Vercel 环境变量里；配置只引用**供应商 id**，不引用变量名，也不能写地址。页面只显示每个供应商“已配置 / 未配置”和所用变量名，从不返回密钥内容。
- 供应商目录写死在代码 `lib/llm/providers.js`，每项把一个固定 HTTPS 地址与允许的密钥变量名绑定：

  | id | 地址 | 密钥变量（按序取第一个存在的） |
  |---|---|---|
  | `dashscope_cn` | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_TEXT_API_KEY`、`DASHSCOPE_API_KEY` |
  | `dashscope_us` | `https://dashscope-us.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` |
  | `openai` | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
  | `deepseek` | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` |
  | `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `GEMINI_API_KEY` |

- 配置里出现目录外的供应商 id，整份拒绝保存；运行时也再校验一次。一个密钥只会发往它绑定的地址，编辑配置无法把 `OPENAI_API_KEY`、
  `JINA_API_KEY` 等任何变量发到别处。新增供应商或地址 = 改 `providers.js` + 代码评审 + 部署。
- 请求一律 `redirect: 'error'`（不跟随重定向）；地址固定为公网域名，不接受 IP 或内网地址，因此不需要运行时 DNS/SSRF 判定。

## 6. 统一客户端 `lib/llm/`

- `providers.js`：§5 目录与协议适配（OpenAI 兼容 / Gemini，Gemini 密钥走 `x-goog-api-key` 请求头）。
- `config.js`：读取、校验、缓存、故障策略（§4）。
- `client.js`：`resolveTask(task)` 与 `complete({ snapshot | task, messages, signal, validate, stream })`
  1. **快照**：`resolveTask` 解析一次配置，得到不可变快照 `{task, config_version, 尝试列表, 生成参数}`。
     `complete` 可直接传入快照；只传 `task` 时内部解析一次。同一快照在其生命周期内不再读配置。
     多步操作（翻译的全部批次、摘要的 读取→领取→生成→发布）必须在第一步之前解析一次，并把同一快照传给每一步（§8）。
  2. **跳过缺密钥的供应商**（与现状一致）。尝试列表为空时返回 `LLM_NOT_CONFIGURED`。
  3. **总截止时间**：每个任务有 `deadline_ms`，每次尝试的超时 = min(单次超时, 剩余时间)；剩余不足 1 秒时不再发起尝试。
     最多 3 次尝试（含首选）。
  4. **错误分类与回退**：

     | 类别 | 例子 | 行为 |
     |---|---|---|
     | `aborted` | 调用方 `signal` 取消 | 立即停止，**不再发起任何付费调用** |
     | `rate_limited` / `server_error` / `timeout` / `network` | 429、5xx、单次超时、连接失败 | 换下一个 |
     | `invalid_output` / `truncated` | JSON 解析失败、`validate` 不通过、`finish_reason` 非 `stop`、返回模型与 `expect_response_model` 不符 | 换下一个 |
     | `refused` | 模型拒答 | 立即失败，不回退（与现状一致） |
     | `auth` / `bad_request` | 401、403、其他 4xx | 该供应商本次跳过、换下一个，并在用量里记为配置错误（现状是任何错误都回退；保持可用性优先） |

     调用方的 `signal` 贯穿请求与响应体读取。
     拒答判定**按任务沿用现状**，不全局推广：`classify`、`title`、`understand`、`understand_match` 沿用 `callLLM` 的 `isRefusal` 子串判定；
     `translate` 沿用 `translation-stream.js` 的结构化拒答判定；其余任务（原 `chatCompletion` 与直连调用）不做拒答判定。
     每个任务用哪种判定是代码常量，页面不可改。
  5. **流式**：只在收到第一个输出字节之前允许回退；一旦开始向调用方输出，中途失败即整体失败，**不拼接另一个模型的输出**。
  6. **JSON**：模型声明 `json_needs_keyword`（Qwen）时自动在系统提示词末尾补一句含 “JSON” 的要求；
     不支持 `json_mode` 的模型不发 `response_format`（与现状 DashScope 回退一致）。
  7. 返回 `{ text, json?, provider, model, response_model, config_version, attempts, usage }`。
- `llm.js` 旧函数删除，调用点改为 `complete({task})`（任务名见 §2 表），`understand_match` 通过注入的函数带上任务名。
  现有调用点测试保留。

## 7. 用量记录（修订：可复算、有界、不阻塞请求）

- `llm_private.usage` 每次**尝试**一行：`id, at, call_id uuid（同一次 complete 相同）, attempt, task, config_version, provider_id, model,
  response_model, ok, error_class（§6 枚举，不存上游原文）, input_tokens, output_tokens（未知为 NULL，不记 0）,
  unit_price_input, unit_price_output, price_version, cost_micro_cny（token 未知时为 NULL）, latency_ms`。
  不存提示词、输出或用户内容。
- 写入：同一请求内的所有尝试收集在请求级记录器里，响应结束后用 Next.js `after()` **一次批量插入**；
  翻译 20 批也只写一次。写入失败只打一条不含内容的错误日志，不影响用户请求（接受极少量丢失，页面标注“尽力记录”）。
- 索引 `(at desc)`、`(task, at desc)`；保留 180 天：新增每日 cron `/api/llm-usage/retention`（cron 令牌鉴权，只调用一个删除过期行的 RPC，不涉及 LLM）。
- 只有 owner 会话能通过 API 读取（§8）。

## 8. 已存产物：翻译与摘要（修订：沿用现有 recipe 契约，单模型产物）

- 现状核对：两者的契约对象里已有 provider/model，recipe = `version:sha256(整个契约)`，已经涵盖模型、提示词与参数；
  翻译 recipe ≤ 100 字符，摘要 provenance 恰为 4 个字符串字段。**换模型不需要改表或 RPC。**
- 改法：契约记录的是**实际发出的请求**，而不是代码里的原始常量。由快照与协议适配之后得到：`provider`、`model`、
  适配后的提示词（含 `json_needs_keyword` 补上的句子；翻译为两种目标语言各自的提示词）、适配后的请求参数对象
  （`temperature`、`max_tokens`、是否带 `response_format` 及其值、`stream`），摘要另含 `timeoutMs`（= 单次尝试超时）。
  摘要 provenance 的 `prompt_hash` 同样对适配后的提示词取哈希。recipe 仍对整个契约取哈希，所以改模型、改参数或改能力开关
  （`json_mode`、`json_needs_keyword`）都会得到新 recipe，不会在同一 recipe 下产生不同内容。校验规则、分批大小等不可编辑字段保持代码常量。
  协议适配是纯函数，同一快照必然得到同一请求与同一 recipe。
- 快照范围：翻译路由在预检之前 `resolveTask('translate')`，用它算 recipe、做预检、跑全部批次并发布；
  摘要路由在读取与领取之前 `resolveTask('digest')`，同一快照贯穿领取、生成与发布。配置在中途被保存也不影响进行中的操作。
  首个配置版本给出与现在**逐字节相同**的契约（`openai` / `gpt-4o-mini`，`openai` / `gpt-4o-mini-2024-07-18`），
  测试断言 recipe 与当前常量相等——上线后所有已有产物照常命中。
- **产物任务不回退**：`translate`、`digest` 的回退列表必须为空（保存时校验）。原因：摘要的领取令牌绑定确切 recipe，换模型后无法用原令牌发布；
  翻译多批调用若中途换模型会产生混合模型内容与错误的来源记录。失败即按现有错误返回，owner 可重试或在页面改模型。
- 摘要模型须设置 `expect_response_model`（沿用现有“返回模型必须一致、`finish_reason` 必须为 `stop`”的校验）；
  `digest` 的 `deadline_ms` 不超过 50 秒（路由上限 60 秒，保留现有 45 秒单次超时）。现有 `validateDigest` 作为 `validate` 传入。
- **读取**：读取方只找当前 recipe。换模型后，旧产物仍在库里但不显示，直到重新生成；换回原模型即恢复可见。
  页面在修改 `translate`/`digest` 时明确提示这一点。第一阶段不做“浏览历史 recipe 产物”。

## 9. 首个配置版本与行为变化

首个版本复现现状：

- `classify`、`title`、`understand`、`understand_match`：`openai/gpt-4o-mini` → `dashscope_cn/qwen-turbo` → `gemini/gemini-2.0-flash`，超时 15 秒。
- `briefing`、`grain`：`openai/gpt-4o-mini` → `dashscope_us/qwen-turbo`（修正原来误用的语音模型名），超时 30 秒。
- `portal_translate`、`reschedule`、`voice_command`：`openai/gpt-4o-mini`，无回退（现状即无回退）。
- `translate`：`openai/gpt-4o-mini`；`digest`：`openai/gpt-4o-mini-2024-07-18`（`expect_response_model` 同名）。
- `polish`：`dashscope_cn/qwen-flash` → `openai/gpt-4o-mini`（**owner 决定的唯一有意变化**）。

其余行为变化（均有验收测试）：

1. 同一供应商不再原地重试第 2 次（原 `callLLM` 每个供应商试 2 次）；由回退列表与总截止时间代替。
2. 调用方取消时不再继续尝试（原实现没有取消）。
3. `briefing`/`grain` 的回退模型由 `qwen3-asr-flash-us`（实际不可用）改为 `qwen-turbo`。
4. Gemini 密钥改走请求头；错误信息不再包含上游响应原文。
5. 每次尝试写用量表（原来只打日志）。
6. `title` 改为文本输出模式：原 `callLLM` 要求输出能解析成 JSON，纯文本标题实际总是失败并退回“正文前 20 字”；改后标题真正由模型生成（仍保留前 20 字兜底）。
7. JSON 任务中，模型输出无法解析时换下一个模型；原实现同一供应商重试一次再换。拒答判定按任务沿用现状（§6），不新增到原来没有的任务。

## 10. 第二阶段：Brain（另行设计与发布）

Brain 的分析模型在约 10 处写死 DeepSeek：供应商代码、云端出网中继（只放行 `api.deepseek.com` 与 DeepSeek 专有请求体）、
运行配置 schema、预算账本（绑定模型与单价，不可改）、PA↔Brain 结果契约（PA SQL `valid_result`、`contract.js`、`http.js`、界面）。
换成 Qwen 需要这些一起改，并新建预算（显式迁移）。第二阶段让 Brain 的分析模型从 PA 配置里的“Brain 可用模型”中选择，
协调发布到云端。第一阶段不改 Brain。

## 11. 后台页面与接口 `/settings/llm`

鉴权（修订：精确到服务端契约）——所有接口（读配置、保存、历史、回滚、用量、测试调用）统一：

- 必须是已验证的浏览器会话：`identity.source === 'session'` 且 `userId === OWNER_USER_ID`（已配置且为 UUID）；
  **不接受**集成令牌、收件令牌、cron 令牌或“缺省即 owner”的回退。沿用 `brain-reading/http.js:18` 的写法。
- 写操作与测试调用：拒绝 `Sec-Fetch-Site: cross-site` 与不同源 `Origin`；只收 `application/json`；请求体 ≤ 64 KB、5 秒读完。
- 测试调用：每次只调用所选的**一个**模型，不回退。付费调用之前先经 RPC `llm_test_reserve(actor)` 原子占用额度：
  在 `llm_private.test_reservation` 表中加事务级 advisory 锁、统计近 1 小时的占用数，不足 20 才插入一行并返回，否则返回 `LLM_TEST_RATE_LIMITED`（429）。
  额度与用量记录无关，用量写入丢失也不影响限流。输入固定为一句很短的内置文本，不接受任意提示词。
- 所有响应 `Cache-Control: private, no-store`。

页面：

- **任务**：每个任务一行：首选模型、回退顺序、温度、输出上限、超时与总截止时间；“测试调用”按钮（**只在点击时**发一次请求，
  显示所用模型、耗时、token 与费用；从不自动触发）。修改 `translate`/`digest` 时提示 §8 的可见性影响；修改 `polish`/`grain` 时提示会影响之后写入的日记与颗粒。
- **模型**：模型名、上限、能力、`expect_response_model`、单价（改价格自动加价格版本）；停用而不删除。
- **供应商**：只读列表（id、地址、密钥是否已配置、所用变量名）。
- **历史**：配置版本列表（时间、谁、备注、变更摘要），可看差异、一键恢复。
- **用量**：按任务 / 模型的近 7 天调用次数、失败率（按错误类别）、回退次数、费用合计（未知 token 单独计数）。
- 保存前整份校验：供应商在目录内、首选与回退不重复、模型启用、能力匹配输出模式（流式任务只能选支持流式的模型）、
  产物任务无回退、数值范围、`digest` 截止时间 ≤ 50 秒。任一项不过都不保存。

## 12. 测试与验收

- 单元：配置校验（目录外供应商、重复、能力、产物任务回退、数值范围）；密钥绑定（任何配置都无法让某变量发往非绑定地址）；
  `redirect: 'error'`；错误分类与回退表逐行；取消后不再发起请求；总截止时间；流式首字节后不回退；JSON 关键词补充；
  Gemini 请求头；费用计算（未知 token 为 NULL）；故障策略（last-known-good、15 分钟、冷启动拒绝、`builtin` 开关）。
- 契约：首个配置版本下翻译与摘要 recipe 与当前常量逐字相等；换模型、改温度或输出上限都得到不同 recipe；摘要校验返回模型与 `finish_reason`；
  翻译多批与摘要领取→发布之间保存新配置，进行中的操作仍用原快照（模型与 recipe 一致）；
  切换 `json_needs_keyword` 使摘要 recipe 与 `prompt_hash` 都改变；只切换 `json_mode` 使 recipe 改变（`response_format` 不同）、`prompt_hash` 不变；首个版本下的适配后请求与当前请求逐字相等。
- 拒答：`classify` 等 4 个任务沿用子串判定；`briefing`、`grain`、`polish` 输出含 “I cannot” 不被判为拒答；翻译沿用结构化判定。
- 限流：并发 25 个测试调用只有 20 个通过额度占用；占用在付费调用之前。
- 数据库（一次性本地 PostgreSQL）：版本追加、乐观并发冲突、`service_role` 也不能改删历史、审计写入、用量批量插入与过期删除、权限。
- 接口：非会话身份（集成令牌等）、非 owner、跨站、错误内容类型、超大请求体全部拒绝；测试调用限流。
- 调用点：12 个调用点各自的原有行为测试保留并改为经 `complete`。
- 浏览器：`/settings/llm` 编辑、校验错误、测试调用（假服务端）、历史恢复。
- 生产验收：owner 在页面确认 `qwen-flash` 测试调用成功；日记润色实际走 Qwen；用量页出现记录；翻译与摘要已有产物仍命中。

## 13. 待 owner 确认的细节

- `qwen-flash` 的单价与输出上限需在页面录入官方数值（本文不写死，未经核实的数不进代码）。
- `qwen-flash` 须在 `dashscope_cn` + `DASHSCOPE_TEXT_API_KEY` 下可用，上线前用“测试调用”确认。

## 审计处理（Codex，2026-09-29）

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| 1 | P1 | 变量名规则 + HTTPS 不能阻止把密钥发到任意地址 | §5：供应商目录写死在代码里，密钥绑定固定地址；取消自定义地址；不跟随重定向 |
| 2 | P1 | “仅 owner”缺服务端契约 | §11：只认 `source==='session'` 的 owner，拒绝集成令牌等；同源、内容类型、大小、限流 |
| 3 | P2 | §7 误述产物契约 | §8：recipe 已含模型；不改表；首版契约逐字相等 |
| 4 | P2 | 回退与领取令牌、分批翻译冲突 | §6 请求级快照；§8 产物任务不回退 |
| 5 | P2 | “旧产物仍可读”无读取路径 | §8：明确只读当前 recipe，换回可见，页面提示 |
| 6 | P2 | 调用点清单不全、任务映射缺 | §1 排除离线导入脚本；§2 列 12 个调用点与任务名，拆出 `title`、`understand_match` |
| 7 | P2 | “除润色外不变”不准确 | §9 首版逐项复现（含锁定的摘要模型）并列出全部行为变化 |
| 8 | P2 | 缺取消、流式、总截止规则 | §6：错误分类表、取消不再调用、首字节后不回退、总截止、最多 3 次、保留任务校验 |
| 9 | P2 | 数据库故障回到内置配置会覆盖 owner 决定 | §4：last-known-good 15 分钟，之后拒绝；内置配置需部署开关 |
| 10 | P2 | 用量不可复算、写入量无界 | §7：`call_id`、配置与价格版本、单价入行；每请求一次批量写；未知为 NULL；错误只存类别；保留期 |
| 11 | P3 | 其他持久数据与审计不可变性 | §2 标注日记与颗粒；§4 配置历史由数据库强制只追加 |
| R2-1 | P2 | recipe 未包含可编辑的温度与输出上限 | §8：所有可编辑生成字段写进契约并参与哈希 |
| R2-2 | P2 | 快照只覆盖单次 `complete`，不覆盖多步产物操作 | §6 `resolveTask` + 传入快照；§8 在预检/领取前解析，贯穿到发布 |
| R2-3 | P2 | 用量行事后写入，无法作为限流依据 | §11：付费调用前经 RPC 原子占用额度，独立于用量记录；测试调用不回退 |
| R2-4 | P3 | 行为变化清单漏了拒答与纯文本标题 | §6 拒答保持立即失败；§9 补充第 6、7 条 |
| R3-1 | P2 | 能力开关改变实际提示词与请求，但不改 recipe | §8：契约记录适配后的提示词与请求参数，`prompt_hash` 同样取适配后 |
| R3-2 | P3 | 拒答判定被全局推广 | §6：按任务沿用现状（子串 / 结构化 / 无），代码常量 |
| R4-1 | P3 | `json_mode` 测试与 `prompt_hash` 定义矛盾 | §12：`json_mode` 只改 recipe，`prompt_hash` 仅随提示词变化 |

第四轮复审结论：NO P1/P2。
