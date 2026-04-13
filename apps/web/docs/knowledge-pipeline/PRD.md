# PRD: OSBORN Knowledge Pipeline

**Version:** 2.1
**Date:** 2026-04-12
**Author:** OSBORN + Claude Code
**Status:** IMPLEMENTED (Steps 1-10 complete, all 100 tests passing)

## 1. Problem Statement

OSBORN 日常通过微信和 Telegram 看到值得保存的文章链接或文字片段，但没有自动化的方式将它们归档到本地 Obsidian vault。目前只能手动复制粘贴，导致大量知识流失。

## 2. User Stories

| ID | As a... | I want to... | So that... | Status |
|----|---------|-------------|-----------|--------|
| US1 | 用户 | 在 Telegram 发一个 URL | AI 自动阅读、摘要、分类并存入 Obsidian | DONE |
| US2 | 用户 | 在微信发一个 URL | 同 US1（通过 OpenClaw WeChat agent） | DONE |
| US3 | 用户 | 复制粘贴一段文字给 Bot | AI 自动生成标题、打标签、存入 Obsidian | DONE |
| US4 | 用户 | 发一个 YouTube 链接 | AI 提取字幕、生成摘要、存入 Obsidian | DONE |
| US5 | 用户 | 发一个微信公众号链接 | AI 能突破反爬虫提取内容 | DONE |
| US6 | 用户 | 重复发同一个链接 | 提示「已保存」而不是重复存储 | DONE |
| US7 | 用户 | 输入 /unread | 看到未读文章数量和最近 5 篇标题 | DONE |
| US8 | 用户 | 每周日晚上 | 收到本周知识摘要推送 | DONE |
| US9 | 用户 | Mac mini 关机时发链接 | 链接不会丢失，暂存云端，上线后自动同步 | DONE |
| US10 | 用户 | 在阅读器中点击朗读 | 用高质量 AI 语音朗读文章，支持音色切换和倍速 | DONE |

## 3. Functional Requirements

### 3.1 核心管道 — `/api/knowledge-save`

**输入：**
```json
{
  "type": "url" | "text",
  "content": "https://... 或一段文字",
  "channel": "telegram" | "wechat"
}
```

**处理流程：**
1. Auth 验证 (Bearer INBOX_TOKEN)
2. `type=url` 时：
   a. SSRF 检查（拒绝内网 IP）
   b. URL 去重（Supabase SELECT 查重）
   c. YouTube 检测 → youtube-captions-scraper 字幕提取（优先 zh-Hans → zh → en → auto）
   d. 微信公众号检测 → Readability → JINA Reader fallback
   e. 普通网页 → Readability → JINA Reader fallback → bookmark 降级
3. `type=text` 时：
   a. LLM 生成标题（10 字以内）
4. LLM 分类（folder + tags + one_line_summary）
5. 生成 markdown + frontmatter
6. 写入 Obsidian（sync-first）或 Supabase 队列（Mac mini 离线时）
7. 记录到 saved_urls

**输出：**
```json
{
  "ok": true,
  "title": "文章标题",
  "folder": "05-knowledge",
  "tags": ["AI", "投资"],
  "status": "saved" | "queued" | "duplicate",
  "obsidian_path": "05-knowledge/AI投资策略-20260329.md"
}
```

### 3.2 Obsidian 文件格式

```markdown
---
source: https://原文链接
saved: 2026-03-28
tags: [AI, 投资]
status: unread
category: knowledge
channel: telegram
---
# 文章标题

## AI 摘要
一句话摘要...

## 原文内容
完整提取的文章内容（markdown 格式，截断到 50KB）...
```

### 3.3 Bot 端输入识别

**Telegram Bot** (`tidecalendar-bot/main.py`):

| 输入信号 | 识别为 | 处理 |
|---------|--------|------|
| 语音消息 | 目标/日程 | 现有 NLU（不变） |
| 包含 URL | 文章保存 | → /api/knowledge-save type=url |
| 纯文字 >100 字符 + 无动作关键词 | 笔记剪藏 | → /api/knowledge-save type=text |
| 纯文字（其他） | 目标/日程 | 现有 NLU（不变） |
| /unread 或 /未读 | 未读查询 | → /api/knowledge-stats |

**WeChat Bot** (OpenClaw agent, AGENTS.md Section 7/8/9):

| 输入信号 | 识别为 | 处理 |
|---------|--------|------|
| 包含 http:// 或 https:// | 文章保存 | → /api/knowledge-save type=url, channel=wechat |
| 纯文字 >100 字符 + 无动作关键词 | 笔记剪藏 | → /api/knowledge-save type=text, channel=wechat |
| /unread 或 未读 或 有多少文章 | 未读查询 | → /api/knowledge-stats |

**Source Mapping:**

| Channel | source value | knowledge-save channel |
|---------|-------------|----------------------|
| WeChat | `weixin` | `wechat` |
| Telegram | `telegram` | `telegram` |
| Voice/语音 | `openclaw-voice` | `telegram` |
| Manual | `openclaw` | `telegram` |

### 3.4 离线 Fallback (Step 8 — IMPLEMENTED)

