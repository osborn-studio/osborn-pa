# OSBORN PA 全面重构蓝图 v2

版本：v2.0
日期：2026-07-03
作者：Claude Fable 5（基于 osborn-pa monorepo 六维并行代码审计）
状态：重构执行前基准文档（Phase 1 交付物，未动代码）
前置文档：`/01_active/OSBORN_PERSONAL_ASSISTANT_REFACTOR_BLUEPRINT.md`（v1，2026-04-03）、`docs/osborn-pa-cloud/01–37`、ADR-001~018

---

## 1. Executive Summary

**现状一句话**：OSBORN PA 已经是一个架构上相当健康的「单人中文 Life OS」——三层模型（capture clients → PA Cloud canonical → Obsidian 物化）已落地，Supabase 是 canonical 主库，862 个测试绿，monorepo 治理成熟；但它离「全球个人 AI 操作系统 + 可收费 SaaS」还差六件事：**多租户收尾（25%→100%）、i18n（0/10）、时区参数化、计费系统（0）、统一 bot adapter（0）、agent 协调层（0）**。

**核心判断**：

1. **不需要大爆炸重写**。v1 蓝图（4 月）提出的 monorepo 收敛已完成且质量好：`packages/domain` 契约驱动、clipper 产物自动生成、outbox 离线同步、ADR 体系齐全。v2 的工作是**在这个骨架上补齐 SaaS 化的缺失器官**，而不是换骨架。
2. **最危险的一个事实**：`/register` 页面代码开放注册，而 RLS 未启用、`MULTI_TENANT_READS` 未打开——若 Supabase 侧注册开关被误开，任何新注册用户将看到 owner 的全部数据。多租户收尾（内部 Phase 3/4）是所有商业化工作的硬前置。
3. **第二危险的事实**：同一个 Telegram bot token 被两套实现共用（legacy GCP Python bot + monorepo Vercel webhook），存在 webhook 路由竞争，且 legacy deploy.sh 中 token 明文硬编码。
4. **中文不只是 UI 问题**：117/132 个前端文件含中文，且中文已渗入业务逻辑层（四象限枚举 `project-priority.js`、动作关键词正则 `feishu/webhook/route.js:158`、`data/projects.json` 整包中文数据）。i18n 必须连同「中文作为逻辑 key」一起拆。
5. **Web3 结论先行**：现在一项都不做。唯一值得预埋的方向是「可撤销的 agent capability token + 可导出的个人数据主权」——这两者用普通 OAuth-style token 和现有 Markdown/JSON 导出就能实现 90% 的产品价值，密码学可验证性留作 Phase 8 可选扩展。

**推进顺序**（详见 §16）：Phase 0 止血（bot 双栈、注册风险确认）→ Phase 1 多租户收尾 + 时区/locale 数据模型 → Phase 2 Website 八模块 IA 重构 → Phase 3 bot adapter 统一 → Phase 4 CLI → Phase 5 agent 协调层 → Phase 6 计费 → Phase 7 全球发布 readiness → Phase 8 可选 Web3。

---

## 2. Current Architecture Audit

### 2.1 App structure（实测）

```
osborn-pa/  (github.com/gilosbornhello/osborn-pa, main @ 0c02319)
  apps/
    web/               # Next.js App Router 单体，414 文件，workspace 名 "human-calendar"
                       # 生产 = Vercel 项目 tidecalendar-web → humaner.me + osbornpa.com
    bot-telegram/      # Python GCP Cloud Functions（与 legacy tidecalendar-bot 同 token 并存！）
    clipper-chrome/    # 由 scripts/export-domain-artifacts.mjs 从 domain 契约生成
    clipper-safari/    # 同上，iOS 兼容 IIFE bundle
  packages/
    domain/            # KNOWLEDGE_ITEM/GOAL/SCHEDULE_ITEM/INBOX_ITEM schema + 枚举 + repo 契约
    sdk/               # payload 工厂（createKnowledgeSavePayload 等）+ 校验
    prompt-kit/        # understand NLU prompt + rules
  docs/osborn-pa-cloud/  # 37 篇设计文档 + ADR-001~018
  ops/                 # launchd 定时任务（db-export、vault sync）
```

- legacy `tidecalendar-web`（4 月停更）已退役，`apps/web` 是唯一生产源。
- `apps/web` 内部 API 已有分层：`app/api/lib/{services,repositories,runtime,auth,knowledge}`，`runtime/composition.js` 做 DI 组装——这是 v1 蓝图落实的成果，v2 应保留。

### 2.2 Data flow（实测）

