-- Migration: 0009 — Local-First Canonical (Phase C prep)
-- Status:    NOT YET APPLIED. Review with Osborn before running in Supabase.
-- Reference: docs/osborn-pa-cloud/16_LOCAL_FIRST_ARCHITECTURE.md §4.1
--            docs/osborn-pa-cloud/05_DATA_MODEL_AND_KNOWLEDGE_SCHEMA.md §Life OS Tables
--            docs/osborn-pa-cloud/14_DECISIONS.md ADR-014 / ADR-015
--
-- Purpose:
--   Move Goal Board and Schedule canonical truth from Notion to Supabase.
--   After this migration runs and the LOCAL_FIRST_CANONICAL feature flag is
--   flipped on, /api/life/goals and /api/life/calendar serve from these
--   tables; /api/notion-goals and /api/notion-schedule become legacy
--   compatibility shims that delegate here.
--
-- Not in this migration (kept additive on purpose):
--   * No data backfill from Notion — see scripts/notion-to-supabase-backfill.mjs
--     (Phase C will ship that script alongside).
--   * No deprecation of saved_urls / articles_queue — those stay where they are.
--   * No RLS on the new tables yet — Vercel routes use the service role.
--
-- Rollback: `drop table sync_log, goal_task_links, goal_event_links,
--   tasks, calendar_events, goals cascade;` — lose-zero-canonical-state-only
--   if Notion still mirrors data, otherwise restore from a Supabase backup.

-- ───────────────────────────────────────────────────────────────────────────
-- goals
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists goals (
  id              uuid primary key default gen_random_uuid(),
  title           text not null,
  description     text,
  column_name     text,                                 -- today / tomorrow / this_week / lifetime / ...
  horizon         text,
  status          text not null default 'todo',         -- todo / in_progress / done / archived / blocked / deferred / cancelled
  done            boolean not null default false,
  done_at         timestamptz,
  archived        boolean not null default false,
  archived_at     timestamptz,
  due_at          timestamptz,
  target_date     date,
  timezone        text not null default 'Asia/Shanghai',
  rollover_policy text default 'automatic',
  scheduled_at    timestamptz,
  start_at        timestamptz,
  end_at          timestamptz,
  priority_score  numeric,
  priority_reason text,
  pinned_priority boolean default false,
  parent_goal_id  uuid references goals(id) on delete set null,
  source_channel  text,                                  -- web / mobile / telegram / feishu / voice / manual
  notion_page_id  text unique,                           -- back-reference for the read-only Notion mirror
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists idx_goals_column          on goals (column_name);
create index if not exists idx_goals_status          on goals (status) where archived = false;
create index if not exists idx_goals_archived        on goals (archived);
create index if not exists idx_goals_updated_at      on goals (updated_at desc);
create index if not exists idx_goals_notion_page_id  on goals (notion_page_id) where notion_page_id is not null;

-- ───────────────────────────────────────────────────────────────────────────
-- calendar_events
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists calendar_events (
  id                     uuid primary key default gen_random_uuid(),
  title                  text not null,
  description            text,
  date                   date,                            -- denormalized for fast day-bucket lookups
  start_at               timestamptz,
  end_at                 timestamptz,
  timezone               text not null default 'Asia/Shanghai',
  category               text,                            -- Work / Event / Family
  event_type             text default 'event',            -- event / agenda / focus_block / appointment / external
  status                 text not null default 'scheduled', -- scheduled / done / cancelled / archived
  done                   boolean not null default false,
  notes                  text,
  source_channel         text,
  external_calendar_id   text,
  recurrence_rule        text,
  notion_page_id         text unique,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create index if not exists idx_calendar_events_date          on calendar_events (date);
create index if not exists idx_calendar_events_start_at      on calendar_events (start_at);
create index if not exists idx_calendar_events_status        on calendar_events (status);
create index if not exists idx_calendar_events_notion_id     on calendar_events (notion_page_id) where notion_page_id is not null;

-- ───────────────────────────────────────────────────────────────────────────
-- tasks
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists tasks (
  id                  uuid primary key default gen_random_uuid(),
  title               text not null,
  description         text,
  due_at              timestamptz,
  scheduled_start_at  timestamptz,
  scheduled_end_at    timestamptz,
  status              text not null default 'todo',     -- todo / scheduled / done / archived / cancelled
  source_channel      text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists idx_tasks_status         on tasks (status);
create index if not exists idx_tasks_due_at         on tasks (due_at);

-- ───────────────────────────────────────────────────────────────────────────
-- goal_event_links
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists goal_event_links (
  id               uuid primary key default gen_random_uuid(),
  goal_id          uuid not null references goals(id)            on delete cascade,
  event_id         uuid not null references calendar_events(id)  on delete cascade,
  link_type        text not null default 'scheduled_for',        -- scheduled_for / evidence / follow_up / blocked_by
  sync_completion  boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (goal_id, event_id, link_type)
);

create index if not exists idx_goal_event_links_goal   on goal_event_links (goal_id);
create index if not exists idx_goal_event_links_event  on goal_event_links (event_id);

-- ───────────────────────────────────────────────────────────────────────────
-- goal_task_links
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists goal_task_links (
  id               uuid primary key default gen_random_uuid(),
  goal_id          uuid not null references goals(id) on delete cascade,
  task_id          uuid not null references tasks(id) on delete cascade,
  link_type        text not null default 'decomposes_to',         -- decomposes_to / supports / milestone / follow_up
  sync_completion  boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (goal_id, task_id, link_type)
);

create index if not exists idx_goal_task_links_goal  on goal_task_links (goal_id);
create index if not exists idx_goal_task_links_task  on goal_task_links (task_id);

-- ───────────────────────────────────────────────────────────────────────────
-- sync_log — append-only change feed for incremental L1 pulls
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists sync_log (
  id          bigserial primary key,
  entity      text not null,                             -- 'knowledge' | 'goal' | 'schedule' | 'task'
  ref_id      uuid not null,
  op          text not null,                             -- 'upsert' | 'delete'
  changed_at  timestamptz not null default now()
);

create index if not exists idx_sync_log_entity_changed_at on sync_log (entity, changed_at desc);

-- ───────────────────────────────────────────────────────────────────────────
-- updated_at triggers (idempotent install)
-- ───────────────────────────────────────────────────────────────────────────
create or replace function set_updated_at_now() returns trigger as $$
begin
  new.updated_at := now();
  return new;
end;
$$ language plpgsql;

do $$
declare t text;
begin
  for t in select unnest(array['goals','calendar_events','tasks','goal_event_links','goal_task_links']) loop
    execute format('drop trigger if exists set_updated_at on %I', t);
    execute format('create trigger set_updated_at before update on %I for each row execute function set_updated_at_now()', t);
  end loop;
end $$;
