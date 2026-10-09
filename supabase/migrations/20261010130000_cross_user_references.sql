-- Cross-user reference constraints and double-filtered retrieval (second-user design §3.1, P0-a4).
--
-- A child row that carries user_id may only reference a parent row owned by the same user. Until
-- now several child → parent references were single-column foreign keys (grain → content_item,
-- source_asset → content_item, knowledge_action_links → saved_urls, ...) or had no foreign key at
-- all (content_item.saved_url_id, brain_machine_private.job.saved_id, grain.revision_id, ...), so a
-- row owned by B could point at A's article. RLS policies look only at the child's user_id and the
-- service role bypasses RLS, so such a row then surfaced A's title, URL and canonical id to B through
-- search_grains / search_grains_vector, which joined content_item on id alone.
--
-- This migration, in order:
--   1. Pre-check: refuses to apply (CROSS_USER_REFERENCE_PRECHECK) if any existing child row points
--      at a parent of another owner, naming every dirty pair and its row count. Run the same queries
--      read-only first (docs/operations/2026-10-10-cross-user-references.md).
--   2. Composite owner foreign keys (user_id, <ref>) REFERENCES parent(user_id, id) next to the
--      existing single-column FKs, mirroring their ON DELETE action; unique owner indexes on the
--      parents that lacked one.
--   3. Owner-assertion triggers (public.assert_same_owner, CROSS_USER_REFERENCE) for references
--      without a foreign key and for the self-reference goals.parent_goal_id (ON DELETE SET NULL
--      cannot be mirrored by a composite FK without nulling user_id).
--   4. search_grains / search_grains_vector filter content_item by p_user_id as well.
-- Idempotent. Rollback: supabase/rollbacks/20261010130000_cross_user_references.sql.
BEGIN;

CREATE TEMP TABLE xuser_pairs (
  kind text NOT NULL CHECK (kind IN ('fk', 'trigger')),
  child regclass NOT NULL, child_col text NOT NULL,
  parent regclass NOT NULL, parent_key text NOT NULL,
  on_delete text, constraint_name text, unique_index text
) ON COMMIT DROP;