```
[Clipper/Bot/Web UI/Voice]
      │ POST /api/knowledge-save | /api/understand | /api/life/*
      ▼
[PA Cloud (apps/web API)] ── LLM 链 OpenAI→Qwen→Gemini (api/lib/llm.js)
      │ canonical write
      ▼
[Supabase canonical]  goals / calendar_events / saved_urls / tasks
      │                / goal_event_links / goal_task_links / sync_log
      ├─→ articles_queue → Mac mini cron → Obsidian vault (Markdown 物化)
      ├─→ Notion（只读镜像 + 残留 write-through，ADR-015 规定退役方向）
      ├─→ 浏览器 IndexedDB outbox（离线写队列，5min 心跳 + 事件触发 replay）
      └─→ 每日 JSON 备份 → 外置 SSD（30 天保留，Supabase free plan 无自动备份）
Phase F（flag OFF）：vault 编辑 → vault-watcher → POST /api/sync/upsert-from-vault
                     （白名单字段 + server-wins + notes 3-way merge）
```

### 2.3 API routes（~40 条，按域分组）

- Knowledge 13 条（save/list/read/content/digest/extract/translate/tts/briefing/stats/sync/vault-image/digest-article）
- Schedule/Goals 5 条（notion-schedule、notion-goals 为 legacy shim，内部已走 Supabase；auto-shift、auto-gantt、reschedule）
- Life canonical 3 条（/api/life/{goals,calendar,links}）
- LLM/NLU 5 条（understand、voice-command、voice-diary、portal-translate 等）
- Bot webhook 6 条（feishu、telegram、discord、facebook、通用 webhook、notify）
- Portal/agent 4 条、sync/state 3 条、auth 3 条、calendar.ics 1 条

### 2.4 Supabase schema（实测，migrations 0009–0012）

| 表 | user_id | RLS | 备注 |
|---|---|---|---|
| goals | ✅（backfill 到 owner UUID） | ❌ | timezone 列存在，default 'Asia/Shanghai'，未用于展示逻辑 |
| calendar_events | ✅ | ❌ | 同上，含 recurrence_rule、notion_page_id 反向引用 |
| saved_urls | ✅ | ❌ | 知识 canonical，digest JSONB |
| tasks / goal_event_links / goal_task_links | ❌ | ❌ | 未 user-scope |
| sync_log | ❌ | ❌ | append-only change feed（触发器未接线） |
| articles_queue / app_state / agent_history / feishu_debug_log / mac_command_queue | 部分 | ❌ | app_state 有 user_id |

### 2.5 Notion legacy dependency

写路径已全部走 Supabase；`/api/notion-goals`、`/api/notion-schedule` 是兼容 shim（内部读 Supabase，写时 best-effort 双写 Notion 镜像）。风险低，但**残留双写没有明确退役日期**（设计文档 35 §5 自己也标注为待审计项）。

### 2.6 Bot architecture（实测：5 渠道，零共享 adapter）

| 渠道 | 运行时 | NLU | 语音 | 图片 | 文档 | 状态 |
|---|---|---|---|---|---|---|
| Telegram（legacy） | GCP Cloud Fn Python | 本地 fallback + /api/understand | ✅ | ✅ | ❌ | **与新版同 token 竞争** |
| Telegram（新） | Vercel /api/webhook | /api/understand | ✅ | ✅ | ✅ | |
| Feishu | Vercel /api/feishu/webhook | /api/understand | ✅ | ❌ | ✅ | 中文关键词正则硬编码 |
| Discord | Vercel /api/discord/interactions | ❌（仅命令） | ❌ | ❌ | ❌ | |
| Facebook | Vercel /api/facebook/webhook | ❌ | ❌ | ❌ | ❌ | 近休眠 |

重复实现：URL 检测 ×4、Whisper STT ×3、NLU fallback 策略 ×2、knowledge-save payload 拼装 ×5。所有渠道以单一 owner 身份接入（共享 `INBOX_TOKEN` + 硬编码 `AUTHORIZED_CHAT_ID`）。

### 2.7 Clipper architecture

全项目最健康的一层：瘦客户端、契约自动生成（`export-domain-artifacts.mjs` 含 `--check` 防漂移）、dedup 全在服务端、`saved/queued/duplicate` 语义稳定。缺口：channel/token 硬编码在生成产物里、无 strategy 选择 UI、无语音/文件捕获。

### 2.8 Frontend architecture

- 状态：localStorage（legacy）+ IndexedDB repos + Supabase 云备份 app_state 三轨并存
- 样式：inline CSS-in-JS + JARVIS 设计 token（globals.css 115 行），无 Tailwind/CSS Modules，无 media query（用 JS 量 viewport）
- PWA：Service Worker + outbox + Add-to-Home，Capacitor 被 ADR-017 推迟

### 2.9 Duplicated logic（重构清单）

