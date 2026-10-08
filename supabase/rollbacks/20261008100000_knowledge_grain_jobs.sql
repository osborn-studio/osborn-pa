-- Restores the previous retrieval RPCs and removes the grain job machinery. Grains already written
-- stay (revision_id is dropped with them unfiltered again).
BEGIN;
DROP TRIGGER IF EXISTS knowledge_grain_enqueue ON public.content_item;
DROP FUNCTION IF EXISTS public.knowledge_grain_jobs_claim(integer, integer, integer);
DROP FUNCTION IF EXISTS public.knowledge_grain_job_complete(uuid, uuid, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.knowledge_grain_job_fail(uuid, uuid, uuid, text);
DROP SCHEMA IF EXISTS knowledge_grain_private CASCADE;
DROP TABLE IF EXISTS public.knowledge_grain_attempt;
DROP TABLE IF EXISTS public.knowledge_grain_job;
CREATE OR REPLACE FUNCTION public.search_grains(p_user_id uuid, p_query text, p_limit int DEFAULT 10)
RETURNS TABLE (grain_id uuid, content_item_id uuid, ordinal integer, kind text, text text, quote text, rank real,
  item_title text, item_url text, canonical_id uuid)
LANGUAGE sql STABLE AS $$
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
CREATE OR REPLACE FUNCTION public.search_grains_vector(p_user_id uuid, p_embedding text, p_limit int DEFAULT 10)
RETURNS TABLE (grain_id uuid, content_item_id uuid, ordinal integer, kind text, text text, quote text, distance real,
  item_title text, item_url text, canonical_id uuid)
LANGUAGE sql STABLE AS $$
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
ALTER TABLE public.grain DROP COLUMN IF EXISTS revision_id;
COMMIT;
