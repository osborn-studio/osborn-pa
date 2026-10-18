# 工作包：OsbornAlpha 接入跨应用 LLM 注册表（L0）并重做 LLM 设置板块

发包方：PA session（osbornPA9.25）。接包方：OsbornAlpha 的 Claude session。owner 决定（2026-10-18）：PA 先做注册表，Alpha "也需要更新 LLM provider 设置板块，一并考虑，发包给它去做"。

## 0. 先读

- 提案与 owner 决定：`Osborn-PA/docs/research/2026-10-18-llm-provider-layer-cross-platform-proposal.md`（§4 三层一包、§7 决定、§8 三阶段：PA Cloud 注册表端点 → provider 价格 → 审计网关）
- L0 规格：`Osborn-PA/docs/superpowers/specs/2026-10-18-llm-registry-l0-design.md`
- 包：`Osborn-PA/packages/llm-registry/`（分支 `codex/llm-provider-learnings`，PR 待开）。`data/providers.json`（15 家，含 Alpha 别名）、`data/models.json`（451 个模型）、`schema/*.json`、`src/derive.js` 的 `deriveProviders('alpha')`、`fixtures/urls.json`。
- PA 的参考实现：`apps/web/components/settings/llm/*`（供应商优先三步流、两级测试、动作文案）、`apps/web/app/api/lib/llm/models-list.js`（GET /models 刷新，1 MB 上限，10 分钟缓存）。

## 1. Alpha 现状（接包方请核对）

| 项 | 现状 | 问题 |
|---|---|---|
| 目录 `src/lib/llm/providers.ts` | 5 家：ark（ARK coding plan，Anthropic 协议）、deepseek、openai、kimi（.cn）、minimax（`/text/chatcompletion_v2` 旧路径） | 手敲；MiniMax 走旧版接口；默认模型 `MiniMax-Text-01` / `moonshot-v1-32k` / `gpt-4o` 已过时 |
| 密钥 | BYOK：每用户一行 `llm_settings`（provider, model, AES-GCM 密文），env 回退 `*_API_KEY`（`KIMI_API_KEY`） | 与注册表 `secret.env` 命名不同（`MOONSHOT_API_KEY`） |
| 适配器 | `openai-compat.ts` + `anthropic-compat.ts` | 已有两族，好；无模型列表获取、无用量/价格 |
| 设置页 `LlmSettings.tsx` | 下拉选供应商 → 填 key → 填模型名 → 测试（1 token ping）→ 保存 | 模型名手敲；测试错误把上游 `e.message` 原样显示（可能含敏感文本） |

## 2. 目标

1. **目录来自注册表**：`providers.ts` 的 `PROVIDERS` 由 `deriveProviders('alpha')` 派生（协议映射 `openai-chat-completions → 'openai'`，`anthropic-messages → 'anthropic'`；Alpha 别名 `ark→doubao`、`kimi→kimi_cn`、`minimax→minimax_cn`）。**存量兼容**：`llm_settings.provider` 里已存的 `ark/kimi/minimax` 通过 `aliases.alpha` 反查，不迁移数据。ARK coding plan 用 `doubao` 的 `anthropic-messages` 端点（`https://ark.cn-beijing.volces.com/api/coding` + `/v1/messages`）——`endpointFor('alpha', doubao)` 默认给 OpenAI 端点，Alpha 需按别名 `ark` **显式选 anthropic 端点**（或在注册表给 Alpha 加 `preferred_endpoint` 字段，和我商量）。
2. **MiniMax 切到 `/v1/chat/completions`**（注册表端点），默认模型从 `models.json` 取最新（如 `MiniMax-M2.5`）；`MiniMax-Text-01` 留作存量用户可继续用。
3. **设置页重做**（参考 PA 三步流，但保留 BYOK）：选供应商 → 填 key（显隐 + "获取 Key"链接来自 `links.api_key`）→ **测试连接 = GET discovery_path**（用用户刚填的 key，返回 `latency_ms` 与模型数，不发聊天请求、不计费）→ 从返回列表 ∪ `models.json` 勾选模型（显示上下文 / 参考价 / 能力）→ 保存 → 模型行"真实调用测试"（现有 1 token ping）。UI 状态词汇用 Vox 的三轴：`configured_unverified` → 测试通过后 `ready`。
4. **错误文案给动作**：401/403 → 换 key；402 → 充值；404 → 刷新列表重选；429/5xx → 稍后。**不再把上游 `e.message` 原样渲染**（只给类别 + HTTP 状态，与 PA `errors.js` 一致）。
5. **价格**：先用 `models.json` 的参考价展示（`referencePrice()`），等 PA 的只读端点 `/api/llm-registry/v1/models.json` 上线后改为启动时拉取、本地快照兜底（阶段 1）。Alpha 自己的计费/配额逻辑不变。

## 3. 非目标
- 不改 Alpha 的 BYOK 模型与 `llm_settings` 表结构；不动 `resolveLlm()` 的解析顺序。
- 不接 Gemini 原生协议（Alpha 若要 Gemini，走注册表的 OpenAI 兼容端点 `/v1beta/openai`，`deriveProviders('alpha')` 已这样给）。
- 不做网关。

## 4. 验收
- `deriveProviders('alpha')` 覆盖现有 5 家且 `base`/`chat_path` 与现 `providers.ts` 逐字相同（MiniMax 除外，有意切换，写进变更说明）；存量 `llm_settings.provider` 三个旧 id 都能反查。
- 设置页：无 key 时测试按钮禁用；GET discovery 失败显示类别 + 状态码 + 动作，不含上游文本；模型列表可搜索、默认只看聊天模型（`@osborn-pa/llm-registry/model-filter` 的 `NON_CHAT`）。
- 单测 + Playwright 走查；Codex review 至无 P1/P2。
- 变更说明写进 Alpha 的 `docs/`，并回报 PA session 两件事：Alpha 需要注册表增加什么字段；Alpha 实际使用的别名是否与 `providers.json` 一致。

## 5. 依赖与顺序
- 注册表以 PA PR 为准；在 PR 合并前 Alpha 可先把 `packages/llm-registry/data/*.json` 复制一份到 `src/lib/llm/registry/`（标明来源 commit），PR 合并后改为依赖发布包或 git 子树。
- 有任何 schema 层面的需求（如 `preferred_endpoint`），先发消息到 PA session，不要在 Alpha 侧 fork 字段。