1. LLM provider 链两份：`api/lib/llm.js`（399 行）与 `api/lib/knowledge/llm.js`
2. Readability 抽取三份：`api/lib/knowledge/extract.js`、`scripts/extract-article.mjs`、`public/clipper-readability.js`
3. 渠道层 URL/STT/NLU 重复（§2.6）
4. Notion schema 校验缓存（15min TTL）各路由独立调用

### 2.10 Risky areas

| # | 风险 | 证据 | 等级 |
|---|---|---|---|
| R1 | 开放注册代码 + RLS 未开 = 新用户可见 owner 数据 | `app/register/page.js` 存在且可达；doc 37 称 Supabase 侧已关注册但**代码层无 guard**| 🔴 |
| R2 | Telegram 双栈同 token webhook 竞争 | `tidecalendar-bot/deploy.sh:22` 与 `apps/web/app/api/webhook/route.js` | 🔴 |
| R3 | bot token / INBOX_TOKEN 明文硬编码在 deploy.sh 与共享使用 | `deploy.sh` 内 token 与 `AUTHORIZED_CHAT_ID` | 🔴（需轮换）|
| R4 | `/api/sync/upsert-from-vault` 未纳入 user scoping | Phase F route（好在 flag OFF）| 🟡 |
| R5 | Asia/Shanghai 日界线逻辑，跨时区用户数据错位 | notion.js:33、canonical-schedule.js、calendar.ics | 🟡（全球化阻塞）|
| R6 | Feishu webhook 依赖 Vercel 10s 超时内异步处理 | feishu/webhook/route.js | 🟡 |
| R7 | summary/page.js 6820 行、knowledge/page.js 1350 行 god file | 实测 LOC | 🟡（可维护性）|
| R8 | Supabase free plan 无自动备份，仅靠 Mac mini launchd | ops/bin/osborn-db-export.sh | 🟡 |

---

## 3. Product Vision

**一句话**：Personal AI operating system for time, goals, attention, and agent coordination.

OSBORN PA 的差异化不是「又一个待办/日历/笔记」，而是三件别人没有的东西的组合：

1. **Canonical memory authority**（PA Cloud）+ **durable local surface**（Obsidian）——用户数据永远可带走、可本地拥有，这天然是全球隐私叙事的卖点。
2. **全入口 capture**（clipper/bot/voice/CLI）汇入单一 ingest 管线，带 canonical ID 与 dedup 语义。
3. **Daily loop 而非 feature list**：Morning ritual → 白天 capture/focus → Evening review → Weekly report 的时间性产品结构（已有 morning/evening 页面雏形，这是现成资产）。

产品北极星体验（对应用户 prompt 的六个体验）：

- 「今天我该做什么」= Today 模块：goals（horizon=today+overdue）× calendar 空档 × 精力预算 × 截止期加权的推荐列表，不是任务清单的平铺。
- 「被打断后恢复」= Resume 卡片：读取最近 outbox 活动、最近编辑的 knowledge、当前时间块，生成「你刚才在做 X，还剩 Y 分钟，建议继续/顺延」。
- 「把想法收进去」= 现有 knowledge-save 管线（已是强项），补语音/文件/CLI 入口。
- 「这周时间花哪了」= Review 模块：calendar_events 分类统计 × goals 推进 × capture 数量 × 情绪记录（voice-diary 已有雏形）。
- 「协调 agents 和人」= Phase 5 agent 协调层（§10）。
- 「任何时区任何设备」= Phase 1 时区参数化 + 现有 PWA/outbox 离线能力。

**反目标**（防走形）：不做泛聊天机器人；不做重型项目管理（ADR-018 已定 Project=优先级矩阵）；不为 Web3 而 Web3。

---

## 4. Global Product Strategy

- **目标用户排序**：① founder/indie hacker（自己就是原型用户）② ADHD/注意力管理人群（daily loop + 打断恢复是刚需）③ consultant/researcher（knowledge 管线强）④ 小型远程团队（Team tier，Phase 7 后）。
- **渠道策略**：全球主打 Web + PWA + Telegram + Chrome/Safari clipper + CLI；中国区保留 Feishu，未来 WeChat/DingTalk 作为 adapter 插件（§8 架构保证渠道即插件）。Slack/Discord/WhatsApp/Email 进 adapter roadmap，Discord 已有雏形。
- **定价锚点**（USD 全球默认，预留区域定价）：Free（capture + 基础 Today/Goals，LLM 用量限额）/ Pro $8–12/mo（全模块 + 无限 capture + digest/TTS/translate + 多渠道 bot）/ Team $15/seat（共享目标与协调，Phase 7 后）/ Agent Power User 附加包（agent 协调配额）。付费墙原则：**capture 永远免费，认知增值（digest、推荐、review、agent）收费**。
- **增长入口**：public landing + pricing + changelog（现在为零，Phase 6 补）；登录后首屏必须是 Today 工作台而非营销页（现有 app 已满足「首屏即工作台」）。
- **叙事**：「你的数据在你的 vault 里」——Obsidian 物化 + 全量导出是隐私差异化卖点，直接对标 Notion/Motion 的云锁定。

