# 04 System Architecture

## Three-Layer Ownership Model (Local-First v0.2.0)

Adopted 2026-05-10 per `16_LOCAL_FIRST_ARCHITECTURE.md`. Read/write goes
**L1 first**, syncs to **L2 in the background**, materializes into **L3** for
human-durable Obsidian reading on Mac Pro / iPad / iPhone.

```mermaid
flowchart TB
  subgraph L3["L3 · Durable Surface — Obsidian Vault"]
    VaultRoot["~/Documents/osborn-vault (Obsidian Sync)"]
    Goals3["02-goals/<year>/<quarter>/*.md"]
    Sched3["03-schedule/<date>/*.md"]
    Know3["05-knowledge/*.md"]
    GitBackup["daily git push (cold backup)"]
  end

  subgraph L2["L2 · Canonical Authority — PA Cloud (Supabase)"]
    Saved2["saved_urls / articles_queue"]
    Life2["goals / calendar_events / tasks / links / sync_log"]
    StorageL2["Supabase Storage: article-images"]
    APIL2["Next.js API Routes (osbornpa.com)"]
    NotionMirror["Notion (read-only mirror, Phase C+)"]
  end

  subgraph L1["L1 · Operational Store — Browser / Desktop / Mobile"]
    IDB["Web: IndexedDB (Dexie)"]
    SW["Service Worker (App Shell + API SWR fallback)"]
    Outbox["outbox table (Phase B+, write queue)"]
    DesktopSqlite["Desktop: SQLite via Tauri / osborn-brain"]
    MobileSqlite["Mobile: SQLite via Capacitor (Phase G, deferred)"]
  end

  subgraph Clients["Capture Clients"]
    Web["osbornpa.com Web"]
    Chrome["Chrome Clipper"]
    Safari["Safari Clipper"]
    Telegram["Telegram Bot"]
    WeChat["WeChat / OpenClaw"]
    Voice["OSBORN Voice FAB"]
  end

  subgraph External["External Services"]
    OpenAI["OpenAI"]
    MiniMax["MiniMax TTS"]
    Jina["JINA Reader"]
    Vercel["Vercel Cron"]
  end

  Web --> SW
  SW --> IDB
  IDB -- "stale-while-revalidate" --> APIL2
  APIL2 -- "background fetch" --> IDB
  Outbox -- "Phase B replay" --> APIL2
  Chrome --> APIL2
  Safari --> APIL2
  Telegram --> APIL2
  WeChat --> APIL2
  Voice --> APIL2
  APIL2 --> Saved2
  APIL2 --> Life2
  APIL2 --> StorageL2
  APIL2 -- "Phase C unidirectional" --> NotionMirror
  Saved2 --> SyncQueue["scripts/sync-queue.mjs (Mac mini)"]
  Life2 --> SyncQueue
  SyncQueue --> Goals3
  SyncQueue --> Sched3
  SyncQueue --> Know3
  Goals3 --> GitBackup
  Sched3 --> GitBackup
  Know3 --> GitBackup
  APIL2 --> External
  DesktopSqlite -. "future PowerSync replication (Phase E)" .- Life2
  MobileSqlite -. "Phase G — only if triggered" .- Life2
```

## Legacy Full-Stack Map (pre-Local-First, kept for reference)

