-- 0021-knowledge-grains.sql — OSBORN Knowledge Layer M2.
--
-- One NEW table, RLS-on from birth, additive (nothing existing is touched).
--
--   grain — the citation-ready unit of a content_item. A grain is smaller than
--           a chunk and larger than a sentence: one claim, data point, quote,
--           or conclusion, with a stable ordinal and provenance offsets. Answer
--           sections cite grain ids; the ids survive re-chunking and re-embedding.
--
-- Embeddings are intentionally NOT in this migration — M2 lands the grain as a
-- citation unit; the vector column + pgvector extension arrive with hybrid
-- retrieval (M3), so a fresh DB here needs no extension.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0021-knowledge-grains.sql

begin;

create table if not exists grain (
  id              uuid        primary key default gen_random_uuid(),
  content_item_id uuid        not null references content_item(id) on delete cascade,
  user_id         uuid        not null references auth.users(id) on delete cascade,
  ordinal         integer     not null,               -- position within the item (0-based)
  kind            text        not null,               -- claim | data | quote | conclusion | context
  text            text        not null,               -- the grain statement (citation-ready)
  quote           text,                               -- optional supporting span from the source
  char_start      integer,                            -- optional provenance offsets into the body
  char_end        integer,
  created_at      timestamptz not null default now()
);

-- One grain per (item, ordinal): re-extraction replaces by ordinal instead of
-- accumulating duplicates.
create unique index if not exists uq_grain_item_ordinal on grain(content_item_id, ordinal);
create index if not exists idx_grain_item on grain(content_item_id);
create index if not exists idx_grain_user on grain(user_id);

alter table grain enable row level security;
drop policy if exists "own grain" on grain;
create policy "own grain" on grain
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;

-- ── Verify ───────────────────────────────────────────────────────────────
--   select relname, relrowsecurity from pg_class where relname = 'grain';
--   -- expect relrowsecurity = t