---

## 5. Target Architecture

保持**模块化单体 + 契约包**，不拆微服务（单人团队 + Vercel serverless 下微服务是负资产）：

```
osborn-pa/
  apps/
    web/                 # PA Cloud：API + Web UI（保留单体，内部按 §5.1 分层）
    bot-runtime/         # （Phase 3）统一渠道 webhook 接线层，可仍部署在 web 内
    cli/                 # （Phase 4）osborn CLI
  packages/
    domain/              # 【已有】canonical schema + 枚举，扩展 user/agent/billing 实体
    sdk/                 # 【已有】payload 工厂 → 升级为带版本号的 API client（CLI/agent 共用）
    prompt-kit/          # 【已有】NLU prompts
    channel-core/        # 【新】bot adapter 核心：inbound 归一化、STT、URL 检测、
                         #        intent 路由、reply 渲染（i18n aware）
    i18n/                # 【新】locale 资源 + 时区/日界线工具（唯一合法的 date 工具源）
    entitlements/        # 【新】plan/quota/feature-flag 判定，被 API middleware 消费
    agent-protocol/      # 【Phase 5】A2A 协议 schema（版本化）+ registry 类型
```

**分层规则**（延续 AGENTS.md，新增两条）：

1. PA Cloud 是 canonical memory authority（ADR-001，不变）。
2. 所有客户端（clipper/bot/CLI/agent）只做 capture + confirmation + diagnostics + lightweight command；复杂逻辑在 services 层。
3. 【新】所有用户可见文案经 `packages/i18n`；任何硬编码 CJK 字符串在 CI 中报警（governance 测试加一条）。
4. 【新】所有 mutating route 必经 `resolveUserId → buildScope → entitlementCheck → auditLog` 四件套 middleware 链。

**基础设施**：Vercel（web/API）+ Supabase（DB/Auth，评估迁 region 或双 region 读放大到 Phase 7）+ Upstash Redis（会话记忆）+ Mac mini（个人 vault 物化，SaaS 用户不依赖）。SaaS 用户的「vault」= 云端 Markdown 导出 + 未来 per-user materializer（Obsidian 插件形态，Phase 7+）。

---

## 6. Data Model Proposal

**已有且保留**：goals、calendar_events、saved_urls、tasks、goal_event_links、goal_task_links、sync_log、articles_queue、app_state。

**新增（按 Phase 顺序）**：

```sql
-- Phase 1
user_settings (user_id PK, timezone text NOT NULL DEFAULT 'UTC',
               locale text DEFAULT 'en', week_start smallint DEFAULT 1,
               date_format text, energy_config jsonb, created_at, updated_at)
api_tokens    (id, user_id, name, token_hash, scopes text[], channel,
               last_used_at, revoked_at, created_at)          -- 替代共享 INBOX_TOKEN
channel_identities (id, user_id, channel, external_id,        -- telegram chat_id ↔ user
               display_name, verified_at, UNIQUE(channel, external_id))
audit_log     (id bigserial, user_id, actor_type ('user'|'token'|'agent'|'cron'),
               actor_id, action, entity, ref_id, payload_digest jsonb, created_at)

-- Phase 2（Energy/Review 模块）
energy_entries (id, user_id, date, slot, kind ('energy'|'mood'|'focus'), value, note)
reviews        (id, user_id, period ('day'|'week'), period_start, content jsonb,
                generated_summary text, created_at)

-- Phase 5（agent 协调）
agents        (id, user_id, name, kind, capabilities jsonb, input_schema jsonb,
               output_schema jsonb, trust_level smallint, endpoint, status)
agent_tokens  (id, agent_id, token_hash, scopes text[], expires_at, revoked_at)
agent_runs    (id, agent_id, user_id, task text, context jsonb, constraints jsonb,
               deadline timestamptz, priority smallint, status,
               result jsonb, requires_confirmation bool, confirmed_at, created_at)

-- Phase 6（billing）
customers     (user_id PK, stripe_customer_id)
subscriptions (id, user_id, stripe_subscription_id, plan, status,
               current_period_end, cancel_at)
usage_counters(user_id, metric, period, count)   -- LLM 调用、capture 数等配额
```

