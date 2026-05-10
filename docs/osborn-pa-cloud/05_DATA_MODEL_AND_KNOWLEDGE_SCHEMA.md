# 05 Data Model and Knowledge Schema

## Canonical Tables

### `saved_urls`

Current canonical knowledge table.

Important fields:

- `id`: stable canonical ID.
- `url`: canonical source URL or generated note URL.
- `title`: display title.
- `summary`: one-line or generated summary.
- `content`: extracted Markdown/text content.
- `tags`: tag array.
- `obsidian_path`: canonical local path.
- `channel`: capture channel.
- `source_type`: webpage, youtube, twitter, wechat, wechat-pending, bookmark, note_clip.
- `digest`: cached structured reader digest.
- `read_at`, `starred_at`, `archived_at`: reader state.
- `created_at`: save timestamp.

### `articles_queue`

Pending local materialization tasks.

Important fields:

- `id`
- `status`: pending, processing, synced, failed.
- `source_url`
- `title`
- `summary`
- `content`: full Markdown to write.
- `folder`
- `filename`
- `tags`
- `input_type`
- `channel`
- `synced_at`
- `retry_count`

### Life OS Tables

The architecture diagram reserves:

- `goals` — **待落库 / pending Supabase migration** (Phase C). Today the field
  set is materialized inside Notion. The Phase C migration script copies Notion
  rows into this table and keeps `notion_page_id` as a back-reference for the
  read-only Notion mirror.
- `tasks`
- `calendar_events` — **待落库 / pending Supabase migration** (Phase C).
  Currently materialized in Notion. Same Notion-mirror story as `goals`.
- `agendas`
- `time_blocks`
- `reviews`
- `action_items`
- `goal_task_links`
- `goal_event_links`
- `sync_log` — **待落库 / pending** (Phase C). Append-only log used by
  `/api/sync/changes?since=` to drive incremental pull from L1 caches and the
  Mac mini Markdown materializer. Schema sketch lives in
  `16_LOCAL_FIRST_ARCHITECTURE.md` §4.1.

These should use explicit relations instead of being inferred from Markdown.
Calendar Skill and Goal Skill currently bridge to Notion-backed routes
(`/api/notion-goals`, `/api/notion-schedule`). Phase A introduces a local
IndexedDB read cache in front of those routes; Phase C migrates the canonical
truth into Supabase and demotes Notion to a one-way mirror. Until the Phase C
migration script runs, treat these tables as design contracts only.

## Life OS Goal Fields

The long-term goal system should support both static identity and dynamic time
projection.

Recommended fields:

- `id`: stable goal ID.
- `title`: goal name.
- `description`: optional context.
- `horizon`: lifetime, this_year, next_month, this_month, next_week,
  this_week, tomorrow, today.
- `status`: todo, in_progress, done, achieved, archived, deferred, blocked.
- `due_at`: optional precise due datetime.
- `target_date`: optional date-only target.
- `timezone`: default `Asia/Shanghai`.
- `rollover_policy`: automatic, manual, pinned.
- `completed_at`: set when marked done.
- `achieved_at`: set when archived as achieved.
- `archived_at`: set when removed from active planning.
- `scheduled_at`: optional timestamp for when the goal was scheduled.
- `start_at`, `end_at`: optional scheduled execution window when the goal has a
  direct calendar placement.
- `priority_score`: optional numeric score used by Morning Focus and reviews.
- `priority_reason`: optional human-readable explanation for why the resolver
  surfaced the goal.
- `pinned_priority`: optional boolean or rank hint that keeps a goal eligible
  for Morning Focus even when recency is low.
- `parent_goal_id`: optional long-term goal parent.
- `source_channel`: web, mobile, telegram, feishu, voice, manual.
- `created_at`, `updated_at`.

## Calendar Skill Fields

Calendar Skill should support independent calendar objects even when they are
linked to goals.

### `calendar_events`

Recommended fields:

- `id`: stable event ID.
- `title`: event title.
- `description`: optional context.
- `start_at`, `end_at`: precise scheduled window.
- `timezone`: default `Asia/Shanghai`.
- `event_type`: event, agenda, focus_block, appointment, external.
- `source_channel`: web, mobile, telegram, feishu, voice, imported.
- `external_calendar_id`: optional Google/Outlook/iCal source ID.
- `recurrence_rule`: optional recurrence expression.
- `status`: scheduled, done, cancelled, archived.
- `created_at`, `updated_at`.

### `tasks`

Recommended fields:

- `id`: stable task ID.
- `title`, `description`.
- `due_at`: optional due datetime.
- `scheduled_start_at`, `scheduled_end_at`: optional time block.
- `status`: todo, scheduled, done, archived, cancelled.
- `source_channel`.
- `created_at`, `updated_at`.

Tasks may appear in Calendar Skill sidebars and date views, similar to Google
Tasks in Google Calendar, while remaining distinct from Goal Skill goals.

### `agendas` and `time_blocks`

Agendas capture higher-level schedule intent for a day or session. Time blocks
represent protected time on the grid. Both can link to goals, tasks, knowledge
items, or reviews.

## Life OS Relationship Tables

Goal-schedule interaction depends on explicit relationships.

### `goal_event_links`

Recommended fields:

- `id`
- `goal_id`
- `event_id`
- `link_type`: scheduled_for, evidence, follow_up, blocked_by.
- `sync_completion`: boolean.
- `created_at`, `updated_at`.

### `goal_task_links`

Recommended fields:

- `id`
- `goal_id`
- `task_id`
- `link_type`: decomposes_to, supports, milestone, follow_up.
- `sync_completion`: boolean.
- `created_at`, `updated_at`.

## Completion Sync Rules

- Checking a goal marks it `done` but does not immediately archive it.
- Archiving or achieving a done goal removes it from active Goal Skill columns
  and linked Calendar Skill projections.
- Completing a goal may complete linked schedule/action cards when
  `sync_completion` is true.
- Completing a linked schedule item may complete its action item or prompt the
  user to complete the parent goal.
- Archiving or achieving a goal must preserve links for review/history.

## Priority Resolver Projection

Morning Focus should be computed from a projection over canonical goals, not
stored as a separate list.

Initial projection rules:

- Candidate horizons: `today`, `tomorrow`, `this_week`.
- Exclude statuses: `done`, `achieved`, `archived`, `cancelled`, and deferred
  records that are not due in the active window.
- Prefer one candidate per horizon in the order today, tomorrow, then this week.
- Sort within a horizon by `pinned_priority`, `priority_score`, due date
  pressure, then `created_at` or review recency.
- Return zero to three ranked items. Zero candidates means Morning Focus hides.

This can be implemented additively from existing goal fields first. Explicit
priority fields should be added only when ranking needs to survive across
devices, bots, or agent reviews.

## Dynamic Horizon Semantics

Horizon labels should be treated as projections over time. For example,
`tomorrow` at 2026-04-26 Asia/Shanghai becomes `today` on 2026-04-27
Asia/Shanghai unless pinned or explicitly deferred.

Long-term goals should be decomposable into shorter-horizon action items without
losing the parent goal.

## Knowledge Item Contract

The shared package `@osborn-pa/domain` already defines a `KNOWLEDGE_ITEM_SCHEMA`.
The implementation should converge on that schema while preserving existing
database fields.

## Schema Direction

- Prefer additive fields over destructive migrations.
- Preserve `saved_urls.id` as the durable ID across renames.
- Treat `obsidian_path` as canonical path policy output, not as the identity.
- Add materialization state explicitly before building richer local sync.
