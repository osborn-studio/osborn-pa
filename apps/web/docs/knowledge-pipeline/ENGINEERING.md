# Engineering Design: OSBORN Knowledge Pipeline

**Version:** 2.1
**Date:** 2026-04-12
**Status:** FULLY IMPLEMENTED (Steps 1-10 complete)
**Approved by:** CEO Review (8/10) + Eng Review (CLEARED)

## 1. Architecture

```
WeChat (OpenClaw) ──┐
                    ├──▶ osbornpa.com/api/knowledge-save (Vercel, Next.js)
Telegram Bot ───────┘     │
                          ├─ Auth (Bearer INBOX_TOKEN)
                          ├─ Input: { type: "url"|"text", content, channel }
                          │
                          ├─ [type=url] URL 去重 (Supabase SELECT .eq("url"))
                          │   ├─ 已存在 → 返回「已保存」
                          │   └─ 新 URL:
                          │       ├─ SSRF 检查 (isInternalUrl)
                          │       ├─ YouTube? → youtube-captions-scraper (dynamic import)
                          │       │   → 字幕语言优先: zh-Hans → zh → en → auto
                          │       ├─ 微信公众号? → Readability → JINA Reader fallback
                          │       └─ 其他 → Readability → JINA fallback → bookmark 降级
                          │
                          ├─ [type=text] LLM 生成标题 (10字以内)
                          │
                          ├─ LLM 分类 (callLLM + extractJSON from lib/llm.js)
                          │   → { folder, tags, one_line_summary }
                          │   → 失败 fallback → { folder: "00-inbox", tags: [], summary: title }
                          │
                          ├─ 生成 markdown + frontmatter (buildMarkdown)
                          │
                          ├─ Sync-first 写入：
                          │   ├─ checkObsidianHealth (3s timeout)
                          │   │   ├─ Mac mini online → writeToObsidian POST → ✅ status=saved
                          │   │   │   └─ 写入失败 → enqueue → ⚠️ status=queued
                          │   │   └─ Mac mini offline → enqueue → ⚠️ status=queued
                          │   └─ 提取失败 + classify=非00-inbox → 强制 folder=00-inbox
                          │
                          └─ recordSavedUrl (去重记录)

Queue Consumer — 两种方式:
  ① scripts/sync-queue.mjs (Mac mini cron, 无需 dev server)
     → 自动加载 .env.local
     → SELECT pending LIMIT 20 → 写入 vault → UPDATE synced
  ② POST /api/knowledge-sync (API endpoint, Bearer INBOX_TOKEN)
     → dequeue(10) → fs.writeFile → markSynced

Stats & Digest:
  GET /api/knowledge-stats → { count, recent: [...] }
  GET /api/knowledge-digest → weekly summary → Telegram push

TTS (Article Reader):
  POST /api/knowledge-tts → { text, voice?, speed? } → audio/mpeg
    → MiniMax T2A v2 (speech-02-turbo)
    → 9 voices (female-tianmei, male-qn-jingying, presenter_male, etc.)
    → Frontend: Audio element + chunk playback + voice localStorage memory
```

## 2. File Structure

```
tidecalendar-web/                          (gilosbornhello/tidecalendar-web)
├── app/api/
│   ├── knowledge-save/route.js            ← 主端点 POST
│   ├── knowledge-sync/route.js            ← 队列消化 POST
│   ├── knowledge-stats/route.js           ← 未读统计 GET
│   ├── knowledge-digest/route.js          ← 每周摘要 GET (Vercel cron)
│   ├── knowledge-tts/route.js             ← 文章朗读 POST (MiniMax TTS)
│   ├── obsidian-write/
│   │   ├── route.js                       ← 写入 Obsidian POST
│   │   └── health/route.js                ← 健康检查 GET (独立子路由)
│   └── lib/
│       ├── llm.js                         ← 复用 callLLM() + extractJSON()
│       └── knowledge/
│           ├── extract.js                 ← URL 提取 (dynamic imports for Vercel)
│           ├── classify.js                ← LLM 分类 + 标题生成
│           └── supabase.js                ← Supabase 客户端 (单例)
├── scripts/
│   └── sync-queue.mjs                     ← 独立队列消化脚本 (Mac mini cron)
├── __tests__/
│   ├── knowledge-save.test.js             ← 16 tests (KS-01~KS-15 + SSRF)
│   ├── knowledge-extract.test.js          ← 10 tests (EX-01~EX-08 + helpers)
│   ├── knowledge-classify.test.js         ← 7 tests (CL-01~CL-05 + generateTitle)
│   ├── knowledge-ssrf.test.js             ← 4 tests (SS-01~SS-04)
│   └── fixtures/
│       ├── sample-article.html
│       ├── wechat-article.html
│       ├── youtube-captions.json
│       ├── classify-response.json
│       └── jina-response.md
├── vercel.json                            ← cron: knowledge-digest Sunday 12:00 UTC
└── package.json

tidecalendar-bot/                          (gilosbornhello/tidecalendar-bot)
├── main.py                                ← parse() + handle() + detect_url/is_note_clip
└── test_knowledge.py                      ← 8 tests (BT-01~BT-06 + helpers)

~/.openclaw/agents/personal/workspace/
└── AGENTS.md                              ← WeChat agent 指令 (Section 7/8/9)
```