**时间规范（全库强制）**：timestamptz 一律 UTC；date-only 字段的「哪一天」判定必须经 `packages/i18n` 的 `dayBoundary(user_settings.timezone)`；禁止新增 `toLocaleDateString(... 'Asia/Shanghai')` 调用（现有 ~10 处调用点在 Phase 1 集中清理：notion.js:33、canonical-schedule.js、calendar.ics/route.js、project-priority.js:120、voice-diary、db-export.mjs:71）。

**canonical ID**：维持 UUID + 服务端生成；agent_runs/audit_log 同样遵守。`notion_page_id` 列随 Notion 镜像退役后保留为历史字段不再写入。

---

## 7. UX / UI Redesign Proposal

**信息架构：8 模块**（用户 prompt 指定），映射现有资产：

| 模块 | 现有资产 | 差距 |
|---|---|---|
| Today | morning/evening ritual 页 + summary 页 | 合并为单一 Today 首屏：推荐 3 件事 + 时间线 + 精力预算 + Resume 卡片；summary/page.js（6820 行）拆解重组 |
| Goals | GoalBoard（9 列 horizon）+ 双矩阵 | 保留，矩阵枚举去中文化 |
| Calendar | WeekGridView/DailyScheduleView/GanttView | 保留，时区参数化 |
| Energy | 无（voice-diary 有情绪雏形） | 新建：精力记录 + 专注块建议 + 打断恢复 |
| Inbox | /api/inbox + 各渠道 capture | 新建统一 Inbox UI：待分类项 + 确认/纠错流 |
| Knowledge | knowledge 页（1350 行） | 拆组件，保留 digest/TTS/translate |
| Review | 无（summary 有日报雏形） | 新建：日/周复盘 + 时间花费分析 |
| Agents | portal 页（agent prompt 编辑器雏形） | Phase 5 重做为 registry + runs + audit 视图 |

**设计原则**：保留 JARVIS 深色高级感（现有 CSS token 体系直接继承），但：① 引入 Tailwind 或至少 CSS Modules 替代 inline S 对象（可维护性）；② 用真 media query 替代 JS 量 viewport；③ 移动端以 Today 为默认首屏、底部 tab 导航（现左侧 56px 图标栏在手机上效率低）；④ 首屏永远是工作台，landing 页放独立 `(marketing)` route group。

---

## 8. Bot Strategy

**目标**：渠道即插件。新建 `packages/channel-core`：

```
inbound:  ChannelAdapter.parse(rawEvent) → CanonicalInboundMessage
          { channel, external_user_id, kind: text|voice|image|file|command,
            content, attachments[], reply_to, locale_hint }
core:     resolveUser(channel_identities) → intent 路由（prompt-kit understand）
          → services 调用（goals/schedule/knowledge）→ CanonicalReply
outbound: ChannelAdapter.render(CanonicalReply, user locale) → 平台格式
```

- **Telegram**：收敛到 Vercel webhook 单栈；GCP Python bot 停用并轮换 token（Phase 0）。文档解析补齐（目前 Python 栈没有）。
- **Feishu**：接入 channel-core，中文关键词正则改为 prompt-kit 的 locale-aware intent 词表。
- **Discord/Facebook**：Discord 保留（全球渠道），Facebook 冻结或删除。
- **WeChat/DingTalk**：`packages/domain` 已有 wechat 枚举；作为 Phase 7 中国区 adapter 插件实现，不进核心。
- **Slack/WhatsApp/Email**：Phase 7 评估，架构上只需新增 adapter。
- **身份**：`channel_identities` 表 + 绑定流程（bot 里 /link 命令发一次性码，web 端确认），替代硬编码 `AUTHORIZED_CHAT_ID`；每渠道 per-user `api_tokens`。
- Bot 只做 capture/confirmation/diagnostics/lightweight command（AGENTS.md 原则延续）；富交互（编辑、复盘）引导深链接回 PWA。

---

## 9. CLI Strategy

`apps/cli`，命令名 `osborn`，基于升级后的 `packages/sdk`（同一 API client 供 agent 使用）：

```
osborn today                     # Today 推荐 + 时间线
osborn add goal "..." [--horizon today]
osborn add schedule "..." [--at 15:00]
osborn inbox [--json]
osborn review [--week]
osborn sync                      # 触发 vault 物化 / 拉取
osborn agent list|run <id> --task "..."|connect
osborn auth login                # 设备码流程，签发 api_tokens(scopes)
```

- 默认人类可读，`--json` 输出机器可读（所有命令）；exit code 规范化。
- **API contract 版本化**：`packages/sdk` 输出 `X-OSBORN-API-Version` header；服务器维护兼容窗口。CLI 与外部 agent 走同一 token + scope 体系，CLI 就是第一个「外部 agent」的参考实现。
- 发布：npm `@osborn/cli`（Phase 4 末），先 personal 使用再公开。