INSERT INTO xuser_pairs(kind, child, child_col, parent, parent_key, on_delete, constraint_name, unique_index) VALUES
  -- Composite owner FKs (parent key is a plain id; ON DELETE mirrors the existing single-column FK).
  ('fk', 'public.grain', 'content_item_id', 'public.content_item', 'id', 'CASCADE', 'xuser_grain_content_item_fk', NULL),
  ('fk', 'public.source_asset', 'content_item_id', 'public.content_item', 'id', 'CASCADE', 'xuser_source_asset_content_item_fk', NULL),
  ('fk', 'public.pa_source_version', 'content_item_id', 'public.content_item', 'id', 'NO ACTION', 'xuser_pa_source_version_content_item_fk', NULL),
  ('fk', 'public.pa_source_link', 'content_item_id', 'public.content_item', 'id', 'NO ACTION', 'xuser_pa_source_link_content_item_fk', NULL),
  ('fk', 'public.pa_source_link', 'saved_url_id', 'public.saved_urls', 'id', 'CASCADE', 'xuser_pa_source_link_saved_url_fk', 'uq_saved_urls_user_id'),
  ('fk', 'public.pa_source_link', 'version_id', 'public.pa_source_version', 'version_id', 'NO ACTION', 'xuser_pa_source_link_version_fk', 'uq_pa_source_version_user_id'),
  ('fk', 'public.pa_source_version', 'supersedes_version_id', 'public.pa_source_version', 'version_id', 'NO ACTION', 'xuser_pa_source_version_supersedes_fk', 'uq_pa_source_version_user_id'),
  ('fk', 'public.knowledge_action_links', 'knowledge_id', 'public.saved_urls', 'id', 'CASCADE', 'xuser_knowledge_action_links_knowledge_fk', 'uq_saved_urls_user_id'),
  ('fk', 'public.knowledge_reading_outcome', 'saved_id', 'public.saved_urls', 'id', 'CASCADE', 'xuser_knowledge_reading_outcome_saved_fk', 'uq_saved_urls_user_id'),
  ('fk', 'article_personal_private.note', 'saved_id', 'public.saved_urls', 'id', 'CASCADE', 'xuser_article_personal_note_saved_fk', 'uq_saved_urls_user_id'),
  ('fk', 'brain_machine_private.authorization_request', 'job_id', 'brain_machine_private.job', 'id', 'NO ACTION', 'xuser_brain_machine_authorization_request_job_fk', 'uq_brain_machine_job_user_id'),
  ('fk', 'brain_machine_private.claim', 'job_id', 'brain_machine_private.job', 'id', 'NO ACTION', 'xuser_brain_machine_claim_job_fk', 'uq_brain_machine_job_user_id'),
  ('fk', 'brain_machine_private.feedback', 'job_id', 'brain_machine_private.job', 'id', 'NO ACTION', 'xuser_brain_machine_feedback_job_fk', 'uq_brain_machine_job_user_id'),
  ('fk', 'brain_machine_private.jev_grant', 'job_id', 'brain_machine_private.job', 'id', 'NO ACTION', 'xuser_brain_machine_jev_grant_job_fk', 'uq_brain_machine_job_user_id'),
  ('fk', 'public.goal_task_links', 'goal_id', 'public.goals', 'id', 'CASCADE', 'xuser_goal_task_links_goal_fk', NULL),
  ('fk', 'public.goal_task_links', 'task_id', 'public.tasks', 'id', 'CASCADE', 'xuser_goal_task_links_task_fk', 'uq_tasks_user_id'),
  ('fk', 'public.knowledge_job', 'extract_published_revision_id', 'public.knowledge_content_revision', 'id', 'NO ACTION', 'xuser_knowledge_job_extract_published_revision_fk', NULL),
  ('fk', 'public.knowledge_job', 'score_result_id', 'public.knowledge_rule_score', 'id', 'NO ACTION', 'xuser_knowledge_job_score_result_fk', 'uq_knowledge_rule_score_user_id'),
  -- Owner-assertion triggers: references without any FK today (a dangling id stays allowed, a
  -- foreign owner does not) and the goals self-reference with ON DELETE SET NULL.
  ('trigger', 'public.goals', 'parent_goal_id', 'public.goals', 'id', NULL, NULL, NULL),
  ('trigger', 'public.content_item', 'saved_url_id', 'public.saved_urls', 'id', NULL, NULL, NULL),
  ('trigger', 'brain_machine_private.job', 'saved_id', 'public.saved_urls', 'id', NULL, NULL, NULL),
  ('trigger', 'public.grain', 'revision_id', 'public.knowledge_content_revision', 'id', NULL, NULL, NULL),
  ('trigger', 'public.knowledge_grain_job', 'revision_id', 'public.knowledge_content_revision', 'id', NULL, NULL, NULL),
  ('trigger', 'public.knowledge_grain_attempt', 'item_id', 'public.content_item', 'id', NULL, NULL, NULL),
  ('trigger', 'public.knowledge_grain_attempt', 'revision_id', 'public.knowledge_content_revision', 'id', NULL, NULL, NULL),
  ('trigger', 'public.knowledge_legacy_import', 'saved_url_id', 'public.saved_urls', 'id', NULL, NULL, NULL),
  ('trigger', 'public.knowledge_legacy_reader_receipt', 'saved_url_id', 'public.saved_urls', 'id', NULL, NULL, NULL),
  ('trigger', 'public.knowledge_goal_receipt', 'saved_url_id', 'public.saved_urls', 'id', NULL, NULL, NULL),
  ('trigger', 'public.knowledge_reader_state', 'legacy_status_saved_id', 'public.saved_urls', 'id', NULL, NULL, NULL);

-- 1. Pre-check: production data must be free of cross-user references before any constraint is added.
DO $$
DECLARE p record; n bigint; dirty text := '';
BEGIN
  FOR p IN SELECT x.*, format('%I.%I', cn.nspname, cc.relname) AS child_name, format('%I.%I', pn.nspname, pc.relname) AS parent_name
    FROM xuser_pairs x JOIN pg_class cc ON cc.oid = x.child JOIN pg_namespace cn ON cn.oid = cc.relnamespace
    JOIN pg_class pc ON pc.oid = x.parent JOIN pg_namespace pn ON pn.oid = pc.relnamespace
    ORDER BY x.kind, cn.nspname, cc.relname, x.child_col LOOP
    EXECUTE format('SELECT count(*) FROM %s c JOIN %s p ON p.%I = c.%I WHERE c.user_id <> p.user_id',
      p.child, p.parent, p.parent_key, p.child_col) INTO n;
    IF n > 0 THEN
      dirty := dirty || format('%s%s.%s -> %s.%s: %s', CASE WHEN dirty = '' THEN '' ELSE '; ' END, p.child_name, p.child_col, p.parent_name, p.parent_key, n);
    END IF;
  END LOOP;
  IF dirty <> '' THEN
    RAISE EXCEPTION 'CROSS_USER_REFERENCE_PRECHECK' USING errcode = '23503',
      detail = 'Rows whose user_id differs from the referenced parent: ' || dirty,
      hint = 'Resolve these rows (docs/operations/2026-10-10-cross-user-references.md) before applying 20261010130000.';
  END IF;
