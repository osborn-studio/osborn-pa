# 16 Local-First Architecture

**Version:** 0.2.0
**Date:** 2026-05-10
**Status:** Approved — 五项关键决议已拍板（见 §10），Phase A 准备启动
**作者:** OSBORN PA 架构组
**关联文档:** 01_VISION.md, 04_SYSTEM_ARCHITECTURE.md, 05_DATA_MODEL_AND_KNOWLEDGE_SCHEMA.md, 07_STORAGE_AND_FILE_STRUCTURE.md

---

## 0. TL;DR

humaner.me 当前的 Knowledge / 工作台（Goal Board）/ 日程（Schedule）三大板块**全部依赖云端在线请求**：Knowledge 走 Supabase Postgres，Goal/Schedule 走 Notion。一旦离线、信号差、或 Notion API 抖动，整个"表盘"就停摆，与"活在当下"的产品哲学相悖。

本提案把架构由"**Cloud as truth, Local as projection**"演进为"**Local as operational truth, Cloud as canonical authority, Obsidian as durable surface**"——三层数据所有权、一份数据三处可读、离线优先、后台异步同步。

核心动作：

1. 浏览器引入 **IndexedDB 缓存层 + Service Worker 离线壳 + 离线写队列**，所有读写"先本地，后远端"。
2. Goal / Schedule 从 Notion 迁移到 **Supabase canonical 表**（Notion 降级为可选输出适配器）。
3. **扩展 `scripts/sync-queue.mjs`**，把 Goals 与 Schedule 也物化为 `~/obsidian-vault/` 下的 Markdown，让 Obsidian 多端（Mac Pro / iPhone / iPad）成为持久 PKM 表面。
4. 长期引入 **PowerSync** 作为 Postgres ↔ SQLite 的同步引擎（先以 IndexedDB MVP 验证，再决定是否升级）。

---

## 1. 现状审计（Where We Are Today）

### 1.1 板块依赖矩阵

| 板块 | UI 文件 | API 路由 | 真实存储 | 离线表现 | Markdown 镜像 |
|---|---|---|---|---|---|
| Knowledge | `apps/web/app/knowledge/page.js` | `/api/knowledge-list`, `/api/knowledge-content`, `/api/knowledge-read`, `/api/knowledge-translate` | Supabase Postgres `saved_urls` + Storage `article-images` | ❌ 完全不可读 | ✅ 单向 cloud→local（`scripts/sync-queue.mjs`） |
| 工作台 / Goal Board | `components/GoalBoard.jsx`, `components/TideCalendar.jsx` | `/api/notion-goals`, `/api/life/links` | **Notion**（NOTION_GOALS_DATABASE_ID） | ❌ 完全不可读 | ❌ 无 |
| 日程 / Schedule | `components/DailyScheduleView.jsx`, `WeekGridView.jsx`, `WeekScheduleView.jsx` | `/api/notion-schedule`, `/api/reschedule` | **Notion**（NOTION_SCHEDULE_DATABASE_ID） | ❌ 完全不可读 | ❌ 无 |
| Morning Focus | `components/MorningView.jsx` | 同上聚合 | Notion 投影 | ❌ | ❌ |

### 1.2 已具备的"半截 local-first"资产

- `scripts/sync-queue.mjs` —— Mac mini 上每 5 分钟从 Supabase `articles_queue` 拉取，写入 `OBSIDIAN_VAULT_PATH`（默认 `~/obsidian-vault`），且已支持图片下载到 `_attachments/`。
- `apps/web/app/api/obsidian-write/route.js` —— 已存在的本地写入 HTTP 接口，clipper 等可调用。
- `KNOWLEDGE_ITEM_SCHEMA`（`packages/domain`）—— 已有的标准化 schema。
- `osborn-brain`（Tauri 桌面壳）—— 已经有把本地 PA HTTP 服务（127.0.0.1:7888）和 LLM-Wiki 串起来的能力。
- 既有 frontmatter 规范（`tdd.md` §"Standardized Note Metadata"）。

### 1.3 现状架构图（精简）

```text
              ┌────────── humaner.me Web (Vercel) ───────────┐
              │  Knowledge UI   GoalBoard   ScheduleView      │
              │       │             │             │           │
              │  fetch /api/*  fetch /api/*  fetch /api/*     │
              └───────┼─────────────┼─────────────┼───────────┘
                      ▼             ▼             ▼
              Next.js API Routes (Vercel)
                      │             │             │
                      ▼             ▼             ▼
              ┌──────────────┐  ┌──────────┐  ┌──────────┐
              │ Supabase PG  │  │  Notion  │  │  Notion  │
              │ saved_urls   │  │  Goals   │  │ Schedule │
              └──────┬───────┘  └──────────┘  └──────────┘
                     │ (cron 5min)
                     ▼
              Mac mini sync-queue.mjs
                     │
                     ▼
              ~/obsidian-vault/05-knowledge/*.md     ← 仅 Knowledge
```

### 1.4 现状的根本问题