---

## 10. Agent Coordination Strategy

**演进而非新建**：portal 页（agent prompt 管理）+ `agent_history` 表 + mac_command_queue 是雏形。Phase 5 落地：

1. **Registry**（`agents` 表 + web UI）：id、capabilities、input/output JSON Schema、permission scope、trust_level（0=只读建议，1=可写需确认，2=可写自动）、endpoint。
2. **A2A 协议**（`packages/agent-protocol`，版本号从 `v1` 起）：

```json
{ "protocol": "osborn-a2a/v1",
  "command": "...", "context": {...}, "constraints": {...},
  "expected_output_schema": {...}, "deadline": "ISO8601", "priority": 1-5 }
```

3. **编排**：PA Cloud 接收任务 → 分解（LLM + goal_task_links）→ 按 capability 匹配 agent → 写 agent_runs → 跟踪状态 → 结果回填 goals/schedule/knowledge（带 canonical id 溯源）。
4. **安全底线**：agent 走 `agent_tokens`（可撤销、带 scope、有 expiry）；所有 agent 写操作入 `audit_log`；trust_level<2 的写操作生成 confirmation 节点（web/bot 里一键确认）；回滚 = audit_log payload_digest + 软删除。
5. **人机协作边界**：多人场景（Team tier）中 agent 权限继承发起人且不越 workspace；这是 Phase 7 之后的事，Phase 5 只做单用户。

首批内部 agent：research agent（现有 knowledge digest 管线包装）、calendar agent（auto-shift/auto-gantt 包装）、coding agent（外接 Claude Code/osstack，走 CLI token）。

---

## 11. Web3 Strategy

**明确回答用户三问**：

- **现在不该做**：DID/wallet login（目标用户是生产力用户不是 crypto 用户，登录摩擦即流失）；token gating（无社区经济体）；链上可验证日志（audit_log 满足 99% 审计需求，公证成本不成比例）；marketplace 代币化。
- **未来扩展点**：① agent capability token 的可验证撤销（现在用 DB token + scope 实现，协议字段预留 `proof` 扩展位）；② audit_log 周期性 Merkle root 锚定（若企业客户提出合规需求）；③ workflow/agent marketplace 的收益分账（Phase 8+，先用 Stripe Connect 而非链）。
- **最可能真正结合的方向**：**Portable personal data vault**。OSBORN PA 的 Obsidian 物化 + 全量 Markdown/JSON 导出已经是「用户拥有数据、PA 只是代理」的实现——把它产品化为「你的数据主权」叙事即可获得 Web3 的核心价值主张，而不需要任何链。结论：Phase 8 为可选项，默认不启动。

---

## 12. Billing / Commercialization Strategy

- **Stripe**（Checkout + Customer Portal + webhooks），USD 定价，Stripe Tax 处理 VAT；区域定价用 Stripe 多币种 price 对象预留。
- **Entitlement 模型**：`packages/entitlements` 提供 `can(userId, feature)` 与 `consume(userId, metric)`；API middleware 在 scoping 之后调用；所有付费能力必须显式声明 feature key（用户 prompt 要求 13）。
- **Tier 划分**（初版）：
  - Free：capture 全入口、Today/Goals/Calendar 基础、100 knowledge digest/月、1 bot 渠道
  - Pro：无限 digest/TTS/translate、全渠道 bot、Review 报告、Energy、CLI、优先 LLM
  - Team（Phase 7 后）：共享 workspace、agent 协调多人确认
  - Agent Power User 附加包：agent_runs 配额、外部 agent 注册数
- **计量**：usage_counters 按 period 累计，LLM 调用统一经 `api/lib/llm.js` 单点计量（先合并两份 LLM 实现，见 §2.9-1）。
- **退款/发票/订阅管理**：全部委托 Stripe Portal，不自建。

---

## 13. Internationalization / Localization Strategy

- **库**：`next-intl`（App Router 原生支持），`packages/i18n` 收资源文件；默认 en，首发 en+zh-CN。
- **三类中文解耦**（按难度排序）：
  1. UI 文案（117 文件）→ 机械抽取到 locale 资源，分模块推进（auth/settings 先行，Today/Goals 随 Phase 2 重构顺带完成，避免二次返工）。
  2. **中文作为逻辑 key**：`project-priority.js:6-26` 四象限枚举、`goal-priority.js` 同构、feishu 动作关键词正则 `route.js:158` → 改为稳定英文 enum + locale 显示层 + prompt-kit locale 词表。
  3. **中文作为数据**：`data/projects.json`（整包示例项目）→ 移出代码库变成 seed 数据；`html lang="zh-CN"`（layout.js:29）→ 动态。
