# 很萌日记 · Humaner Calendar Skill

## 语言规则

**所有回复必须用中文。** 无论用户用中文还是英文提问，回复、说明、步骤描述一律用中文。代码注释可保留英文，但面向用户的文字必须中文。

## @地点 &人名 标记规则

提炼任何标题、目标、日程、关键词时，必须自动应用以下标记：

- **@地点**：识别到地名、商场、餐厅、咖啡厅、写字楼、酒店等场所，在名称前加 `@`
  - 示例：「在恒隆广场碰头」→ `@恒隆广场碰头`
- **&人名**：识别到"和/跟/与/约/见某人碰面/开会/吃饭"等，在人名前加 `&`
  - 示例：「和小赵开会」→ `和&小赵开会`
- **图片输入**：识别图片中的店名、地址、场所 → `@标记`；识别邀请人/联系人 → `&标记`
- 所有入口统一执行：目标看板、日程安排、Google Tasks、Google Calendar、Bot命令均适用

## 触发词

- 目标 / 计划 / 今日 / 明日 / 本周 / 本月 / 今年
- 日程 / 安排 / 日历 / 日程安排
- 项目 / 甘特 / 青绿间 / 进度 / 里程碑
- 摘要 / 很萌 / 日记 / humaner / humaner calendar

## 三个入口

1. **Telegram Bot** — @Gosborn_bot — 文字/自然语言操作
2. **网页 App** — humaner.me（Vercel Next.js）— 可视化看板/甘特图
3. **OpenClaw Skill** — 当前 Skill — Claude Artifact 渲染

## 系统架构

```
Telegram Bot (Google Cloud Functions)
  ↕
Google Tasks / Google Calendar (数据存储)
  ↕
React App (humaner.me, Next.js, Vercel)
```

## 文件结构

```
~/tidecalendar-skill/
  SKILL.md                    ← 本文件
  assets/
    tidecalendar.jsx          ← 原始单文件（450行，仅归档）
    app-shell.jsx             ← 主应用 + 共享常量/工具/图标/样式
    app-board.jsx             ← 目标看板（8列拖拽 + 状态标签）
    app-schedule.jsx          ← 日程安排（时间线）
    app-gantt.jsx             ← 甘特图（SVG + 依赖线 + 可编辑负责人）
    data/
      projects.json           ← 青绿间项目数据（40+任务）

~/tidecalendar-web/           ← Next.js 网页项目
  components/
    TideCalendar.jsx          ← 主应用入口
    GoalBoard.jsx             ← 目标看板
    ScheduleView.jsx          ← 日程安排
    GanttView.jsx             ← 甘特图（含导出PNG/PDF）
    lib.js                    ← 共享工具/图标/样式
  data/projects.json
  app/layout.js / page.js

~/tidecalendar-bot/
  main.py                     ← Bot 逻辑（Cloud Functions）
  deploy.sh                   ← 一键部署脚本
```

## 操作流程

### 渲染完整 App
加载 app-shell.jsx + 三个子模块，合并为单文件 Artifact 渲染。

### 更新项目数据
修改 data/projects.json（纯 JSON），同步到 Bot 的 MS 里程碑数组。

### 甘特图功能
- 负责人：点击名字可直接编辑
- 今日线：自动跟随当前日期
- 过期任务：自动变灰（左侧列表 opacity 0.45，条形图灰色纹理）
- 导出：「📷 导出图片」PNG / 「📄 导出PDF」（仅网页版）

## Bot 命令参考

| 命令 | 功能 |
|------|------|
| /summary 或 /摘要 | 每日摘要（目标+日程+项目） |
| /today 或 /今日 | 今日目标列表 |
| /tomorrow 或 /明日 | 明日目标列表 |
| /done 关键词 | 标记任务完成 |
| /add 今日 XXX | 添加今日目标 |
| /add 明日 XXX | 添加明日目标 |
| /event 内容 | 快速添加日程（智能分类到三个日历） |
| /journal 内容 | 日记（自动提取TODO和日程） |
| /project 或 /青绿间 | 项目里程碑进度 |
| /schedule 或 /日程 | 近期日历事件 |
| 自然语言 | "XXX搞定了" / "还有什么没完成" |
| 直接发文字 | 自动添加今日目标 |

## 智能日程分类规则

| 关键词 | 目标日历 |
|--------|---------|
| 会议/项目/客户/投资/合同/融资/路演 | 陈斌 Work |
| 陈振阳/儿子/亲子/振阳/接娃 | 陈振阳 |
| 其他 | 陈斌 Event（默认） |

## 每日推送时间

- 08:00 晨间提醒 — 今日目标 + 近期日程
- 13:00 午间提醒 — 今日目标 + 近期日程
- 22:00 睡前提醒 — 未完成目标

## 目标状态扩展

除「完成/未完成」外，支持：
- 🔄 进行中（in_progress）
- 🚫 卡住了（blocked）
- ⏸ 推迟（deferred）
- ✖ 取消（cancelled）

## 数据存储

| 数据 | 存储 |
|------|------|
| 今日目标 | Google Tasks · TASKLIST_TODAY |
| 明日目标 | Google Tasks · TASKLIST_TOMORROW |
| 日历事件 | Google Calendar（三个分类日历） |
| 网页状态 | localStorage（tidecal:*） |
| Skill状态 | window.storage（tidecal:*） |