## 3. Dependencies

```json
{
  "@supabase/supabase-js": "^2.x",
  "@mozilla/readability": "^0.5.x",
  "jsdom": "^25.x",
  "youtube-captions-scraper": "^2.x"
}
```

**Note:** `jsdom`, `@mozilla/readability`, and `youtube-captions-scraper` use dynamic `import()` in `extract.js` to avoid module load failures on Vercel edge runtime.

## 4. Environment Variables

```
# Existing
INBOX_TOKEN=...                    # Bearer auth for all knowledge endpoints

# Supabase (project: pmdexudremfmsanuvnze)
SUPABASE_URL=https://pmdexudremfmsanuvnze.supabase.co
SUPABASE_ANON_KEY=eyJ...

# Optional
JINA_API_KEY=jina_...              # Improves JINA rate limit
OBSIDIAN_WRITE_URL=http://...      # Mac mini base URL (default: http://localhost:3000)
OBSIDIAN_VAULT_PATH=~/obsidian-vault  # For sync script (default: ~/obsidian-vault)

# MiniMax TTS
MINIMAX_API_KEY=sk-api-...         # MiniMax T2A v2 API key
MINIMAX_GROUP_ID=...               # MiniMax group ID

# Weekly digest
CRON_SECRET=...                    # Vercel cron auth
TELEGRAM_BOT_TOKEN=...             # For digest push
TELEGRAM_CHAT_ID=...               # For digest push
```

## 5. Supabase Schema

```sql
-- 文章队列（离线缓冲）
CREATE TABLE articles_queue (
  id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  created_at  TIMESTAMPTZ DEFAULT now(),
  status      TEXT DEFAULT 'pending'
                CHECK (status IN ('pending','processing','synced','failed')),
  synced_at   TIMESTAMPTZ,
  source_url  TEXT,
  title       TEXT NOT NULL,
  summary     TEXT,
  content     TEXT NOT NULL,
  folder      TEXT NOT NULL,
  filename    TEXT NOT NULL,
  tags        TEXT[],
  input_type  TEXT CHECK (input_type IN ('article','note_clip')),
  channel     TEXT CHECK (channel IN ('telegram','wechat')),
  retry_count INT DEFAULT 0
);

CREATE INDEX idx_queue_status ON articles_queue(status);

-- 已保存 URL（去重）
CREATE TABLE saved_urls (
  id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  url         TEXT UNIQUE NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT now(),
  obsidian_path TEXT,
  title       TEXT,
  tags        TEXT[]
);

CREATE INDEX idx_saved_urls_created ON saved_urls(created_at);
```

## 6. API Specification

### POST /api/knowledge-save

```
Headers:
  Authorization: Bearer <INBOX_TOKEN>
  Content-Type: application/json

Body:
  {
    "type": "url" | "text",          // required
    "content": "string",             // required: URL or text
    "channel": "telegram" | "wechat" // optional, defaults to "telegram"
  }

Response 200:
  {
    "ok": true,
    "title": "文章标题",
    "folder": "05-knowledge",
    "tags": ["AI", "投资"],
    "status": "saved" | "queued" | "duplicate",
    "obsidian_path": "05-knowledge/AI投资策略-20260329.md"
  }

Response 401: { "error": "Unauthorized" }
Response 400: { "error": "type and content are required" }
Response 400: { "error": "type must be 'url' or 'text'" }
Response 400: { "error": "Invalid URL (internal address)" }
Response 400: { "error": "Invalid JSON" }
Response 500: { "error": "<message>" }
```

### POST /api/knowledge-sync

```
Headers:
  Authorization: Bearer <INBOX_TOKEN>

Response 200:
  {
    "ok": true,
    "synced": 3,
    "total": 5,
    "errors": [{ "id": "...", "error": "..." }]  // optional
  }
  // or: { "ok": true, "synced": 0, "message": "No pending articles" }

Response 401: { "error": "Unauthorized" }
```

Writes directly to Obsidian vault filesystem via `node:fs`. Includes path traversal protection (`filePath.startsWith(VAULT_ROOT)`). Uses `OBSIDIAN_VAULT_PATH` env var (default `~/obsidian-vault`).

### GET /api/knowledge-stats

```
Headers:
  Authorization: Bearer <INBOX_TOKEN>

Response 200:
  {
    "count": 42,
    "recent": [
      { "title": "文章标题", "url": "https://...", "created_at": "..." },
      ...  // up to 5
    ]
  }
```

