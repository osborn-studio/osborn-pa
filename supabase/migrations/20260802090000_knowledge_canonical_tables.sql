-- 20260802090000_knowledge_canonical_tables.sql — OSBORN Knowledge Layer M1.
-- Mirror of apps/web/scripts/migrations/0020-knowledge-canonical-tables.sql
-- for the `supabase db push` ledger. Two NEW tables, RLS-on from birth,
-- purely additive (saved_urls / articles_queue untouched).

begin;

-- ── content_item ──────────────────────────────────────────────────────────
create table if not exists content_item (
  id            uuid        primary key default gen_random_uuid(),
  canonical_id  uuid        not null,
  user_id       uuid        not null references auth.users(id) on delete cascade,
  title_norm    text        not null default '',
  url_norm      text,
  content_hash  text,
  channel       text,
  identity_signal text,
  saved_url_id  uuid,
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now()
);

create unique index if not exists uq_content_item_user_canonical
  on content_item(user_id, canonical_id);
create index if not exists idx_content_item_user      on content_item(user_id);
create index if not exists idx_content_item_url_norm  on content_item(url_norm);

alter table content_item enable row level security;
drop policy if exists "own content_item" on content_item;
create policy "own content_item" on content_item
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── source_asset ──────────────────────────────────────────────────────────
create table if not exists source_asset (
  id              uuid        primary key default gen_random_uuid(),
  content_item_id uuid        not null references content_item(id) on delete cascade,
  user_id         uuid        not null references auth.users(id) on delete cascade,
  kind            text        not null,
  uri             text,
  byte_hash       text,
  metadata        jsonb       not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);

create unique index if not exists uq_source_asset_item_uri
  on source_asset(content_item_id, coalesce(uri, ''), coalesce(byte_hash, ''));
create index if not exists idx_source_asset_item on source_asset(content_item_id);
create index if not exists idx_source_asset_user on source_asset(user_id);

alter table source_asset enable row level security;
drop policy if exists "own source_asset" on source_asset;
create policy "own source_asset" on source_asset
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;