| # | 问题 | 影响 |
|---|---|---|
| P1 | 三大板块**任何读取**都走网络 | 信号差/离线 = 表盘黑屏，违背"看一眼就知道"的体验 |
| P2 | **写入也走网络**（Goal 拖拽、Schedule 拖拽、已读切换） | 高延迟时 UI 卡顿；网络中断丢操作或回滚 |
| P3 | Notion 是 Goal/Schedule 的事实真相 | 受 Notion API 限速/抖动/海外延迟影响；schema 演进受 Notion 字段限制 |
| P4 | Knowledge 物化到 Obsidian 是单向 | 在 Obsidian 里改了笔记不会回流云端 |
| P5 | Goal/Schedule **没有任何 Markdown 镜像** | Mac Pro / iPad 上的 Obsidian 看不到目标和日程 |
| P6 | 没有 Service Worker | 整个 PWA 离线壳为 0；首屏完全依赖网络 |

---

## 2. 设计原则

承接 `CLAUDE.md` 与 `01_VISION.md` 的产品哲学：

> **PA Cloud is the canonical memory authority. Obsidian is the durable local knowledge surface.**

新增加四条原则：

1. **Local as Operational Truth** —— 浏览器、桌面端、移动端都先读写本地副本，UI 永远瞬时响应。
2. **Cloud as Canonical Authority** —— 跨端、合并、去重、权威 ID 仍由 PA Cloud（Supabase）裁决。
3. **Markdown as Durable Surface** —— 任何有人类语义的实体（笔记、目标、事件）都要有等价的 Markdown 镜像，落进 `~/obsidian-vault/`，让 Obsidian 在 Mac Pro / iPhone / iPad 上成为离线持久层。
4. **Sync is a Background Concern** —— 同步不是用户能感知的"动作"，是后台保证。失败要可观察，重试要幂等，永不阻塞 UI。

呼应"活在当下"哲学：**离线即默认**——表盘不该因为没网就停摆。

---

## 3. 目标架构（Target Architecture）

### 3.1 三层数据所有权

```text
┌──────────────────────────────────────────────────────────────┐
│  L3  Obsidian Vault Markdown (Mac Pro / iCloud / Git)         │
│      durable PKM surface, human + AI readable, multi-device   │
│      via iCloud / Obsidian Sync / Git                         │
└────────────────────────▲─────────────────────────────────────┘
                         │ scripts/sync-queue.mjs (extended)
                         │ Markdown materializer + frontmatter
┌────────────────────────┴─────────────────────────────────────┐
│  L2  PA Cloud (Supabase Postgres + Storage)                   │
│      canonical authority: stable IDs, dedupe, schema, history │
│      tables: saved_urls, articles_queue, goals,               │
│              calendar_events, tasks, links, sync_log          │
└────────────▲──────────────────────────────▲──────────────────┘
             │ PowerSync / Replication       │ REST/SSE upload
             │ (Phase C+)                    │ (Phase A/B MVP)
┌────────────┴──────────────────────────────┴──────────────────┐
│  L1  Local Operational Store                                  │
│      Web : IndexedDB (Dexie) + Service Worker cache           │
│      Desktop : SQLite (Tauri / osborn-brain)                  │
│      Mobile : SQLite (Capacitor) — 远期                       │
│      ── all reads/writes hit here first ──                    │
└───────────────────────────────────────────────────────────────┘
```

### 3.2 端到端数据流（典型场景）

#### 场景 A：用户打开日程页（离线）

```text
DailyScheduleView
   │
   ▼
1. 立即从 IndexedDB 读 events where date = today  ← 0ms 渲染
2. 同时 SW 后台 fetch /api/notion-schedule        ← 有网时刷新
3. 远端返回后 diff & merge 写回 IndexedDB
4. UI 通过订阅触发增量重渲染
```

#### 场景 B：拖拽日程卡片（离线写）

```text
拖拽完成
   │
   ▼
1. 乐观更新 IndexedDB events 表  ← UI 立即生效
2. 写入 outbox 表（pending mutation）
3. Service Worker registerSync('schedule-sync')
4. 网络恢复 → SW 触发 sync → 重放 outbox → /api/notion-schedule PATCH
5. 服务端确认 → 标记 outbox 已同步
6. 失败：retry with exponential backoff，超阈值进入 dead-letter
```

#### 场景 C：Knowledge 文章在 Obsidian 多端阅读

```text
Mac Pro Obsidian → 直接读 ~/obsidian-vault/05-knowledge/*.md
iPad / iPhone Obsidian → 通过 iCloud / Obsidian Sync / Git 同步同一 vault
内容来源：Mac mini sync-queue.mjs 持续从 Supabase canonical 物化
回写（远期）：在 Obsidian 改 frontmatter status → osborn-brain 监听 → POST 到 PA Cloud
```

### 3.3 模块拆分（Web 端）