### GET /api/knowledge-digest

```
Auth: ?secret=CRON_SECRET or Authorization: Bearer INBOX_TOKEN
Trigger: Vercel cron "0 12 * * 0" (Sunday 12:00 UTC = 20:00 CST)

Response 200:
  {
    "ok": true,
    "articles": 7,
    "message": "📚 本周知识摘要 — 7 篇\n🏷️ 热门标签：AI(3), 投资(2)...\n📌 最近文章：..."
  }

Side effect: sends Telegram message via TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID
```

### POST /api/knowledge-tts

```
Headers:
  Authorization: Bearer <INBOX_TOKEN>
  Content-Type: application/json

Body:
  {
    "text": "string",              // required: text to synthesize (max 3000 chars)
    "lang": "zh",                  // optional: force language (auto-detect if omitted)
    "voice": "female-tianmei",     // optional: voice ID (default: female-tianmei for zh)
    "speed": 1.0                   // optional: 0.5-2.0 (default: 1.0)
  }

Response 200:
  Content-Type: audio/mpeg
  (binary MP3 audio, 32kHz, 128kbps)

Response 401: "Unauthorized"
Response 400: { "error": "text required" }
Response 502: { "error": "TTS generation failed" }
```

**Backend:** MiniMax T2A v2 API (`speech-02-turbo` model), no additional npm dependencies (uses native `fetch`).

**Frontend (knowledge/page.js):**
- `useTts()` hook manages playback lifecycle: idle → loading → playing → paused
- Long text split into ~2500 char chunks at sentence boundaries
- Each chunk fetched from `/api/knowledge-tts` and played via `Audio` element
- Voice selection persisted to `localStorage('tts-voice')`
- Progress bar tracks chunk index + audio currentTime within chunk

### GET /api/obsidian-write/health

```
Response 200: { "ok": true }
```

**Note:** This is a separate sub-route at `app/api/obsidian-write/health/route.js`, not a GET handler on the parent `obsidian-write/route.js`.

## 7. Module Design

### 7.1 extract.js

```javascript
// Public exports
export function isYouTubeUrl(url)
  // Detects: youtube.com, www.youtube.com, m.youtube.com, youtu.be

export function isWeChatArticle(url)
  // Detects: mp.weixin.qq.com

export function isInternalUrl(url)
  // SSRF: localhost, [::1], 127.x, 10.x, 172.16-31.x, 192.168.x, 169.254.x, 0.x
  // Invalid URL → treated as internal (safe default)

export async function extractContent(url)
  // Returns: { title, content, source_type }
  // source_type: "webpage" | "wechat" | "youtube" | "bookmark"
  // Fallback chain: Readability → JINA → bookmark

// Internal functions (dynamic imports for Vercel compatibility)
async function extractWithReadability(url)
  // const { JSDOM } = await import("jsdom");
  // const { Readability } = await import("@mozilla/readability");
  // Timeout 7s, User-Agent: "Mozilla/5.0 (compatible; OSBORN-Bot/1.0)"

async function extractWithJina(url)
  // GET https://r.jina.ai/{url}, Accept: text/markdown
  // Optional: Bearer JINA_API_KEY
  // Timeout 7s

async function extractYouTubeCaptions(url)
  // const { getSubtitles } = await import("youtube-captions-scraper");
  // Language priority: zh-Hans → zh → en → auto

function truncate(text)
  // Byte-aware truncation to 50KB, appends "[内容已截断]"
```

### 7.2 classify.js

```javascript
export async function classifyContent({ title, content })
  // Truncates content to 3000 chars for LLM context
  // callLLM() with classification system prompt
  // Returns: { folder, tags (max 5), one_line_summary }
  // Failure: { folder: "00-inbox", tags: [], one_line_summary: title }

export async function generateTitle(text)
  // LLM: 简短中文标题 (10字以内)
  // Failure fallback: text.slice(0, 20) + "..."

// Folder options:
// "03-projects/qinglvjian" — 青绿简度假村
// "03-projects/humaner" — 个人助手产品
// "03-projects/idiving" — iDiving 潜水
// "05-knowledge" — 通用知识（默认）
// "00-inbox" — 完全无法判断
```

### 7.3 supabase.js

```javascript
export function getSupabase()         // Singleton client
export function _resetClient()        // For testing

export async function checkDuplicate(url)
  // SELECT from saved_urls WHERE url = url
  // Returns: { isDuplicate: boolean, existingRecord?: object }

export async function recordSavedUrl({ url, title, tags, obsidianPath })
  // INSERT into saved_urls (ignores duplicate key errors)

export async function enqueue(article)
  // INSERT into articles_queue
  // article: { sourceUrl, title, summary, content, folder, filename, tags, inputType, channel }

export async function dequeue(limit = 10)
  // SELECT pending → UPDATE processing → return items

export async function markSynced(id)
  // UPDATE status='synced', synced_at=now()

export async function getUnreadStats()
  // Returns: { count, recent: [{ title, url, created_at }] (latest 5) }

export async function getWeeklyStats()
  // SELECT from saved_urls WHERE created_at > 7 days ago
```

