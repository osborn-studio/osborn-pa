# 04 System Architecture

## Full-Stack Map

```mermaid
flowchart TB
  subgraph Clients["Clients / Entry Points"]
    Web["Web app: humaner.me"]
    Mobile["Mobile Safari / Mobile Web"]
    Chrome["Chrome Clipper"]
    Safari["Safari Clipper"]
    Telegram["Telegram Bot"]
    WeChat["WeChat / OpenClaw"]
    Bookmarklet["Bookmarklet"]
    Voice["OSBORN Voice FAB"]
  end

  subgraph App["humaner.me / OSBORN Personal Command Center"]
    LifeOS["Life OS: goals, tasks, schedule, reviews, action items"]
    SplitWorkspace["Desktop split workspace: goals + schedule"]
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

  subgraph Local["Local Materialization"]
    Worker["Mac mini worker: scripts/sync-queue.mjs"]
    Browser["Playwright for WeChat"]
    Vault["Obsidian Vault Markdown"]
    Attachments["_attachments"]
  end

  subgraph External["External Services"]
    OpenAI["OpenAI"]
    MiniMax["MiniMax TTS"]
    Jina["JINA Reader"]
    Notion["Notion"]
    Vercel["Vercel Cron"]
    TelegramPush["Telegram Push"]
    Feishu["Feishu Bot"]
  end

  Clients --> App
  Clients --> API
  LifeOS --> Timeline
  LifeOS --> SplitWorkspace
  LifeOS --> Interaction
  App --> API
  API --> Services
  Services --> State
  State --> Local
  Local --> State
  Services --> External
  API --> External
```

## Life OS Architecture Notes

Life OS should be modeled as a time-aware system, not a static board. Goal
horizons are projections over canonical goal records. A Beijing-time rollover
job can update explicit state or compute projections, but the user experience
must show the current planning horizon without manual maintenance.

The bot layer should not own Life OS semantics. Telegram, Feishu, voice, and web
actions should all call shared Life OS APIs or shared intent handlers.

Desktop Life OS should be an integrated planning workspace. Goals and schedule
should be visible together, support bidirectional linking, and synchronize done
state through canonical relations such as `goal_event_links` and
`goal_task_links`.

## Numbered Layer Model

The latest architecture diagram uses seven operating layers. Keep future
architecture diagrams aligned to this model:

1. Capture Clients: Safari, Chrome, Telegram, Feishu, WeChat/OpenClaw,
   Bookmarklet, Manual Clip, OSBORN Voice.
2. PA Cloud Canonical Layer: auth, Life OS APIs, Agent APIs, Knowledge/Brain
   APIs.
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

## Runtime Observations

- `humaner.me` is deployed on Vercel.
- Non-API pages redirect to `/login` when `humaner_session` is absent.
- Knowledge APIs use Bearer `INBOX_TOKEN`.
- `GET /api/obsidian-write/health` is currently public and returns `{ ok: true }`.
- Local repo contains `apps/web/public/clipper-safari/*`, but the deployed
  `/clipper-safari/manifest.json` returned 404 during inspection. This is a
  release pipeline issue to fix before relying on remote Safari bundles.