| 层 | 包/目录 | 职责 |
|---|---|---|
| `lib/local/db.ts` | IndexedDB schema + Dexie 客户端 | 表定义、版本迁移 |
| `lib/local/repos/*.ts` | KnowledgeRepo / GoalRepo / ScheduleRepo | 本地查询、订阅、乐观写 |
| `lib/local/outbox.ts` | 离线写队列 | 入队、重放、去重、退避重试 |
| `lib/local/sync/*.ts` | 各模块同步器 | 拉远端→merge→写本地；监听 outbox 上推 |
| `public/sw.js` | Service Worker | App Shell 缓存、Background Sync 触发 |
| `app/api/sync/*` | 增量同步 API | `since=cursor` 拉变更、批量上推 |

### 3.4 IndexedDB Schema（V1 草案）

```ts
// lib/local/db.ts
db.version(1).stores({
  knowledge:     'id, status, folder, created_at, updated_at, _dirty',
  goals:         'id, column, done, archived, updated_at, _dirty',
  schedule:      'id, date, start_at, status, updated_at, _dirty',
  links:         'id, goal_id, event_id, link_type',
  outbox:        '++seq, entity, op, ref_id, payload_hash, attempts, last_error',
  sync_state:    'entity', // last_pulled_at, cursor
  attachments:   'path, blob_hash, blob' // optional, 大图惰性下载
});
```

`_dirty` 字段用于标记本地已变更但尚未上推，便于 UI 显示同步指示与冲突诊断。

### 3.5 Service Worker 策略

| 资源 | 策略 |
|---|---|
| HTML / JS / CSS / fonts | Cache-first（含版本化 stale-while-revalidate） |
| `/api/knowledge-content?id=*` | Cache-first，TTL 24h |
| `/api/knowledge-list` / `/api/notion-schedule` / `/api/notion-goals` | Network-first，离线 fallback IndexedDB |
| 写请求 | Always network；失败入 outbox + Background Sync |
| `/api/vault-image?path=*` | Cache-first，无限期（内容寻址） |

---

## 4. 数据模型变更（与 05_DATA_MODEL 对齐）

### 4.1 把 Goal/Schedule 从 Notion 迁到 Supabase

`05_DATA_MODEL_AND_KNOWLEDGE_SCHEMA.md` 已经预留了 `goals / calendar_events / tasks / agendas / time_blocks / goal_event_links / goal_task_links` 的 schema。本提案的关键是**把 schema 落库**：

```sql
-- Supabase migration 0xxx_local_first_canonical.sql
create table if not exists goals (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  column text,                -- 看板列：todo/in_progress/done/...
  horizon text,
  status text default 'todo',
  done boolean default false,
  done_at timestamptz,
  archived boolean default false,
  archived_at timestamptz,
  source_channel text,
  notion_page_id text,        -- 迁移期保留 Notion 反链
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists calendar_events (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  date date,
  start_at timestamptz,
  end_at timestamptz,
  timezone text default 'Asia/Shanghai',
  category text,              -- Work/Event/Family
  done boolean default false,
  notes text,
  notion_page_id text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- 同步日志：用于增量拉取
create table if not exists sync_log (
  id bigserial primary key,
  entity text not null,       -- 'knowledge' | 'goal' | 'schedule'
  ref_id uuid not null,
  op text not null,           -- 'upsert' | 'delete'
  changed_at timestamptz default now()
);
create index sync_log_entity_changed_at on sync_log(entity, changed_at);
```

### 4.2 Notion 的新角色：长期保留的只读镜像

**决议（2026-05-10）**：Notion 作为永久输出镜像保留，不退役。

- 真相源迁到 Supabase 后，Notion 由"读写双向"降为"**单向只读镜像**"
- 用途：在不方便打开 humaner.me 的场景下临时查阅（手机 Notion App、桌面 Notion 客户端、分享链接给他人）
- 实现：`scripts/sync-queue.mjs` 扩展 Notion 推送 worker，从 Supabase canonical 单向 upsert 到 Notion DB
- 保留 `notion_page_id` 反链字段长期存在，便于跳转和审计
- **写入禁用**：humaner.me 前端不再向 Notion 发起写请求，只读跳转链接

理由：完全退役会丢掉"路上手机临时查"的体验；保留只读镜像零额外维护成本（已有 worker），且彻底切断"Notion 卡 = 全站卡"的故障面。

### 4.3 Markdown 镜像 Frontmatter

延续 `tdd.md` 的 frontmatter 设计，新增 goal/schedule 类型：

```yaml
# ~/obsidian-vault/02-goals/2026/Q2/<slug>-<id>.md
---
id: <uuid>
type: goal
title: 完成大道基金 P0 三件套
column: in_progress
horizon: this_week
status: todo
done: false
source: humaner.me
canonical_path: 02-goals/2026/Q2/<slug>-<id>.md
created: 2026-05-09
updated: 2026-05-10
---

## Notes
（自由文本/Obsidian 链接，本地编辑后由 osborn-brain 监听回写）
```