## 8. Bot Integration

### 8.1 Telegram Bot (main.py)

```python
# Functions added:
def hm_knowledge_save(content, type="url", channel="telegram")
def detect_url(text)          # regex: https?://\S+
def is_note_clip(text)        # >100 chars + no action keywords

# parse() additions (priority order):
#   1. URL detected → ("knowledge_url", {"url": url})
#   2. /unread or /未读 → ("unread", {...})
#   3. is_note_clip(text) → ("knowledge_text", {"text": text})
#   4. ... existing NLU logic ...

# handle() response formatting:
#   saved    → "✅ 已保存到 {folder}\n📌 {title}\n🏷️ {tags}"
#   queued   → "⚠️ 已暂存云端...\n📌 {title}\n🏷️ {tags}"
#   duplicate→ "📎 这篇文章你之前已经保存过了\n{title}"
#   error    → "❌ 文章保存失败，请稍后重试"
```

### 8.2 WeChat Bot (OpenClaw AGENTS.md Section 7/8/9)

WeChat integration is configured via `~/.openclaw/agents/personal/workspace/AGENTS.md`:
- **Section 7:** URL 文章保存 — any message containing `http://` or `https://` triggers `POST /api/knowledge-save` with `channel: "wechat"`
- **Section 8:** 笔记剪藏 — text >100 chars without action keywords triggers `POST /api/knowledge-save` with `type: "text"`
- **Section 9:** 未读查询 — `/unread` or `未读` or `有多少文章` triggers `GET /api/knowledge-stats`

## 9. Error Handling Chain

```
提取失败 → JINA fallback → 仍失败 → 降级为书签（URL as title, empty content）→ 存入 00-inbox/
LLM 分类失败 → 默认 { folder: "00-inbox", tags: [], one_line_summary: title }
LLM 标题生成失败 → text.slice(0, 20) + "..."
Mac mini 离线 → Supabase 队列 → sync-queue.mjs 或 /api/knowledge-sync 消化
Supabase 失败 → 500 error → Bot 显示失败提示
SSRF 检测 → 400 拒绝
重复 URL → 返回 duplicate + 已保存信息
路径遍历 → knowledge-sync 拒绝写入
```

## 10. Implementation Status

```
Step 1: Supabase 建表                    ✅ DONE
  → articles_queue + saved_urls

Step 2: lib/knowledge/ 三个模块          ✅ DONE
  → extract.js (dynamic imports for Vercel)
  → classify.js (callLLM + extractJSON)
  → supabase.js (singleton client)

Step 3: /api/knowledge-save              ✅ DONE
  → URL flow + text flow + sync-first + queue fallback

Step 4: /api/obsidian-write/health       ✅ DONE
  → Separate sub-route: health/route.js (NOT GET on parent)

Step 5: Dependencies + env vars          ✅ DONE
  → @supabase/supabase-js, @mozilla/readability, jsdom, youtube-captions-scraper

Step 6: tidecalendar-bot/main.py         ✅ DONE
  → URL detection, note-clip detection, /unread command

Step 7: 部署验证                          ✅ DONE
  → Vercel: auto-deploy on push
  → Bot: Google Cloud Functions

Step 8: 离线 Fallback                     ✅ DONE
  → /api/knowledge-sync (API endpoint for queue consumer)
  → scripts/sync-queue.mjs (standalone, Mac mini cron, no dev server)
  → Reads .env.local, pulls 20 pending, writes to vault

Step 9: 每周知识摘要                      ✅ DONE
  → /api/knowledge-digest (Vercel cron: Sunday 12:00 UTC / 20:00 CST)
  → Auth: CRON_SECRET or INBOX_TOKEN
  → Telegram push with tag distribution + recent titles

Step 10: 文章朗读 TTS                     ✅ DONE (2026-04-12)
  → /api/knowledge-tts (MiniMax T2A v2, speech-02-turbo)
  → 9 种音色 (4 女声 + 3 男声 + 2 播音)
  → 3 档倍速 (1x / 1.5x / 2x)
  → 音色记忆 (localStorage 持久化)
  → 长文分段播放 (~2500 字/段)
  → 从 Edge TTS (免费) 升级为 MiniMax (0.01 元/千字)
```

## 11. Vercel Cron Configuration

From `vercel.json`:
```json
{ "path": "/api/knowledge-digest", "schedule": "0 12 * * 0" }
```
Runs every Sunday at 12:00 UTC (20:00 CST).
