begin;

alter table saved_urls add column if not exists external_id text;
alter table saved_urls add column if not exists source_path text;
alter table saved_urls add column if not exists imported_at timestamptz;
alter table saved_urls add column if not exists corpus_state text not null default 'pending'
  check (corpus_state in ('pending','ready','skipped'));
alter table saved_urls add column if not exists action_state text not null default 'pending'
  check (action_state in ('pending','converted','dismissed'));
alter table saved_urls add column if not exists review_after timestamptz;
alter table saved_urls add column if not exists review_priority integer not null default 50
  check (review_priority between 0 and 100);
alter table saved_urls add column if not exists actionized_at timestamptz;

create unique index if not exists idx_saved_urls_external_identity
  on saved_urls(user_id, channel, external_id)
  where external_id is not null;
create index if not exists idx_saved_urls_review_due
  on saved_urls(user_id, action_state, review_after, review_priority desc);

create table if not exists review_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  lane text not null check (lane in ('execution','knowledge')),
  source_type text not null,
  source_id uuid not null,
  status text not null default 'pending'
    check (status in ('pending','snoozed','resolved','dismissed')),
  priority integer not null default 50 check (priority between 0 and 100),
  reason text not null,
  suggested_action jsonb not null default '{}'::jsonb,
  due_at timestamptz,
  snoozed_until timestamptz,
  resolved_action text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_review_items_open_source
  on review_items(user_id, lane, source_type, source_id)
  where status in ('pending','snoozed');
create index if not exists idx_review_items_due
  on review_items(user_id, status, due_at, priority desc);

create table if not exists activity_events (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null,
  entity_type text not null,
  entity_id text not null,
  source_channel text,
  occurred_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);
create index if not exists idx_activity_events_timeline
  on activity_events(user_id, occurred_at desc);

create table if not exists knowledge_action_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  knowledge_id uuid not null references saved_urls(id) on delete cascade,
  target_type text not null
    check (target_type in ('corpus','goal','calendar','radar_signal','archive')),
  target_id text,
  decision_snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique(user_id, knowledge_id, target_type, target_id)
);

create table if not exists review_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_type text not null check (session_type in ('execution','knowledge','weekly')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  decisions_count integer not null default 0,
  summary jsonb not null default '{}'::jsonb
);

create table if not exists journal_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  entry_date date not null,
  narrative text not null,
  source_event_ids bigint[] not null default '{}',
  generated_at timestamptz not null default now(),
  edited_at timestamptz,
  unique(user_id, entry_date)
);

alter table review_items enable row level security;
alter table activity_events enable row level security;
alter table knowledge_action_links enable row level security;
alter table review_sessions enable row level security;
alter table journal_entries enable row level security;

drop policy if exists "own review items" on review_items;
drop policy if exists "own activity events" on activity_events;
drop policy if exists "own knowledge links" on knowledge_action_links;
drop policy if exists "own review sessions" on review_sessions;
drop policy if exists "own journal entries" on journal_entries;

create policy "own review items" on review_items for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own activity events" on activity_events for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own knowledge links" on knowledge_action_links for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own review sessions" on review_sessions for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own journal entries" on journal_entries for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;
