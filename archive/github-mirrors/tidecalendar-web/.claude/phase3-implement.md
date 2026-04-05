# Phase 3 Implementation Prompt

把以下内容粘贴到新的 Claude Code 终端即可开始实现：

---

```
请阅读以下三个设计文档，然后按照 Phase 3.0 MVP 的范围逐步实现。

1. 设计文档（产品需求 + API 规格）：
   ~/.gstack/projects/humaner/osborn-main-design-20260324-050750.md

2. CEO Plan（产品愿景 + 扩展范围 + 分阶计划）：
   ~/.gstack/projects/humaner/ceo-plans/2026-03-24-phase3-osb-butler.md

3. 工程测试计划（测试策略 + 边界情况）：
   ~/.gstack/projects/humaner/osborn-main-eng-review-test-plan-20260324-055203.md

工作目录：/Users/osborn/tidecalendar-web

## 实现范围：Phase 3.0 MVP

按以下顺序实现，每完成一个步骤就 commit：

### Step 1: 基础设施
- 提取 `app/api/lib/telegram.js`（从 notify/route.js 中抽出 sendTelegram）
- 创建 `app/api/lib/llm.js`（LLM 调用封装，含 JSON 提取 + retry + timeout）
- 安装 @upstash/redis，创建对话记忆读写工具函数

### Step 2: 理解引擎核心
- 创建 `app/api/understand/route.js`（纯引擎：文字进、JSON 出）
  - Bearer Token 认证（复用 app/api/lib/notion.js 的 auth）
  - LLM 分类（目标 vs 日程 vs 更新 vs 删除 vs 查询 vs 纠正 vs unknown）
  - 规则引擎后处理（默认时长、category 推断、enrichTitle）
  - 对话记忆（Upstash Redis，最近 5 条上下文）
  - 管家人格（system prompt 中定义 OSB 的说话风格）
  - Notion 写入（调用现有的 notion-goals 和 notion-schedule 的逻辑）

### Step 3: Telegram 适配层
- 创建 `app/api/webhook/route.js`（Telegram webhook 接收器）
  - X-Telegram-Bot-Api-Secret-Token 验证
  - 文字消息 → 调用 /api/understand → sendTelegram 回复
  - 语音消息处理留 TODO（Phase 3.1）

### Step 4: 覆盖更新 + 删除 + 纠正
- 更新：Notion filter 按日期缩小 → 单匹配直接改，多匹配列候选
- 删除：确认后 Notion archive（软删除）
- 纠正：跨 DB 移动（创建新 + archive 旧，含回滚逻辑）

### Step 5: 测试
- `__tests__/understand.test.js` — 规则引擎、分类路由、错误处理（mock LLM）
- `__tests__/llm.test.js` — JSON 提取、retry、timeout
- `__tests__/webhook.test.js` — auth、消息类型路由
- `__tests__/eval/classify.eval.js` — 30+ 中文案例，分类准确率评估

## 关键工程决策（已锁定）

- /api/understand = 纯引擎（文字进、JSON 出），/api/webhook = Telegram 适配层
- 对话记忆用 Upstash Redis（免费层，<5ms）
- LLM JSON 解析：正则提取 + retry 1 次
- LLM model refusal 必须检测并友好提示
- Cross-DB move（纠正）必须有回滚（创建成功但 archive 失败时删除新页面）
- 覆盖更新优化：单匹配时跳过第二次 LLM 调用

## 现有可复用代码

- `app/api/lib/notion.js` — auth(), getNotion(), shanghaiToday(), validateSchema()
- `app/api/notion-schedule/route.js` — mapPage(), buildProperties() 的模式
- `app/api/notion-goals/route.js` — VALID_COLUMNS, mapPage() 的模式
- `app/api/reschedule/route.js` — LLM prompt 模式参考（但不直接复用代码）
- `app/api/notify/route.js` — sendTelegram(), fetchTodayGoals(), fetchTodaySchedule()
- `components/lib.js` — enrichTitle()

## 环境变量（需要新增）

- UPSTASH_REDIS_REST_URL — Upstash Redis REST URL
- UPSTASH_REDIS_REST_TOKEN — Upstash Redis REST Token
- OPENAI_API_KEY — 已有（reschedule 用的）
- TELEGRAM_BOT_TOKEN — 已有（notify 用的）
- TELEGRAM_CHAT_ID — 已有（notify 用的）
- TELEGRAM_WEBHOOK_SECRET — 新增，Telegram webhook secret token

请先阅读三个文档，然后从 Step 1 开始实现。每完成一个 Step 就 commit，commit message 用中文。
```
