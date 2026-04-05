# 🌸 很萌日记 (Humaner Calendar) — Claude Code 任务书
# 更新时间：2026-03-20

## 项目概述

很萌日记（英文：Humaner Calendar）——个人目标管理 + 日程安排 + 项目跟踪 + 日记系统。
用户是陈斌（Osborn），三个入口：Telegram Bot、网页App（humaner.me）、OpenClaw Skill。
数据存储在 Google Tasks/Calendar 上。

## 当前项目状态（Phase 1-4 已完成）

### ✅ 已完成
- **Phase 1.1** Telegram Bot 已部署修复（Cloud Functions）
  - 08:00/13:00/22:00 三段推送（晨间/午间/睡前）
  - 移除未使用的 python-telegram-bot 依赖
- **Phase 1.2** 代码模块化拆分（450行→4文件各<200行）
  - app-shell.jsx / app-board.jsx / app-schedule.jsx / app-gantt.jsx / data/projects.json
- **Phase 1.3** SKILL.md 精简（96行，无代码片段）
- **Phase 2.1** /journal 日记命令（自动提取TODO和日程）
- **Phase 2.2** 智能日程分类（Work/陈振阳/Event 三个日历）
- **Phase 2.3** 目标状态扩展（进行中/卡住了/推迟/取消）
- **Phase 3.1** Vercel 部署成功（humaner.me / human-calendar.vercel.app）
  - Next.js 14，localStorage 替换 window.storage
  - 项目名：human-calendar，Vercel 账号：gilosbornhellos-projects
- **甘特图改进**（原 Phase 2.4/2.5，提前完成）
  - 负责人姓名可点击编辑
  - 今日线随日期自动移动，过期任务自动变灰
  - 导出为 PNG 图片 / PDF（html2canvas + jsPDF）

## 产品信息

- **中文名**：很萌日记（很多的很，卖萌的萌）
- **英文名**：Humaner Calendar
- **域名**：humaner.me（阿里云，DNS A记录已配置→Vercel）
- **Vercel URL**：https://human-calendar.vercel.app

## 项目文件位置

```
~/tidecalendar-bot/        — Telegram Bot（Cloud Functions）
~/tidecalendar-skill/      — OpenClaw Skill 资产
~/tidecalendar-web/        — Next.js 网页项目（Vercel）
```

## 所有凭据

```
# Telegram
TELEGRAM_TOKEN=8769383280:AAFjrEsGWzj2WHEoVuFFlcbYMw9GSwIPY0E
AUTHORIZED_CHAT_ID=6400646873

# Google OAuth
GOOGLE_CLIENT_ID=1006600293717-m2h2odghdph2keo10tthb7s8fhlpkb0m.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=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
GOOGLE_REFRESH_TOKEN=1//048lHi54aMCVpCgYIARAAGAQSNwF-L9Ir_wx75O2JRNTZReTZiQB-UbQDRyU7l3D3H_f9sgw2kRwwDY9tSMe8_M-1ny5SwgSxVkg

# Google Calendar IDs
CAL_EVENT_ID=f549048177ebb5a7a76107e4a34aaedce262839fb28c2c8b41ed0475758cfc18@group.calendar.google.com  ← 陈斌 Event（默认）
CAL_WORK_ID=218f2b52936b46394fa037f2a25b7a81bca0f9b9716024016e05003d1ba46cd1@group.calendar.google.com   ← 陈斌 Work
CAL_ZY_ID=429e3a48831c08ec0784c12d9a991cc9e4df702a032fcc00e91ff9a3d9f708d1@group.calendar.google.com    ← 陈振阳

# Google Tasks List IDs
TASKLIST_TODAY=LVg2U3U4OUQ4VWtYbnJvMg
TASKLIST_TOMORROW=MW5iUWwzVnhQb055OFdVdg

# GCP Project
GCP_PROJECT=osbornhello-calendar-api
GCP_REGION=us-central1
```

## 部署命令

```bash
# 部署 Bot
cd ~/tidecalendar-bot && ./deploy.sh

# 部署网页
cd ~/tidecalendar-web && vercel --prod
```

---

## Phase 4：体验优化（待执行）

### 任务 4.1：通知整合 ✅（已完成）
- 08:00 / 13:00 / 22:00 三段推送已上线

### 任务 4.2：周报自动生成 ✅（已完成）
- 每周日 21:00 自动推送本周回顾（Cloud Scheduler: `0 21 * * 0`）
- 新增 Cloud Function: `tidecalendar-weekly`（entry_point: weekly_reminder）
- 内容：已完成/未完成目标、本周日历事件、青绿间里程碑、完成率
- Bot 命令：/weekly 或 /周报（手动触发）

### 任务 4.3：日记回顾与搜索 ✅（已完成）
- Bot 命令：/diary YYYY-MM-DD（按日期查看当天事件）
- Bot 命令：/search 关键词（Google Calendar q参数全文搜索，过去90天）
- 数据源：三个 Google Calendar 合并搜索（Event/Work/ZY）

## Phase 5：未来功能（待执行）

### 任务 5.1：习惯追踪模块（独立）
### 任务 5.2：多用户注册（如果开放）
### 任务 5.3：语音识别（Whisper API）
  - Telegram 语音消息 → Whisper → 文字 → journal_entry 处理
### 任务 5.4：PWA 移动端
  - 在 Next.js 项目添加 manifest.json + Service Worker
  - iOS/Android 可添加到主屏幕
### 任务 5.5：开源框架版本

## 设计原则

1. 速度优先：任何操作 3 秒内完成
2. 输入极简：一句话添加目标或日程
3. Google 为主：所有数据存 Google Tasks/Calendar
4. AI 原生：AI 优先 + UI 辅助
5. 很萌日记为唯一通知出口

## 代码规范

- React 代码使用内联样式（无 Tailwind，兼容 Artifact）
- Python 代码使用 type hints
- 每个文件不超过 200 行
- 代码不压缩，保持可读性

## 执行顺序

Phase 4 全部完成。继续 Phase 5 按需执行。
每个 Phase 完成后，通过 Telegram 汇报：
```bash
curl -s -X POST "https://api.telegram.org/bot8769383280:AAFjrEsGWzj2WHEoVuFFlcbYMw9GSwIPY0E/sendMessage" \
  -d "chat_id=6400646873" \
  --data-urlencode "text=Phase X 已完成：..."
```
