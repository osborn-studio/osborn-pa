-- 0020-grain-vector-search.sql — OSBORN Knowledge Layer M3 (vector half).
--
-- Adds semantic vector search over grains, completing hybrid retrieval
-- (lexical from 0019 + vector here, fused via RRF in the app layer).
--
-- DIMENSION: vector(1024) — BAAI/bge-m3 via SiliconFlow (the chosen embedding
-- model). This is MODEL-SPECIFIC: switching models with a different dimension
-- requires altering the column. bge-m3 is multilingual, so vector search also
-- covers Chinese, where the 'english' lexical FTS (0019) cannot tokenize.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0020-grain-vector-search.sql

begin;

create extension if not exists vector;

alter table grain add column if not exists embedding vector(1024);

-- HNSW cosine index for approximate nearest-neighbour. Only non-null
-- embeddings participate; rows without an embedding still serve lexical search.
create index if not exists idx_grain_embedding
  on grain using hnsw (embedding vector_cosine_ops);

-- Cosine nearest-neighbour, user-scoped, joined to content_item for provenance.
-- p_embedding is passed as the pgvector text literal ('[...]') and cast, which
-- avoids PostgREST vector-coercion quirks on the RPC boundary.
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

-- ── Verify ───────────────────────────────────────────────────────────────
--   select grain_id, distance from search_grains_vector('<user>', '[0.1,0.2,...]', 5);
