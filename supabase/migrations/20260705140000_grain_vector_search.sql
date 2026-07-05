-- 20260705140000_grain_vector_search.sql — OSBORN Knowledge Layer M3 (vector half).
-- Mirror of apps/web/scripts/migrations/0020-grain-vector-search.sql for the
-- `supabase db push` ledger. pgvector embedding column (vector(1024), BAAI/bge-m3)
-- + HNSW cosine index + search_grains_vector RPC.

begin;

create extension if not exists vector;

alter table grain add column if not exists embedding vector(1024);

create index if not exists idx_grain_embedding
  on grain using hnsw (embedding vector_cosine_ops);

create or replace function search_grains_vector(p_user_id uuid, p_embedding text, p_limit int default 10)
returns table (
  grain_id        uuid,
  content_item_id uuid,
  ordinal         integer,
  kind            text,
  text            text,
  quote           text,
  distance        real,
  item_title      text,
  item_url        text,
  canonical_id    uuid
)
language sql
stable
as $$
  select g.id, g.content_item_id, g.ordinal, g.kind, g.text, g.quote,
         (g.embedding <=> p_embedding::vector)::real as distance,
         c.title_norm, c.url_norm, c.canonical_id
  from grain g
  join content_item c on c.id = g.content_item_id
  where g.user_id = p_user_id
    and g.embedding is not null
  order by g.embedding <=> p_embedding::vector
  limit greatest(1, least(p_limit, 100));
$$;

commit;