END $$;

-- 2. Unique owner indexes on the parents that lacked one, then the composite owner FKs.
CREATE UNIQUE INDEX IF NOT EXISTS uq_saved_urls_user_id ON public.saved_urls(user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pa_source_version_user_id ON public.pa_source_version(user_id, version_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_brain_machine_job_user_id ON brain_machine_private.job(user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_user_id ON public.tasks(user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_rule_score_user_id ON public.knowledge_rule_score(user_id, id);
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT * FROM xuser_pairs WHERE kind = 'fk' ORDER BY child::text, child_col LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = p.child AND conname = p.constraint_name) THEN
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (user_id, %I) REFERENCES %s (user_id, %I) ON DELETE %s',
        p.child, p.constraint_name, p.child_col, p.parent, p.parent_key, p.on_delete);
    END IF;
  END LOOP;
END $$;

-- 3. Owner-assertion trigger. SECURITY DEFINER so the parent row is visible regardless of the
-- caller's RLS view (a hidden parent must not read as "no parent"). Arguments: parent table,
-- parent key column, child reference column.
CREATE OR REPLACE FUNCTION public.assert_same_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent regclass := TG_ARGV[0]::regclass; parent_key text := TG_ARGV[1]; child_col text := TG_ARGV[2];
  ref uuid; child_owner uuid; parent_owner uuid;
BEGIN
  EXECUTE pg_catalog.format('SELECT ($1).%I::uuid, ($1).user_id::uuid', child_col) INTO ref, child_owner USING NEW;
  IF ref IS NULL OR child_owner IS NULL THEN RETURN NEW; END IF;
  EXECUTE pg_catalog.format('SELECT p.user_id FROM %s p WHERE p.%I = $1', parent, parent_key) INTO parent_owner USING ref;
  IF parent_owner IS NOT NULL AND parent_owner <> child_owner THEN
    RAISE EXCEPTION 'CROSS_USER_REFERENCE' USING errcode = '23503',
      detail = pg_catalog.format('%s.%s.%s = %s references a row of %s owned by another user',
        TG_TABLE_SCHEMA, TG_TABLE_NAME, child_col, ref, parent);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.assert_same_owner() FROM PUBLIC, anon, authenticated, service_role;
DO $$
DECLARE p record; tg text;
BEGIN
  -- The parent is passed schema-qualified: the trigger function runs with an empty search_path.
  FOR p IN SELECT x.*, format('%I.%I', pn.nspname, pc.relname) AS parent_name
    FROM xuser_pairs x JOIN pg_class pc ON pc.oid = x.parent JOIN pg_namespace pn ON pn.oid = pc.relnamespace
    WHERE x.kind = 'trigger' ORDER BY x.child::text, x.child_col LOOP
    tg := 'assert_same_owner_' || p.child_col;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %s', tg, p.child);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF %I, user_id ON %s FOR EACH ROW EXECUTE FUNCTION public.assert_same_owner(%L, %L, %L)',
      tg, p.child_col, p.child, p.parent_name, p.parent_key, p.child_col);
  END LOOP;
END $$;

-- 4. Grain retrieval: content_item is filtered by the owner too (same signatures and result shapes
-- as 20261008100000; still only grains of the current revision of a non-removed article).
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
  join content_item c on c.id = g.content_item_id and c.user_id = p_user_id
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
  join content_item c on c.id = g.content_item_id and c.user_id = p_user_id
  where g.user_id = p_user_id
    and g.embedding is not null
    and c.removed_at is null
    and g.revision_id = c.current_revision_id
  order by g.embedding <=> p_embedding::vector
  limit greatest(1, least(p_limit, 100));
$$;
COMMIT;