- **排序/日期**：`localeCompare(..., 'zh-Hans-CN')`（project-priority.js:114、goal-priority.js:78）→ 用 user locale；week_start 从 user_settings 读。
- **bot 回复 i18n**：channel-core 的 reply 渲染层按 user locale 出文案；LLM digest 的「双语摘要为中文读者」逻辑改为 target-locale 参数。
- **CI guard**：governance 测试新增「非 locale 文件出现 CJK 即失败」（白名单 seed/测试数据）。

---

## 14. Privacy / Compliance Strategy

现状：无隐私政策、无导出、无删号、无审计日志（§2 审计确认）。按全球 SaaS 底线补齐：

1. **数据导出**（GDPR Art.20）：`/api/account/export` 打包 goals/calendar/knowledge/reviews/agent_runs 为 JSON + Markdown zip——db-export.mjs 已有全表导出逻辑，改造为 per-user 即可，成本低。
2. **账号删除**（Art.17）：`/api/account/delete` 软删 30 天 + 级联硬删 + Stripe 客户注销 + Obsidian 物化文件不动（本地属用户）。
3. **audit_log**：Phase 1 建表，所有 mutating route 写入；agent 操作强制记录（§10）。
4. **政策页面**：privacy/terms 静态页随 Phase 6 landing 一起上线；cookie 层面目前仅 session cookie，可用轻量 banner。
5. **高敏数据界定**：calendar、agent action、bot 消息原文——不进第三方分析工具；LLM 调用默认脱敏选项进 roadmap。
6. **注册开关治理**：在代码层加 `SIGNUPS_ENABLED` flag（而非仅依赖 Supabase 控制台设置），Phase 0 落地。

---

## 15. Migration Plan

**必须谨慎的 migration**（用户 prompt §风险清单对应）：

| 迁移 | 风险 | 策略 |
|---|---|---|
| RLS + MULTI_TENANT_READS 联合翻转 | 37 条路由若有漏网 = 全站空数据 | 先补全 34 条未 scope 路由 + 集成测试模拟 flag ON；翻转前 db-export 快照；预演 rollback（flag OFF + RLS disable 脚本备好） |
| 共享 INBOX_TOKEN → per-user api_tokens | clipper/bot/cron 全部断连风险 | 双 token 并行期（旧 token 映射 owner 不下线）→ 客户端逐个迁移 → 旧 token 设 90 天日落 |
| 时区参数化 | 日界线变化导致既有 goals「今天」判定漂移 | owner user_settings.timezone='Asia/Shanghai' 固化后行为不变；仅新用户走新逻辑 |
| Notion 镜像退役 | 误把 stale Notion 数据反灌 Supabase | 先停双写（保留只读镜像 90 天）→ 确认无读依赖 → 归档 notion_page_id |
| Telegram 双栈收敛 | webhook 切换瞬间丢消息 | 低流量时段切换 + GCP bot 先停 scheduler 再撤 webhook + 新栈观察 48h 后删除；**token 轮换必做**（已泄漏在 deploy.sh） |
| projects.json → seed 数据 | 现有矩阵 UI 依赖 | 迁 app_state/Supabase 后删文件 |

**逐步下线**：tidecalendar-bot（GCP）、facebook webhook、legacy 共享密码 auth（/api/auth SITE_PASSWORD）、localStorage 三轨状态中的 legacy 轨。

---

## 16. Phase-by-Phase Implementation Plan

内部既有 Phase A–G（local-first）与 multi-tenant Phase 1–4 映射入下列产品 Phase，避免两套编号混乱——以下为唯一执行序：

- **Phase 0 止血（~1 周）**：Telegram 单栈化 + token 轮换；`SIGNUPS_ENABLED` 代码级 guard；确认 Supabase 注册开关实态；Notion 双写停写决议。验收：单 webhook、泄漏 token 失效、注册路径三重关闭。
- **Phase 1 canonical 数据模型收尾（2–3 周）**：34 条路由 scoping → RLS+READS 联合翻转；api_tokens/channel_identities/audit_log/user_settings 建表；时区参数化清理 ~10 个 Asia/Shanghai 调用点；LLM 双实现合并。验收：owner 全功能回归 + 新测试账号数据完全隔离。
- **Phase 2 Website UX 重构（3–4 周）**：8 模块 IA；Today 合并 morning/evening/summary；god file 拆解；Energy/Review 新模块（含 energy_entries/reviews 表）；移动端底部导航。i18n 抽取随重构页面同步做。
- **Phase 3 bot adapter 统一（2 周）**：packages/channel-core；Telegram/Feishu/Discord 迁移；/link 绑定流程；bot 回复 i18n。
- **Phase 4 CLI（1–2 周）**：apps/cli + sdk 升级为版本化 API client + 设备码 auth。
- **Phase 5 agent 协调层（3–4 周）**：agents/agent_tokens/agent_runs；A2A v1；Agents 页重做；3 个内部 agent 落地；确认节点 + 审计。
- **Phase 6 billing + 公开个人版（3 周）**：Stripe + entitlements；landing/pricing/privacy/terms；数据导出/删号；开放注册（此时 RLS 已稳）。
- **Phase 7 全球发布 readiness（持续）**：en 文案打磨、Supabase region 评估、WeChat/DingTalk/Slack adapter、Team tier、per-user vault materializer。
- **Phase 8 可选 Web3**：默认不启动（§11）。