- **Sync-first:** 先检查 Mac mini `/api/obsidian-write/health`（3s 超时）
- 在线 → 直接通过 `/api/obsidian-write` 写入 Obsidian vault
- 离线 → Supabase `articles_queue` 暂存
- **队列消化方式 1:** Standalone 脚本 `scripts/sync-queue.mjs`（Mac mini cron, 无需 dev server）
- **队列消化方式 2:** API endpoint `/api/knowledge-sync`（POST, 需 INBOX_TOKEN）
- 脚本自动加载 `.env.local`，每次拉取 20 条 pending → 写入 vault → 标记 synced

### 3.5 每周知识摘要 (Step 9 — IMPLEMENTED)

- **触发：** Vercel cron, 每周日 12:00 UTC (20:00 CST)
- **Endpoint:** `GET /api/knowledge-digest`
- **Auth:** `?secret=CRON_SECRET` 或 `Bearer INBOX_TOKEN`
- **内容：** 本周新增文章数 + tags 分布 (top 5) + 最近 5 篇标题
- **推送：** Telegram Bot (via `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`)

### 3.6 文章朗读 TTS (Step 10 — IMPLEMENTED)

- **Endpoint:** `POST /api/knowledge-tts`
- **Auth:** `Bearer INBOX_TOKEN`
- **TTS 引擎:** MiniMax T2A v2 (`speech-02-turbo` 标准版)
- **输入:** `{ text, lang?, voice?, speed? }`
  - `text`: 朗读文本（最大 3000 字符）
  - `lang`: 可选，`"zh"` 强制中文，否则自动检测（CJK >15%）
  - `voice`: 音色 ID（9 种可选，见下方列表）
  - `speed`: 朗读速度 0.5-2.0（默认 1.0）
- **输出:** `audio/mpeg` 二进制 MP3（32kHz, 128kbps）
- **音色列表:**

| voice ID | 名称 | 类型 |
|----------|------|------|
| `female-tianmei` | 温柔女声 | 默认 |
| `female-shaonv` | 少女音 | 女声 |
| `female-yujie` | 御姐音 | 女声 |
| `female-chengshu` | 成熟女声 | 女声 |
| `male-qn-jingying` | 精英男声 | 男声 |
| `male-qn-qingse` | 清澈男声 | 男声 |
| `male-qn-daxuesheng` | 青年男声 | 男声 |
| `presenter_male` | 播音男声 | 男声 |
| `presenter_female` | 播音女声 | 女声 |

- **前端播放器功能:**
  - 播放/暂停/停止
  - 进度条拖动
  - 快进（跳到下一段）
  - 倍速切换（1x / 1.5x / 2x）
  - 音色切换（下拉选择器）
  - 音色记忆（`localStorage` 持久化，下次自动使用上次选择）
  - 长文自动分段（~2500 字/段），无缝衔接播放

- **费用:** MiniMax speech-02-turbo 约 0.01 元/千字

### 3.7 未读统计 — `/api/knowledge-stats`

- **Endpoint:** `GET /api/knowledge-stats`（Bearer INBOX_TOKEN）
- **返回：** `{ count, recent: [{ title, url, created_at }, ...] }`
- count = saved_urls 总数, recent = 最近 5 篇

## 4. Non-Functional Requirements

- **延迟：** 普通网页 <8s，YouTube <10s，微信公众号 <10s（Vercel 10s 超时）
- **数据安全：** 永远不丢数据。最差降级为书签存入 00-inbox/
- **认证：** Bearer INBOX_TOKEN（复用现有机制）
- **SSRF 防护：** 拒绝 localhost、127.x、10.x、172.16-31.x、192.168.x、169.254.x、0.x
- **存储：** Supabase (PostgreSQL) — 项目 ID: `pmdexudremfmsanuvnze`
- **Vercel 兼容性：** jsdom/readability/youtube-captions-scraper 使用 dynamic import 避免 edge runtime 模块加载失败

## 5. Out of Scope

- WhatsApp Bot（Phase 5）
- 知识图谱/语义搜索
- NotebookLM 集成
- 播客/音频提取
- 产品重命名

## 6. Success Metrics

- [x] 发一个 URL → 10s 内收到确认回复
- [x] 文章准确分类到正确目录（>80%）
- [x] Mac mini 离线时不丢数据
- [x] 每周摘要按时推送
- [x] 所有 100 个单元测试通过（92 web + 8 bot）
- [x] 文章朗读 TTS 正常工作，支持 9 种音色和 3 档倍速

## 7. Reference

- **GitHub repos:** `gilosbornhello/tidecalendar-web`, `gilosbornhello/tidecalendar-bot`
- **Supabase project:** `pmdexudremfmsanuvnze`
- CEO Plan: `~/.gstack/projects/osborn-pa/ceo-plans/2026-03-29-knowledge-pipeline.md`
- Obsidian vault: `~/obsidian-vault/`
- Telegram Bot: `tidecalendar-bot/main.py`
- WeChat Bot: `~/.openclaw/agents/personal/workspace/AGENTS.md` (Section 7/8/9)
- Web API: `tidecalendar-web/app/api/`
- Vercel crons: `tidecalendar-web/vercel.json`