```mermaid
flowchart TB
  subgraph Clients["Clients / Entry Points"]
    Web["Web app: osbornpa.com"]
    Mobile["Mobile Safari / Mobile Web"]
    Chrome["Chrome Clipper"]
    Safari["Safari Clipper"]
    Telegram["Telegram Bot"]
    WeChat["WeChat / OpenClaw"]
    Bookmarklet["Bookmarklet"]
    Voice["OSBORN Voice FAB"]
  end

  subgraph App["osbornpa.com / OSBORN Personal Command Center"]
    Shell["OSBORN PA Shell: unified command surface"]
    CalendarSkill["Calendar Skill: agenda, events, tasks, time blocks"]
    GoalSkill["Goal Skill: goals, milestones, action items"]
    SplitWorkspace["PlanWay-style split workspace"]
    MorningFocus["Morning Focus: priority resolver surface"]
    Timeline["Beijing-time dynamic timeline"]
    Interaction["Terminal-specific UX: web keyboard/mouse, mobile voice"]
    AgentCenter["Agent Command Center: portal, agents, skills, providers, voice"]
    CaptureEdge["Capture Edge: /clip, save status, bundle diagnostics"]
    BrainAdapter["Brain Adapter: Knowledge and Reader entries"]
  end

  subgraph API["PA Cloud API Layer: Next.js API Routes"]
    Auth["Login / Session / Bearer INBOX_TOKEN"]
    LifeAPI["Life OS APIs: goals, tasks, events, reviews, action items"]
    AgentAPI["Agent APIs"]
    KnowledgeAPI["Knowledge / Brain APIs"]
  end

  subgraph Services["Knowledge Services"]
    Normalize["Input normalization"]
    Safety["SSRF guard and dedupe"]
    Extract["Readability / JINA / YouTube / WeChat pending"]
    Classify["LLM classify and summarize"]
    Markdown["Markdown builder and canonical path"]
    Repo["Knowledge repository"]
  end

  subgraph State["Canonical Cloud State"]
    Saved["saved_urls"]
    Queue["articles_queue"]
    LifeTables["goals / tasks / calendar_events / reviews / action_items"]
    Links["goal_task_links / goal_event_links"]
    Storage["Supabase Storage: article-images"]
  end

  subgraph LocalLegacy["Local Materialization (legacy diagram)"]
    Worker["Mac mini worker: scripts/sync-queue.mjs"]
    Browser["Playwright for WeChat"]
    Vault["Obsidian Vault Markdown"]
    Attachments["_attachments"]
  end

  subgraph ExternalLegacy["External Services"]
    OpenAILeg["OpenAI"]
    MiniMaxLeg["MiniMax TTS"]
    JinaLeg["JINA Reader"]
    Notion["Notion"]
    VercelLeg["Vercel Cron"]
    TelegramPush["Telegram Push"]
    Feishu["Feishu Bot"]
  end

  Clients --> App
  Clients --> API
  Shell --> CalendarSkill
  Shell --> GoalSkill
  Shell --> SplitWorkspace
  Shell --> MorningFocus
  CalendarSkill --> Timeline
  GoalSkill --> Timeline
  GoalSkill --> MorningFocus
  Shell --> Interaction
  App --> API
  API --> Services
  Services --> State
  State --> LocalLegacy
  LocalLegacy --> State
  Services --> ExternalLegacy
  API --> ExternalLegacy
```

## Life OS Architecture Notes

Life OS should be modeled as first-class skills composed by OSBORN PA Shell.

- Calendar Skill owns agenda, events, tasks, time blocks, recurring rules,
  reminders, task side panel, and direct route `/calendar`.
- Goal Skill owns goals, milestones, action items, completion, achievement,
  archive, review history, and direct route `/goal`.
- OSBORN PA Shell owns cross-skill workspace composition, resizable split
  layouts, drag/drop intent routing, Morning Focus priority composition,
  top-right utility navigation, and link orchestration.

Goal horizons are time-aware planning projections over canonical goal records. A
Beijing-time rollover job can update explicit state or compute projections, but
the user experience must show the current planning horizon without manual
maintenance.

The bot layer should not own Life OS semantics. Telegram, Feishu, voice, and web
actions should all call shared Life OS APIs or shared intent handlers.

Desktop Life OS should be an integrated planning workspace. Calendar and goals
should be visible together, support bidirectional linking, and synchronize done
state through canonical relations such as `goal_event_links` and
`goal_task_links`, without forcing Calendar Skill and Goal Skill to share
internal component state.

Morning Focus should be modeled as a shell-owned read/composition surface backed
by a shared Priority Resolver. It should inspect active Goal Skill records from
today, tomorrow, and this week, then return up to three ranked priorities. The
resolver can begin as deterministic business logic and later gain AI ranking,
but it should remain reusable by web, mobile, bots, and agents.

Mobile composition should keep Goal Board and Schedule as first-class surfaces
while hiding the desktop split Workspace from primary mobile navigation. The
same contracts still apply; only the layout and interaction mode differ.