每个 Phase 遵守用户 prompt 执行要求：可运行/可部署/可回滚、改前说明目标与验收、改后跑 `npm run ci:all`、不破坏 osbornpa.com 生产。

---

## 17. Risks and Mitigations

（汇总自 §2.10 与 §15，按优先级）

1. 🔴 **注册×RLS 数据泄露窗口** → Phase 0 三重关闭 + Phase 1 完成前绝不开注册。
2. 🔴 **Telegram token 泄漏 + 双栈竞争** → Phase 0 轮换 + 单栈。
3. 🔴 **RLS 翻转锁死全站** → 预演 + 快照 + 回滚脚本。
4. 🟡 **i18n 半途状态**（中英混杂）→ 按模块整体迁移，CI CJK guard 防回流。
5. 🟡 **时区改造破坏 owner 既有日界线** → owner 设置固化 Asia/Shanghai。
6. 🟡 **单点 Mac mini**（vault 物化 + 备份）→ SaaS 路径不依赖 Mac mini；备份补 Supabase PITR（升级 plan 时）。
7. 🟡 **Vercel serverless 限制**（feishu 10s、长任务）→ 长任务走 QStash/cron 队列化，已有 articles_queue 模式可复用。
8. 🟡 **范围蔓延**：8 个 Phase 全做完 ≈ 4–5 个月。纪律：每 Phase 独立可交付，Phase 2 结束即恢复「自己每天真用」的 dogfood 闭环再前进。

**必须保留兼容**：`saved/queued/duplicate` 语义（ADR-002）、clipper 生成产物流程（ADR-004）、Skill 独立性（ADR-010）、additive frontmatter（ADR-003）。

---

## 18. First 10 Pull Requests

1. **PR1 `ops(security)`**：停用 GCP Python bot（撤 scheduler + webhook）、轮换 Telegram bot token、deploy.sh 移除明文 secrets、收敛到 `/api/webhook` 单栈。
2. **PR2 `feat(auth)`**：`SIGNUPS_ENABLED` 代码级 flag（register 页 + Supabase signUp 调用双拦截）+ 注册状态集成测试。
3. **PR3 `feat(multi-tenant)`**：剩余 ~34 条路由接 `resolveUserId/buildScope`，补 scope 集成测试（flag 仍 OFF，纯扩面）。
4. **PR4 `feat(multi-tenant)`**：RLS policies migration + 联合翻转 runbook + 回滚脚本 + flag ON 的 e2e 测试（合并后择时执行翻转）。
5. **PR5 `feat(data)`**：`user_settings/api_tokens/channel_identities/audit_log` 四表 migration + `packages/domain` 契约扩展 + audit middleware 接入 mutating routes。
6. **PR6 `refactor(time)`**：`packages/i18n` 时区工具 + 清理全部硬编码 Asia/Shanghai 调用点（notion.js、canonical-schedule.js、calendar.ics、project-priority.js、voice-diary、db-export）+ owner 设置固化。
7. **PR7 `refactor(llm)`**：合并 `api/lib/llm.js` 与 `api/lib/knowledge/llm.js` 为单一 provider 链 + 调用计量埋点（为 entitlements 预热）。
8. **PR8 `feat(i18n)`**：next-intl 接入 + auth/settings/导航先行抽取 + en locale + CI「CJK in non-locale files」guard。
9. **PR9 `refactor(web)`**：拆 `summary/page.js`（6820 行）与 `knowledge/page.js`（1350 行）为组件，无行为变化（快照测试护航），为 Phase 2 Today 重组铺路。
10. **PR10 `feat(channel-core)`**：`packages/channel-core` 骨架（inbound 归一化 + STT 单实现 + URL 检测单实现）+ Feishu webhook 首个迁移（Telegram 随后）。

---

*本蓝图基于 2026-07-03 对 main@0c02319 的六维并行代码审计（web 单体 / 数据层 / bot 渠道 / clipper 与包 / 文档对照 / 全球化商业化），所有结论均有 file:line 依据，审计原始报告见会话记录。*
