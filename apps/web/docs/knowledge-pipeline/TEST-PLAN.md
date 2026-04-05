# Test Plan: OSBORN Knowledge Pipeline

**Date:** 2026-03-29
**Framework:** vitest (web), pytest (bot)
**Status:** ALL 100 TESTS PASSING (93 web + 8 bot = 101 total)

## Test Files

```
tidecalendar-web/__tests__/
├── knowledge-save.test.js      — 主端点 (16 cases)
├── knowledge-extract.test.js   — 提取模块 (10 cases)
├── knowledge-classify.test.js  — 分类模块 (7 cases)
└── knowledge-ssrf.test.js      — SSRF 防护 (4 cases)
                                  ── subtotal: 37 knowledge tests
                                  ── other tests: 56 (auto-shift, calendar-ics, llm, webhook, understand)
                                  ── web total: 93

tidecalendar-bot/
└── test_knowledge.py           — Bot 端检测 (8 cases, pytest)
```

## 1. knowledge-save.test.js (16 cases)

### Auth
- [x] `KS-01` 无 token → 401
- [x] `KS-02` 错误 token → 401

### Input Validation
- [x] `KS-03` type=url, content 为空 → 400
- [x] `KS-04` type=text, content 为空 → 400
- [x] `KS-05` type 无效值 → 400 (error contains "type")

### URL 去重
- [x] `KS-06` 新 URL → 正常处理 → 200 (status=saved)
- [x] `KS-07` 已存在 URL → 返回 duplicate → 200

### URL 处理流程
- [x] `KS-08` 普通网页 URL → Readability 提取 → LLM 分类 → 写入 Obsidian → 200
- [x] `KS-09` YouTube URL → 字幕提取 → LLM 分类 → 200
- [x] `KS-10` 微信公众号 URL → fallback extraction → 200
- [x] `KS-11` 所有提取都失败 → 降级为书签 → 200 (folder=00-inbox)
- [x] SSRF: 内网 URL → 400 (error contains "internal")

### Text 处理流程
- [x] `KS-12` 纯文字 → LLM 标题+分类 → 写入 Obsidian → 200

### 离线 Fallback
- [x] `KS-13` Mac mini 在线 → 直接写入 → status=saved, enqueue 未调用
- [x] `KS-14` Mac mini 离线 → Supabase 队列 → status=queued, enqueue 调用 1 次

### LLM 失败
- [x] `KS-15` LLM 返回非 JSON → fallback 00-inbox → 200

**Mock 策略：**
- LLM: mock `classifyContent()` / `generateTitle()` 返回固定值
- Supabase: mock `checkDuplicate()` / `recordSavedUrl()` / `enqueue()`
- Extract: mock `extractContent()` 返回固定结果
- Obsidian health/write: mock global `fetch()` 返回 { ok: true } 或 reject

## 2. knowledge-extract.test.js (10 cases)

### URL 类型检测
- [x] `isYouTubeUrl` — youtube.com, youtu.be, m.youtube.com → true; example.com → false
- [x] `isWeChatArticle` — mp.weixin.qq.com → true; example.com → false

### Readability
- [x] `EX-01` 正常 HTML → 提取标题+正文 (source_type=webpage)
- [x] `EX-02` fetch 超时 → 返回 bookmark (source_type=bookmark, content="")
- [x] `EX-03` 空内容 → JINA fallback 也失败 → 返回 bookmark

### JINA Reader
- [x] `EX-04` Readability 失败 → JINA 成功 → 正常提取 (source_type=webpage)
- [x] `EX-05` Readability + JINA 都失败 → 返回 bookmark

### YouTube
- [x] `EX-06` 有字幕的视频 → 提取成功 (source_type=youtube, content 含字幕)
- [x] `EX-07` 无字幕 → 返回 bookmark

### 内容处理
- [x] `EX-08` 超长内容 (>50KB) → 截断到 ~50KB (byte-aware)

## 3. knowledge-classify.test.js (7 cases)

### classifyContent
- [x] `CL-01` 投资类文章 → folder=05-knowledge, tags 含「投资」
- [x] `CL-02` 青绿简相关 → folder=03-projects/qinglvjian
- [x] `CL-03` 技术文章 → folder=05-knowledge, tags 含「技术」
- [x] `CL-04` 无法分类 → folder=00-inbox
- [x] `CL-05` LLM 全部失败 → 默认值 { folder: "00-inbox", tags: [], one_line_summary: title }

### generateTitle
- [x] LLM 正常 → 返回生成的标题 (去除引号)
- [x] LLM 失败 → fallback text.slice(0, 20) + "..."

## 4. knowledge-ssrf.test.js (4 cases)

- [x] `SS-01` localhost → 拒绝 (含端口号测试)
- [x] `SS-02` 127.0.0.1 → 拒绝 (含端口号测试)
- [x] `SS-03` 私有 IP → 拒绝: 192.168.x, 10.x, 172.16.x, 169.254.x
- [x] `SS-04` 公网 URL → 允许: example.com, google.com, mp.weixin.qq.com

## 5. test_knowledge.py (8 cases, pytest)

### parse() 集成
- [x] `BT-01` 纯 URL 消息 → ("knowledge_url", {"url": url})
- [x] `BT-02` URL 混合文字 → ("knowledge_url", {"url": extracted_url})
- [x] `BT-03` 非 URL 短文字 → 不识别为 knowledge_url 或 knowledge_text
- [x] `BT-04` >100 字符 + 无动作词 → ("knowledge_text", {"text": full_text})
- [x] `BT-05` >100 字符 + 有动作词 → 不识别为 knowledge_text (走原有 NLU)
- [x] `BT-06` /unread 或 /未读 → ("unread", ...)

### Helper 函数
- [x] `detect_url` — 正常 URL、混合文字中的 URL、无链接返回 None
- [x] `is_note_clip` — 短文 False, 长文无动作词 True, 长文有动作词 False

## 6. Fixtures

```
tidecalendar-web/__tests__/fixtures/
├── sample-article.html         — 普通网页 HTML (Readability 提取测试)
├── wechat-article.html         — 微信公众号 HTML
├── youtube-captions.json       — YouTube 字幕数据
├── classify-response.json      — LLM 分类返回示例
└── jina-response.md            — JINA Reader 返回示例
```

## 7. Integration Test Scenarios

### Happy Path E2E (手动验证)
1. Telegram 发一个普通网页 URL → 收到分类确认 (folder + title + tags)
2. Telegram 发一段 >100 字文字 → 收到笔记保存确认
3. Telegram 发同一 URL 第二次 → 收到「已保存」提示
4. 关闭 Mac mini → 发 URL → 收到「已暂存」→ 运行 sync-queue.mjs 后同步
5. WeChat (OpenClaw) 发 URL → 收到保存确认 (channel=wechat)
6. WeChat 发 /unread → 收到未读数量 + 最近 5 篇

### Edge Cases (手动验证)
7. 发一个 404 的 URL → 收到降级书签提示 (folder=00-inbox)
8. 发一个内网 URL (http://192.168.1.1) → 收到拒绝
9. /unread → 收到未读数量
10. 周日 20:00 CST → Telegram 收到每周知识摘要

## 8. Run Commands

```bash
# Web tests (vitest)
cd tidecalendar-web && npx vitest run

# Bot tests (pytest)
cd tidecalendar-bot && python -m pytest test_knowledge.py -v

# Knowledge tests only
cd tidecalendar-web && npx vitest run knowledge
```