```yaml
# ~/obsidian-vault/03-schedule/2026-05-10/<slug>-<id>.md
---
id: <uuid>
type: schedule_event
title: 与投资人晨会
date: 2026-05-10
start_at: 2026-05-10T09:00:00+08:00
end_at: 2026-05-10T10:00:00+08:00
category: Work
done: false
source: humaner.me
---
```

---

## 5. 同步引擎选型（Build vs Buy）

### 5.1 候选方案对比

| 方案 | 复杂度 | 适用阶段 | 备注 |
|---|---|---|---|
| **A. 自建轻量队列**（IndexedDB + SW + Background Sync） | 低 | Phase A/B | 零依赖；仅 1 个用户、增量小，足够；缺点是冲突需手写 |
| **B. PowerSync** | 中 | Phase C+ | Postgres ↔ 客户端 SQLite，Supabase 官方集成，生产级；额外引入 PowerSync Service |
| **C. ElectricSQL** | 中高 | 远期评估 | 双向同步更激进，2026 年仍在演进；reconnect 行为评估期 |
| **D. Replicache** | 中 | 不推荐 | 商业 license，不适合个人项目长期 |
| **E. CRDT（Yjs / Automerge）** | 高 | 不引入 | 仅在多端**实时协作编辑**才需要；单用户多端不必要，体积/复杂度不划算 |

### 5.2 我们的选择：A → C 渐进式（决议）

**决议（2026-05-10）**：A→C 渐进，不直接上 PowerSync。

- **Phase A/B**：自建轻量队列（IndexedDB + Service Worker + outbox + Background Sync），打磨 local-first 用户体验。
- **Phase C**：Goal/Schedule 迁出 Notion 后，**既定**升级为 PowerSync（不再是"评估后再决定"，而是路线既定的下一步）。Phase A/B 的 outbox 保留作为故障兜底层。
- **不做 CRDT**：单用户场景下没有"多人同时改一个 Goal 卡"的压力；冲突用 last-writer-wins + 显式标记即可。

