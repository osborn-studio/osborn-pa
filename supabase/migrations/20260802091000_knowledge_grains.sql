-- 20260802091000_knowledge_grains.sql — OSBORN Knowledge Layer M2.
-- Mirror of apps/web/scripts/migrations/0021-knowledge-grains.sql for the
-- `supabase db push` ledger. One NEW table, RLS-on, additive.

begin;

create table if not exists grain (
  id              uuid        primary key default gen_random_uuid(),
  content_item_id uuid        not null references content_item(id) on delete cascade,
  user_id         uuid        not null references auth.users(id) on delete cascade,
  ordinal         integer     not null,
  kind            text        not null,
  text            text        not null,
  quote           text,
  char_start      integer,
  char_end        integer,
  created_at      timestamptz not null default now()
);

create unique index if not exists uq_grain_item_ordinal on grain(content_item_id, ordinal);
create index if not exists idx_grain_item on grain(content_item_id);
create index if not exists idx_grain_user on grain(user_id);

alter table grain enable row level security;
drop policy if exists "own grain" on grain;
create policy "own grain" on grain
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;
