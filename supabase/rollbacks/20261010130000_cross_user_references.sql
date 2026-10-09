-- Rollback of 20261010130000_cross_user_references.sql. Drops only what that migration added (the
-- composite owner FKs, the owner-assertion triggers and function, the unique owner indexes it
-- created) and restores search_grains / search_grains_vector to their 20261008100000 bodies. The
-- pre-existing single-column FKs and owner indexes are untouched. Idempotent.
BEGIN;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conrelid::regclass AS child, conname FROM pg_constraint WHERE contype = 'f' AND conname LIKE 'xuser\_%' LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', r.child, r.conname);
  END LOOP;
  FOR r IN SELECT tgrelid::regclass AS child, tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'assert\_same\_owner\_%' LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %s', r.tgname, r.child);
  END LOOP;
END $$;
DROP FUNCTION IF EXISTS public.assert_same_owner();
DROP INDEX IF EXISTS public.uq_saved_urls_user_id;
DROP INDEX IF EXISTS public.uq_pa_source_version_user_id;
DROP INDEX IF EXISTS brain_machine_private.uq_brain_machine_job_user_id;
DROP INDEX IF EXISTS public.uq_tasks_user_id;
DROP INDEX IF EXISTS public.uq_knowledge_rule_score_user_id;

-- 20261008100000_knowledge_grain_jobs.sql bodies.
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
    and c.removed_at is null
    and g.revision_id = c.current_revision_id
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
    and c.removed_at is null
    and g.revision_id = c.current_revision_id
  order by g.embedding <=> p_embedding::vector
  limit greatest(1, least(p_limit, 100));
$$;
COMMIT;