> 决策依据：[Why Cinapse Moved Away From CRDTs For Sync](https://www.powersync.com/blog/why-cinapse-moved-away-from-crdts-for-sync) —— 离线优先 ≠ 必须 CRDT。
> 渐进理由：Phase A 成本低、验证快；直接上 PowerSync 会在 Notion 还是真相源时引入双重同步层，反而复杂。

---

## 6. Obsidian 多端策略

用户诉求：**Mac Pro / iPad / iPhone 三端 Obsidian 都能离线读 humaner.me 的 Knowledge / Goals / Schedule。**

### 6.1 决议：Obsidian Sync 付费版（已购买）

**决议（2026-05-10）**：使用 Obsidian 官方付费 Sync 服务。
**实际购买（2026-05-10）**：年付方案，**100 GB 总容量 + 最多 10 个 Vault**。

理由：
- 多端最稳，端到端加密，移动端体验最好（无 Working Copy 折腾）
- 冲突处理 / 选择性同步 / 版本回滚都是官方一等公民
- 排除 iCloud 的"大 vault 偶发延迟"和"非 Apple 设备不可达"风险

### 6.2 容量规划与 Vault 组织策略

**100 GB 容量评估**：
- Knowledge 物化预估：单篇文章 Markdown ≤ 100 KB，配图 ≤ 5 MB；按 10 万篇上限估算约 50 GB，**头部 5-10 年都用不完**
- Goal/Schedule 物化：Markdown 极小（每条 < 5 KB），10 万条不到 500 MB
- 结论：100 GB 远超需求，可以放心把所有附件（含原图）落本地，不必做"按需下载"妥协

**10 个 Vault 配额的用法**：
推荐**单 vault 为主**（`osborn-vault`），保持知识/目标/日程的跨链接能力。剩余 9 个 Vault 配额可以这样规划：

| Vault | 用途 | 是否启用 |
|---|---|---|
| `osborn-vault`（主） | Knowledge + Goals + Schedule + 个人笔记 | ✅ Phase A 启用 |
| `osborn-archive` | 已归档/低频 Knowledge（按年滚动归档，避免主 Vault 过大影响搜索） | 视情况启用 |
| `osborn-team`（备用） | 未来若有协作场景 | 暂不启用 |
| 其他 7 个 | 战略机动配额（不主动占用） | — |

> 单 Vault 的最大优势是 Wiki 双向链接、Dataview 跨集合查询都可用；过早分 Vault 会切断这些能力。

### 6.3 配置约定

- 主 Vault 路径：`~/Documents/osborn-vault/`（不放 iCloud 路径，由 Obsidian Sync 接管同步）
- Mac mini 上 `sync-queue.mjs` 写入这一路径（设置 `OBSIDIAN_VAULT_PATH=~/Documents/osborn-vault`）
- iPhone / iPad 上的 Obsidian App 加入同一 Vault Sync，自动获取最新内容
- **冷备**：保留 daily cron 把 vault `git push` 到 GitHub 私有 repo（作为 Sync 服务故障兜底 + AI 检索语料）
- **容量监控**：每月初 cron 跑 `du -sh ~/Documents/osborn-vault` 写入运维日志，到 80 GB 时告警，触发归档讨论

### 6.4 反向回流（远期）

osborn-brain（Tauri）已经能跑本地 :7888 HTTP 服务。扩展它：
- 用 `chokidar` 监听 vault 变更
- diff 出 frontmatter 字段变化（如 `status: archived` 或 Notes 段落新增）
- POST 到 `humaner.me/api/sync/upsert`，由服务端 merge 回 canonical
- 冲突显式：服务端时间戳 > 本地 → 给出"远端有更新"提示，不静默覆盖

---

## 7. 与现有架构的差异（Diff Table）

| 维度 | 现状 | 新架构 | 改动幅度 |
|---|---|---|---|
| Knowledge 离线读 | ❌ | ✅ IndexedDB + Markdown 镜像 | 中 |
| Goal/Schedule 离线读 | ❌ | ✅ IndexedDB + Markdown 镜像 | 大（含 Notion→Supabase 迁移） |
| 写入响应 | 等网络（200~2000ms） | 乐观写本地（<10ms） | 中 |
| Goal/Schedule canonical | Notion | Supabase | 大（含数据迁移脚本） |
| Markdown 物化范围 | 仅 Knowledge | Knowledge + Goals + Schedule | 中（扩展现有 sync-queue） |
| Service Worker | 无 | 有（App Shell + 写队列） | 中 |
| 多端 Obsidian | 仅 Knowledge 单向 | 三模块全镜像，远期双向 | 大（远期） |
| Notion 角色 | Source of truth | 可选输出适配器 | 大 |
| 同步引擎 | 无（人工 fetch） | Phase A 自建队列 → Phase C PowerSync | 渐进 |
| 冲突解决 | 无（最后一次写赢，且无感知） | 显式 outbox + LWW + 人类可见日志 | 中 |

---

## 8. 演进路线（Roadmap）

> 每阶段都可独立交付价值，且可中止——不是 all-in-one big bang。

### Phase A · Local Read Cache（2-3 周，三板块并行）

**决议（2026-05-10）**：三板块（Knowledge / Goal / Schedule）同步起步，不分先后。

**目标**：三大板块"打开就有内容"，离线打开不再黑屏。

- [ ] 新增 `apps/web/lib/local/db.js`（Dexie + schema v1：knowledge / goals / schedule / outbox / sync_state）
- [ ] 新增三个 repo：`KnowledgeRepo / GoalRepo / ScheduleRepo`，统一遵守 stale-while-revalidate 模式
- [ ] 改造下列 UI 文件用 repo 替代直接 `fetch`：
  - `apps/web/app/knowledge/page.js`
  - `apps/web/components/DailyScheduleView.jsx`
  - `apps/web/components/WeekGridView.jsx`
  - `apps/web/components/WeekScheduleView.jsx`
  - `apps/web/components/GoalBoard.jsx`
  - `apps/web/components/TideCalendar.jsx`
- [ ] 注册 Service Worker `apps/web/public/sw.js`（App Shell + 静态资源 cache-first，API 请求 network-first + IDB fallback）
- [ ] 全局加同步状态指示组件 `components/SyncStatus.jsx`（左下角浮标："上次同步 xx 秒前 / 离线模式"）
- [ ] 测试：vitest 覆盖 repo + outbox + db 模块；Playwright 验证关闭网络后三 tab 仍能渲染
- [ ] 验收：DevTools Application → Service Workers → Offline 勾选后，刷新三个 tab 都能渲染上一次的数据

### Phase B · Offline Write Queue（2-3 周）

**目标**：拖拽、勾选、标已读等操作离线也立即生效，恢复网络自动回放。

- [ ] outbox 表 + 重放器（attempts/backoff/dead-letter）
- [ ] 改造写路径：`/api/notion-schedule` PATCH 等都先入 outbox
- [ ] Background Sync API（Chromium 已支持；Safari 用前台轮询兜底）
- [ ] UI："待同步 N 条" 指示 + 失败队列查看页
- [ ] 验收：飞行模式下拖三个事件 + 改两个目标，恢复网络后 30s 内全部回流到云端

### Phase C · Goal/Schedule 迁出 Notion（4 周）

**目标**：Supabase 成为 Goal/Schedule 真相源，Notion 降级为可选镜像。

- [ ] Supabase migration：`goals`、`calendar_events`、`tasks`、links 表
- [ ] `/api/life/*` 重构为新表读写；`/api/notion-*` 包装为遗留兼容层
- [ ] 一次性迁移脚本：Notion DB → Supabase（保留 `notion_page_id` 作为反链）
- [ ] 引入 `sync_log` 表 + `/api/sync/changes?since=` 增量拉取端点
- [ ] Notion 单向推送 worker（可关）
- [ ] 验收：删除 NOTION_* 环境变量后系统仍工作

### Phase D · Markdown 镜像扩展（2 周，可与 C 并行）

**目标**：`~/obsidian-vault/` 下 02-goals、03-schedule 出现完整 Markdown，Mac Pro / iPad Obsidian 离线可读。

- [ ] `scripts/sync-queue.mjs` 增加 goals 与 schedule 物化器
- [ ] frontmatter 严格遵循 §4.3 规范
- [ ] 文件命名 `<canonical_path>` 由服务端给出，迁移友好
- [ ] iCloud 路径切换 + 启动 daily git backup cron
- [ ] 验收：iPad 上飞行模式打开 Obsidian，能看到今天日程与本周目标

### Phase E · 升级到 PowerSync（既定，6-8 周）

**决议（2026-05-10）**：Phase C 完成后既定升级，不再是评估项。
**部署模式（2026-05-10）**：**PowerSync Cloud Free 档**，不自建 Open Edition。理由见下文 §8.E.1。

#### 8.E.1 部署模式选择

| 模式 | 成本 | 复杂度 | 是否选 |
|---|---|---|---|
| PowerSync Cloud Free | 0 元 | 极低（注册即用） | ✅ 选这个 |
| PowerSync Open Edition（自建 Docker） | 服务器成本 | 中（Docker + 域名 + TLS + 监控） | ❌ 单人不划算 |

#### 8.E.2 启动手册（Phase E 启动时使用）

**前置条件**：Phase D 已完成（Goal/Schedule 已在 Supabase canonical 表，Notion 已降为只读镜像）。

**步骤 1：注册账号**（任何时候都可以做，零成本占坑）
- 访问 https://www.powersync.com → Sign up（GitHub/Google 登录，无需信用卡）
- 创建 Organization：`osborn-pa`
- **状态（2026-05-10）**：✅ 账号已注册完成，等待 Phase D 验收后启动步骤 2-8

**步骤 2：在 Supabase 开启 Logical Replication**
```sql
-- Supabase Dashboard → SQL Editor
CREATE PUBLICATION powersync FOR TABLE knowledge, goals, calendar_events, tasks;
ALTER PUBLICATION powersync SET (publish_via_partition_root = true);
```

**步骤 3：在 PowerSync Dashboard 连接 Source DB**
- Region：Singapore（对国内延迟最低）
- Source：Postgres → 粘 Supabase Direct Connection URI（Settings → Database → Connection string → URI）
- 测试连接 → 通过

**步骤 4：开启 Supabase Auth**
- Instance → Client Auth → 勾选 "Use Supabase Auth"
- 粘贴 Supabase JWT Secret（Settings → API → JWT Settings）

**步骤 5：定义 Sync Rules**
```yaml
# PowerSync Dashboard → Sync Rules
bucket_definitions:
  user_data:
    parameters: SELECT request.user_id() as user_id
    data:
      - SELECT * FROM knowledge WHERE user_id = bucket.user_id
      - SELECT * FROM goals WHERE user_id = bucket.user_id
      - SELECT * FROM calendar_events WHERE user_id = bucket.user_id
      - SELECT * FROM tasks WHERE user_id = bucket.user_id
```

**步骤 6：客户端 SDK 接入**

**E-4 状态（2026-05-10）**：✅ 已落地（shadow mode）。`apps/web/lib/local/powersync.js` + `/api/powersync-token` + `PowerSyncBoot.jsx` 全部就绪，藏在 `NEXT_PUBLIC_POWERSYNC_ENABLED` 后默认关闭。Dev 实例 URL 已配，prod 实例待 Osborn 创建。

```bash
cd apps/web
# 依赖已装：@powersync/web @journeyapps/wa-sqlite jose
# Dexie 仍是当前真相源，PowerSync 在 shadow mode 并行运行；
# Phase E-5 才把 repos 读路径切到 PowerSync 的 SQLite。
```

**E-5 待办（独立 PR）**：repos 读路径从 Dexie 切到 PowerSync 的 SQLite。验证标准：DevTools → Application → IndexedDB 看到 `osborn_pa_powersync.db` 有数据后再做。

**E-6 待办（独立 PR）**：写路径走 PowerSync 的 CRUD 队列，替代 outbox。outbox 保留作为 PowerSync 不可用时的兜底层。

**步骤 7：环境变量**
```
NEXT_PUBLIC_POWERSYNC_URL=https://<instance-id>.powersync.journeyapps.com
```

**步骤 8：验收**
- iPad Safari 上拖三条日程，断网 5 分钟后再连
- 数据自动汇聚到 Mac Pro 浏览器，无需手动刷新

#### 8.E.3 替代路径（不做但留档）

若未来 PowerSync Cloud 不可用或政策变化，可切换到 [PowerSync Open Edition Docker 自建](https://github.com/powersync-ja/powersync-service)。客户端 SDK 与 Sync Rules 完全兼容，只需改 `NEXT_PUBLIC_POWERSYNC_URL`。

#### 8.E.4 任务清单
- [ ] 注册 PowerSync Cloud 账号（可立即执行，占坑）
- [ ] Phase D 验收通过
- [ ] 跑步骤 2-5 完成 Cloud 端配置
- [ ] 客户端代码改造（SDK 替换 Dexie）
- [ ] 保留 outbox 作为兜底
- [ ] 验收 iPad ↔ Mac Pro 跨端同步

### Phase F · Obsidian 反向回流（4 周）

**目标**：在 Obsidian 改 frontmatter `status` / Notes，能回到云端。

- [ ] osborn-brain 增加 vault watcher
- [ ] `/api/sync/upsert-from-vault` 端点 + 冲突解决 UI
- [ ] 仅开放白名单字段回写，避免误改

### Phase G · Capacitor 移动壳（不主动启动）

**决议（2026-05-10）**：暂不进入。PWA + Add to Home Screen + Obsidian Sync 已能覆盖 80% 移动场景。

**触发条件**（任一命中才启动 Phase G）：

| 触发信号 | 解释 |
|---|---|
| iOS 离线写队列回放延迟严重 | Safari 不支持 Background Sync API，长期在后台积压 |
| 需要真正的离线推送通知 | iOS PWA 推送限制太多 |
| 需要 Face ID / Touch ID 解锁 | Web 端无法实现 |
| 需要分发给他人（家人/团队） | App Store 比"扫码加主屏"更专业 |
| 需要后台地理位置 / 健康数据接入 | PWA 无权限 |

未触发前，**不立项、不投入**。每个季度回顾一次触发条件是否命中。

---

## 9. 风险 & 缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| Notion 迁移期数据双写不一致 | 数据漂移 | Phase C 期间 Notion 设为只读镜像；迁移脚本 idempotent，可回放 |
| IndexedDB 配额超限 | 离线读失败 | 老文章只缓存 metadata + 摘要，正文按需 fetch；提供"清理本地缓存"入口 |
| Service Worker 部署事故 | 全员页面卡死 | 严格版本号策略 + skipWaiting 仅在用户确认时；保留 unregister 应急脚本 |
| Safari Background Sync 缺失 | iOS 写队列回放延迟 | 前台 visibilitychange + focus 事件时主动重放 |
| Obsidian 反向回流误覆盖 | 数据丢失 | Phase F 仅白名单字段；服务端版本戳冲突显式提示 |
| Mac mini 离线 → 物化中断 | Obsidian 看不到最新 | sync-queue.mjs 加监控钉钉/飞书通知；客户端不依赖物化结果，仍可用 IndexedDB 读 |

---

## 10. 关键决议（2026-05-10 拍板）

| # | 决议项 | 结论 | 备注 |
|---|---|---|---|
| 1 | 同步引擎选型 | **A→C 渐进** | Phase A/B 自建 outbox 队列；Phase C 完成 Notion 迁移后既定升级 PowerSync |
| 2 | Notion 去留 | **保留作只读镜像** | 永久保留单向 Supabase→Notion worker；前端不再写 Notion |
| 3 | Vault 同步方式 | **Obsidian Sync 付费版** | 主路径，外加 daily git push 冷备 |
| 4 | Capacitor 移动壳 | **暂不进入** | 写为 Phase G 触发后才做；当前 PWA + Add to Home Screen 足够 |
| 5 | Phase A 起点 | **三板块并行** | Knowledge / Goal / Schedule 同时改造，不分先后 |

> 决议依据已写入 §4.2、§5.2、§6、§8 各阶段。本节为索引。

---

## 11. 中国大陆可达性与韧性

### 11.1 各组件在大陆直连风险

| 组件 | 直连可用性 | 风险 | 备注 |
|---|---|---|---|
| Vercel（humaner.me） | 能通但不稳 | **高** | Edge IP 落到被墙节点是常态；体验抖动主要来源 |
| Supabase（AWS） | 能通 | 中 | 200-600ms 延迟；TLS 偶抖 |
| Notion | 多数能通 | 中 | 2024 起断续可用，不可靠 |
| Obsidian Sync | 能通 | 低 | 自建服务器，稳定 |
| GitHub | 能通但慢 | 中 | clone/push 慢，偶 timeout |

### 11.2 Local-First 对中国大陆体验的关键意义

对中国大陆用户，local-first 的价值**不仅仅**是"离线优先"，更是**对抗弱网/被墙的根本方案**。

| 场景 | 现状 | Phase A 后 | Phase D 后 |
|---|---|---|---|
| Vercel 抽风时打开 humaner.me | ❌ 转圈 | ✅ IDB 立即出内容 | ✅ + iPad Obsidian |
| Notion API 抖动 | ❌ 黑屏 | ✅ 本地缓存正常 | ✅ + Obsidian |
| 飞机 / 地铁 / 山区 | ❌ 打不开 | ✅ 三 tab 全可读 | ✅ + Obsidian 多端 |

**结论**：对中国大陆使用者，"是否必须 VPN"的答案：
- 现状：**偶尔需要**（取决于 Vercel 当时的 Edge IP 运气）
- Phase A 后：**大幅降低**，只在主动同步刷新时才偶发
- Phase D 后：**纯阅读场景几乎不需要**——Mac Pro / iPad Obsidian 都有完整本地副本

### 11.3 韧性增强分档（按需启用）

#### 档位 1：什么都不做（Phase A 后默认）
local-first + PWA 加主屏 + Obsidian Sync 三件套已经覆盖 90% 日常。**单人使用不建议升级。**

#### 档位 2：CDN 国内加速（如确需"秒开 humaner.me"）
- Cloudflare China Network（需 ICP 备案 + 月费几百到几千）
- 腾讯云 EdgeOne / 阿里云 DCDN（月几十到几百，门槛较低）
- 自建 Mac mini 反代国内边缘（几乎免费但运维成本高）

#### 档位 3：彻底国内化部署（不推荐现阶段执行）
参考 iHiking 国内化迁移方案。工作量 10-15 人天起步。**单人产品无合规压力，不值得做。**

### 11.4 Phase A 工程不需要应对国内化

Phase A 的代码改动**不依赖任何国内化基础设施**——它只是在浏览器/客户端侧加缓存层。即便最终走档位 2 或 3，Phase A 的代码也无需重写，只是换部署目标而已。

---

## 12. 与现有文档的关系

本提案 v0.2.0 拍板后，需要联动更新：

- `prd.md` → 新增"Local-First 离线优先"章节
- `tdd.md` → §Architecture 加入三层模型
- `04_SYSTEM_ARCHITECTURE.md` → 重画系统图，加入 L1/L2/L3 三层
- `05_DATA_MODEL_AND_KNOWLEDGE_SCHEMA.md` → goals / calendar_events / sync_log 落库
- `07_STORAGE_AND_FILE_STRUCTURE.md` → vault 路径切到 `~/Documents/osborn-vault`（Obsidian Sync 接管）+ 03-schedule、02-goals 目录约定
- `09_IMPLEMENTATION_PLAN.md` → 排入 Phase A-G
- `14_DECISIONS.md` → 新增 ADR-006/007/008/009（同步引擎渐进、Notion 降级、Vault 同步、暂不上 Capacitor）

将由 Phase A 的 CLI 命令第一步统一处理。

---

## 13. 参考资料

- [Architecture of Local-First Web Development — Smashing Magazine, May 2026](https://www.smashingmagazine.com/2026/05/architecture-local-first-web-development/)
- [ElectricSQL vs PowerSync vs Zero — BuildPilot 2026](https://trybuildpilot.com/648-electric-sql-vs-powersync-vs-zero-2026)
- [Why Cinapse Moved Away From CRDTs For Sync — PowerSync](https://www.powersync.com/blog/why-cinapse-moved-away-from-crdts-for-sync)
- [PowerSync](https://powersync.com/) · [ElectricSQL](https://github.com/electric-sql/electric)
- [Build Offline-First PWA with Next.js & IndexedDB](https://www.wellally.tech/blog/build-offline-first-pwa-nextjs-indexeddb)
- [Building an Offline-First PWA Notes App with Next.js, IndexedDB, and Supabase](https://oluwadaprof.medium.com/building-an-offline-first-pwa-notes-app-with-next-js-indexeddb-and-supabase-f861aa3a06f9)
- [Build a Next.js 16 PWA with true offline support — LogRocket](https://blog.logrocket.com/nextjs-16-pwa-offline-support/)
- [obsidian-livesync](https://github.com/vrtmrz/obsidian-livesync) · [remotely-save](https://github.com/remotely-save/remotely-save) · [obsidian-byoc](https://github.com/winters27/obsidian-byoc)
- [kepano/obsidian-skills — Agent skills for Obsidian](https://github.com/kepano/obsidian-skills)
- [A Private AI Knowledge Base: Obsidian, GitHub Sync — William M. Mongan](https://www.billmongan.com/posts/2026/05/obsidian-ai-vault/)
- [awesome-local-first](https://github.com/alexanderop/awesome-local-first)
- 内部：`docs/osborn-pa-cloud/01_VISION.md`, `04_SYSTEM_ARCHITECTURE.md`, `05_DATA_MODEL_AND_KNOWLEDGE_SCHEMA.md`, `tdd.md`, `apps/web/scripts/sync-queue.mjs`, `osborn-brain/OSBORN_INTEGRATION.md`

---

**当前状态**：v0.2.0 已通过 Osborn 拍板（2026-05-10）。下一步：

1. 一次性同步更新 `prd.md` / `tdd.md` / `04_SYSTEM_ARCHITECTURE.md` / `05_DATA_MODEL_AND_KNOWLEDGE_SCHEMA.md` / `07_STORAGE_AND_FILE_STRUCTURE.md` / `09_IMPLEMENTATION_PLAN.md` / `14_DECISIONS.md` 七份文档以反映五项决议。
2. 启动 Phase A 第一批代码改动（三板块并行）。
