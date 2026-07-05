-- 0019-grain-lexical-search.sql — OSBORN Knowledge Layer M3 (lexical half).
--
-- Adds full-text lexical search over grains. Additive: a generated tsvector
-- column on grain, a GIN index, and a rank-ordered RPC. The vector half
-- (pgvector embeddings + RRF fusion) lands in a follow-up once an embedding
-- provider is chosen — this half needs no external dependency.
--
-- NOTE ON LANGUAGE: uses the 'english' text search config. Postgres stock FTS
-- does not tokenize Chinese (needs zhparser / pg_jieba). Mixed/zh corpora will
-- want a trigram (pg_trgm) or parser-based follow-up; English content ranks
-- correctly today.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0019-grain-lexical-search.sql

begin;

alter table grain
  add column if not exists text_search tsvector
  generated always as (
    to_tsvector('english', coalesce(text, '') || ' ' || coalesce(quote, ''))
  ) stored;

create index if not exists idx_grain_text_search on grain using gin(text_search);

-- Rank-ordered grain search, scoped to a user, joined to content_item for
-- provenance. SECURITY INVOKER (default) — the app calls it with the
-- service-role client and passes the resolved user id explicitly, matching
-- how the rest of the canonical layer scopes.
create or replace function search_grains(p_user_id uuid, p_query text, p_limit int default 10)
returns table (
  grain_id        uuid,
  content_item_id uuid,
  ordinal         integer,
  kind            text,
  text            text,
  quote           text,
  rank            real,
  item_title      text,
  item_url        text,
  canonical_id    uuid
)
language sql
stable
as $$
  -- websearch_to_tsquery ANDs bare terms; rewrite ' & ' -> ' | ' so any term
  -- can match (recall-oriented), ranked by ts_rank_cd. User OR/quote/negation
  -- operators are preserved by websearch parsing before the rewrite.
  with q as (
    select nullif(replace(websearch_to_tsquery('english', p_query)::text, ' & ', ' | '), '')::tsquery as tsq
  )
  select g.id, g.content_item_id, g.ordinal, g.kind, g.text, g.quote,
         ts_rank_cd(g.text_search, q.tsq) as rank,
         c.title_norm, c.url_norm, c.canonical_id
  from grain g
  join content_item c on c.id = g.content_item_id
  cross join q
  where q.tsq is not null
    and g.user_id = p_user_id
    and g.text_search @@ q.tsq
  order by rank desc, g.content_item_id, g.ordinal
  limit greatest(1, least(p_limit, 100));
$$;

commit;

-- ── Verify ───────────────────────────────────────────────────────────────
--   select search_grains('<user-uuid>', 'capex power constraint', 5);
