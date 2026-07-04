-- 0017-knowledge-canonical-tables.sql — OSBORN Knowledge Layer M1.
--
-- Two NEW tables that ship RLS-on from birth (same pattern as 0015). They
-- are purely additive: `saved_urls` / `articles_queue` are untouched, and no
-- existing client breaks. The canonical layer sits ALONGSIDE saved_urls, not
-- in place of it.
--
--   content_item — the stable canonical identity for a knowledge item. Its
--                  canonical_id is a deterministic UUIDv5 derived app-side
--                  from the dedup signals (see canonical-identity.js), so the
--                  same source keeps ONE canonical_id across re-saves,
--                  overwrites, and note renames — unlike saved_urls.id, which
--                  is a mutable per-row PK. `id` is a surrogate so foreign
--                  keys stay single-column; identity lives in the
--                  (user_id, canonical_id) unique key.
--   source_asset — the raw carriers a content_item was captured from (a URL,
--                  a PDF, an audio file, a pasted note). One item may have
--                  several assets over time.
--
-- Both are per-user by construction (no legacy rows), so user_id is NOT NULL
-- from the start — no owner default — and any writer that hasn't wired user
-- resolution fails loudly instead of silently landing on the owner.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0017-knowledge-canonical-tables.sql

begin;

-- ── content_item ──────────────────────────────────────────────────────────
create table if not exists content_item (
  id            uuid        primary key default gen_random_uuid(),
  canonical_id  uuid        not null,               -- deterministic v5 UUID (app-derived)
  user_id       uuid        not null references auth.users(id) on delete cascade,
  title_norm    text        not null default '',
  url_norm      text,                               -- normalized URL when present
  content_hash  text,                               -- short sha256 of the body when present
  channel       text,                               -- telegram | wechat | chrome_clipper | ...
  identity_signal text,                             -- url | content | author | title-only | url-only
  saved_url_id  uuid,                               -- soft pointer to the saved_urls row (no hard FK)
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now()
);

-- One canonical item per user: re-saving the same source upserts this row
-- instead of minting a new identity.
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
  kind            text        not null,             -- url | pdf | audio | note | text | webpage
  uri             text,                             -- source URL or object-store path
  byte_hash       text,                             -- content/file hash for asset-level dedup
  metadata        jsonb       not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);

-- Dedup assets within an item: the same URI/hash pair is recorded once.
create unique index if not exists uq_source_asset_item_uri
  on source_asset(content_item_id, coalesce(uri, ''), coalesce(byte_hash, ''));
create index if not exists idx_source_asset_item on source_asset(content_item_id);
create index if not exists idx_source_asset_user on source_asset(user_id);

alter table source_asset enable row level security;
drop policy if exists "own source_asset" on source_asset;
create policy "own source_asset" on source_asset
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;

-- ── Verify ───────────────────────────────────────────────────────────────
--   select relname, relrowsecurity from pg_class
--    where relname in ('content_item','source_asset');
--   -- expect relrowsecurity = t for both
