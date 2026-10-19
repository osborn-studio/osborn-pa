# 如何给 PA 接入一家新的大模型供应商

设计：`docs/superpowers/specs/2026-09-29-pa-llm-config-design.md` §5（密钥绑定）、`2026-10-18-llm-settings-provider-first-design.md` §4–§5。原则不变：**密钥只在 Vercel 环境变量里，一个密钥只会发往它绑定的地址；页面永不显示、不输入密钥。**

## 已有目录（2026-10-18）

| id | 显示名 | 地址 | 密钥变量（按序取第一个存在的） |
|---|---|---|---|
| `dashscope_cn` | 阿里云百炼 · 国内（Qwen） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_TEXT_API_KEY`, `DASHSCOPE_API_KEY` |
| `dashscope_us` | 阿里云百炼 · 美国 | `https://dashscope-us.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` |
| `dashscope_intl` | 阿里云百炼 · 新加坡 | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_TEXT_API_KEY`, `DASHSCOPE_API_KEY` |
| `openai` | OpenAI | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
| `deepseek` | DeepSeek | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` |
| `gemini` | Gemini | `https://generativelanguage.googleapis.com/v1beta` | `GEMINI_API_KEY` |
| `kimi_cn` | Kimi · 国内 | `https://api.moonshot.cn/v1` | `MOONSHOT_API_KEY` |
| `kimi_intl` | Kimi · 海外 | `https://api.moonshot.ai/v1` | `MOONSHOT_INTL_API_KEY`, `MOONSHOT_API_KEY` |
| `zhipu` | 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `ZHIPU_API_KEY` |
| `minimax_cn` | MiniMax · 国内 | `https://api.minimaxi.com/v1` | `MINIMAX_API_KEY` |
| `minimax_intl` | MiniMax · 海外 | `https://api.minimax.io/v1` | `MINIMAX_INTL_API_KEY`, `MINIMAX_API_KEY` |
| `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` |

## 启用目录里已有的一家（不改代码）

1. Vercel → 项目 `tidecalendar-web` → Settings → Environment Variables → Production：添加上表里的变量名，值为供应商控制台里生成的 key。
2. 重新部署（环境变量只在新部署里生效）。
3. 打开 `/settings/llm`：该供应商的卡片变为"密钥：已配置"。点 **刷新模型列表** 看真实可用模型，勾选加入；**填写输入/输出价格**（元/百万 tokens；没有价格的模型会被预算准入拒绝，不能调用）；保存；点 **测试调用**。
4. 摘要任务（`digest`）要求"返回模型名"精确匹配：先测试，用"采用返回名"按钮填入，再保存，然后才能把它分配给 digest。

## 目录里没有的一家（改代码 + 评审 + 部署）

1. `apps/web/app/api/lib/llm/providers.js`：加一行 `entry(protocol, base, keys, label, region)`。协议只有 `openai_compatible`（`/chat/completions`、`/models`）和 `gemini` 两种；地址必须是固定的 HTTPS；变量名以 `_API_KEY` 结尾。
2. `apps/web/__tests__/llm-providers.test.js`：把新 id 加进目录断言，并加一条"该变量不能发往别的地址"的断言。
3. 可选：`apps/web/app/api/lib/llm/known-models.js` 加几条默认值（上下文、输出上限、能力、建议价带日期）。**`response_model` 只在用真实调用核验过返回名后才填**，并写 `response_model_verified_at`。
4. PR → Codex 审查 → 合并 → 部署 → 再按上一节在 Vercel 加变量。

## 排错

| 现象 | 原因与处理 |
|---|---|
| 卡片灰显"未配置密钥" | 变量没加、名字拼错，或加了没重新部署 |
| 刷新模型列表："该供应商不支持列表接口" | 上游 `/models` 返回 404/400；用下方的内置建议或"自定义模型名"手动加 |
| 刷新："密钥被拒绝" | key 无效/无权限，或 key 属于另一个区域（例如国内 key 用在海外地址） |
| 测试调用被拒 `SPEND_BOUND_UNAVAILABLE` | 没填价格；补齐两个价格并保存 |
| 测试调用 `LLM_MODEL_MISMATCH` | 返回模型名与填写不一致；用"采用返回名"按钮改正后保存重测 |
| 测试调用 `LLM_CONFIG_CONFLICT` | 页面版本落后（另一个标签页保存过）；重新加载 |

## 2026-10-18 更新：目录与内置默认值来自注册表

- 供应商目录和内置模型默认值不再手写在 `apps/web/app/api/lib/llm/{providers,known-models}.js`，而是从 `packages/llm-registry/data/{providers,models}.json` 派生（`deriveProviders('pa')` / `deriveKnownModels('pa')`）。
- 加供应商：编辑 `packages/llm-registry/data/providers.json`（新 id、`secret.env`、端点、`aliases` / `sources.modelsdev`），**不要改已有条目的 id / secret.env 顺序 / base_url**（`compat/baseline-v1.json` 会拒绝）；要换地址就加新端点键或新 id 并把旧的标 `deprecated`。
- 更新内置默认值：`node packages/llm-registry/scripts/sync-models.mjs --fetch --usd-cny <当日汇率>`；人工覆盖写在 `data/models.overrides.json`（部分覆盖的上游条目消失时脚本会报错，补成完整条目或删掉）。PA 一侧的有效默认值变化要写进 `packages/llm-registry/fixtures/pa-baseline-v1.json` 的 `accepted_drift`。
- 设置页的"测试连接并刷新列表"只做 GET /models（不计费，显示延迟与模型数）；真实调用在模型行的"测试调用"。

## 2026-10-19 核对：MiniMax 路径

owner 在生产 `/settings/llm` 对 MiniMax（`minimax_cn`，`https://api.minimaxi.com/v1`）执行"测试连接并刷新列表"与模型行真实调用，均通过：OpenAI 兼容路径 `/v1/chat/completions` 与 `/v1/models` 可用。TokenHub 预设中的 `/anthropic/v1` 是 Anthropic 兼容端点，注册表已作为 `anthropic-messages` 端点另列，PA 不使用。