## PlanWay-Style Composition

The preferred desktop shell borrows the best part of Planyway/Trello: cards
remain strategic work objects, while calendar/timeline views supply time
placement. In OSBORN PA, the model is generalized:

- Goal Skill cards can be dragged into Calendar Skill slots.
- Calendar Skill events/tasks can be dragged back into Goal Skill context.
- Link records define sync behavior.
- Completion and archive remain explicit user-visible state transitions.
- The shell can present Calendar left and Goal right, or a resizable sidebar,
  without changing either skill's direct route.

## Numbered Layer Model

The latest architecture diagram uses seven operating layers. Keep future
architecture diagrams aligned to this model:

1. Capture Clients: Safari, Chrome, Telegram, Feishu, WeChat/OpenClaw,
   Bookmarklet, Manual Clip, OSBORN Voice.
2. PA Cloud Canonical Layer: auth, Calendar Skill APIs, Goal Skill APIs,
   Life OS link APIs, Agent APIs, Knowledge/Brain APIs.
3. Knowledge Services: normalize, SSRF guard, dedupe, extraction, LLM classify,
   canonical path, Markdown builder, repository, writer check, materialize or
   queue.
4. External Services: OpenAI, MiniMax TTS, JINA Reader, YouTube Captions,
   Notion, Vercel Cron, Telegram Push.
5. Canonical Cloud State: Supabase Postgres and Storage.
6. Local Materialization Layer: Mac mini queue consumer, WeChat extractor,
   Obsidian writer, attachments.
7. End-to-End Business Flow: capture, save, materialize, read/process,
   review/actionize, Life OS execution loop, bot coordination, value feedback.

## Core Value Loop

Life OS and Knowledge Reader should converge into a loop:

1. Knowledge recognition through Brain/Reader.
2. Attention management through Review.
3. Goal drive through Goal.
4. Time drive through Schedule.
5. Action completion through Action.
6. Feedback and growth through ReviewItem and ActionItem history.

## Coupling Strategy

The architecture should be tightly coupled at the design level and loosely
coupled at the engineering level.

Design-level tight coupling:

- Shared vocabulary across docs, APIs, UI, and skills.
- Shared value loop across Life OS, Knowledge Reader, Capture, and Brain.
- Shared canonical state language for goals, actions, reviews, knowledge, and
  materialization.
- Shared review rituals: product review, engineering review, test review, and
  documentation review.

Engineering-level loose coupling:

- Modules communicate through stable API contracts, schemas, queues, and events.
- Skills operate against public contracts rather than internal component state.
- Capture clients do not own dedupe, path policy, or LLM configuration.
- Local materialization consumes canonical records instead of becoming canonical
  itself.
- Future Brain modules attach through adapter contracts rather than raw table or
  vault access.

This lets the product feel integrated while allowing Life OS, Reader, Capture,
Materializer, and Brain modules to upgrade independently.

## Skill Review Synthesis

The current architecture work should use three complementary review lenses:

- GStack-style CEO/Product Review: protect the Life OS value loop, clarify what
  matters in the morning, and avoid over-promoting secondary modules.
- GStack/Agent Skills Engineering Review: turn module boundaries into stable
  APIs, data contracts, and ADRs.
- Superpowers Test Review: require failing tests or explicit manual scenarios
  for priority ranking, empty-state hiding, refresh behavior, and responsive
  navigation.

## Runtime Observations

- `osbornpa.com` is deployed on Vercel.
- Protected pages redirect to `/login` when no validated Supabase user exists.
- Knowledge APIs use Bearer `INBOX_TOKEN`.
- `GET /api/obsidian-write/health` is currently public and returns `{ ok: true }`.
- `POST /api/life/links` is deployed and returns `401` without a bearer token,
  confirming the route exists behind auth.
- `apps/web/public/clipper-safari/*` is deployed; the remote
  `/clipper-safari/manifest.json` has returned `200` after the latest release
  fixes.
- Vercel production deploys can fail with `TEAM_ACCESS_REQUIRED` when the Git
  commit author does not belong to the Vercel team. The repository-local Git
  author was aligned to `gilosbornhello` to keep deployments attributable to the
  correct team member.
