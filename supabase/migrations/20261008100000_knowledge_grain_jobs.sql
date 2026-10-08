-- Knowledge loop item 7 (PR A): fact grains + embeddings for every canonical article.
-- One job per article, enqueued when the article gets (or changes) its current revision; drained by
-- the cron worker /api/knowledge-grain-worker. Grains are stamped with their source revision and
-- retrieval only returns grains of the current revision of a non-removed article.
-- Lock order everywhere: content_item, then knowledge_grain_job. Claims lock jobs only.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.grain ADD COLUMN IF NOT EXISTS revision_id uuid;

CREATE TABLE IF NOT EXISTS public.knowledge_grain_job (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'leased', 'done', 'skipped', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  lease_token uuid,
  lease_until timestamptz,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[A-Z0-9_]{2,64}$'),
  grains integer CHECK (grains IS NULL OR grains BETWEEN 0 AND 24),
  enqueued_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_id),
  FOREIGN KEY (user_id, item_id) REFERENCES public.content_item(user_id, id) ON DELETE CASCADE,
  CHECK ((state = 'leased') = (lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS knowledge_grain_job_due ON public.knowledge_grain_job(next_run_at, item_id) WHERE state IN ('queued', 'leased');
ALTER TABLE public.knowledge_grain_job ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.knowledge_grain_job FROM PUBLIC, anon, authenticated, service_role;

-- Append-only: one row per claim (every paid attempt). The daily cap counts these, so retries count.
CREATE TABLE IF NOT EXISTS public.knowledge_grain_attempt (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  lease_token uuid NOT NULL UNIQUE,
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text CHECK (outcome IN ('done', 'skipped', 'retry', 'failed')),
  error_code text CHECK (error_code IS NULL OR error_code ~ '^[A-Z0-9_]{2,64}$'),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS knowledge_grain_attempt_claimed ON public.knowledge_grain_attempt(claimed_at);
ALTER TABLE public.knowledge_grain_attempt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.knowledge_grain_attempt FROM PUBLIC, anon, authenticated, service_role;

CREATE SCHEMA IF NOT EXISTS knowledge_grain_private;
REVOKE ALL ON SCHEMA knowledge_grain_private FROM PUBLIC, anon, authenticated, service_role;

-- A new or changed current revision (re)queues the article with a fresh attempt budget; the old
-- lease is invalidated (its completion then fails the lease check). Removal leaves the job alone:
-- claims and completions refuse removed articles, and retrieval hides their grains. Restoring an
-- article requeues a job that failed only because the article was removed; a done job stays done.
CREATE OR REPLACE FUNCTION knowledge_grain_private.enqueue()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.current_revision_id IS NULL OR NEW.removed_at IS NOT NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND OLD.current_revision_id IS NOT DISTINCT FROM NEW.current_revision_id
     AND OLD.removed_at IS NOT DISTINCT FROM NEW.removed_at THEN RETURN NULL; END IF;
  INSERT INTO public.knowledge_grain_job AS j (user_id, item_id, revision_id)
    VALUES (NEW.user_id, NEW.id, NEW.current_revision_id)
  ON CONFLICT (user_id, item_id) DO UPDATE
    SET revision_id = EXCLUDED.revision_id, state = 'queued', attempts = 0, lease_token = NULL, lease_until = NULL,
        next_run_at = now(), error_code = NULL, grains = NULL, enqueued_at = now(), updated_at = now()
    WHERE j.revision_id IS DISTINCT FROM EXCLUDED.revision_id
       OR (j.state = 'failed' AND j.error_code = 'GRAIN_TARGET_UNAVAILABLE');
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION knowledge_grain_private.enqueue() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS knowledge_grain_enqueue ON public.content_item;
CREATE TRIGGER knowledge_grain_enqueue AFTER INSERT OR UPDATE OF current_revision_id, removed_at ON public.content_item
  FOR EACH ROW EXECUTE FUNCTION knowledge_grain_private.enqueue();

-- Backfill: every existing article with a body, once.
INSERT INTO public.knowledge_grain_job (user_id, item_id, revision_id)
  SELECT i.user_id, i.id, i.current_revision_id FROM public.content_item i
  WHERE i.current_revision_id IS NOT NULL AND i.removed_at IS NULL
ON CONFLICT (user_id, item_id) DO NOTHING;

-- Claim due jobs within a deployment-wide daily attempt cap (UTC day). Serialized so concurrent
-- workers cannot both pass the cap. Returns the title and the first 8000 characters of the body.
CREATE OR REPLACE FUNCTION public.knowledge_grain_jobs_claim(p_limit integer, p_lease_seconds integer, p_daily_cap integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $$
DECLARE
  v_limit integer := least(10, greatest(1, coalesce(p_limit, 1)));
  v_lease integer := least(300, greatest(10, coalesce(p_lease_seconds, 60)));
  v_cap integer := least(5000, greatest(0, coalesce(p_daily_cap, 0)));
  v_used integer;
  v_job public.knowledge_grain_job;
  v_item public.content_item;
  v_body text;
  v_title text;
  v_token uuid;
  v_out jsonb := '[]';
  v_claimed integer := 0;
  v_discarded integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-grain-claim', 0));
  SELECT count(*) INTO v_used FROM public.knowledge_grain_attempt WHERE claimed_at >= date_trunc('day', clock_timestamp());
  FOR v_job IN
    SELECT * FROM public.knowledge_grain_job
    WHERE (state = 'queued' AND next_run_at <= clock_timestamp()) OR (state = 'leased' AND lease_until <= clock_timestamp())
    -- Scan past discarded candidates (bounded) so they cannot hide valid due jobs.
    ORDER BY next_run_at, item_id LIMIT v_limit + 100 FOR UPDATE SKIP LOCKED
  LOOP
    EXIT WHEN v_used >= v_cap OR v_claimed >= v_limit;
    SELECT * INTO v_item FROM public.content_item WHERE user_id = v_job.user_id AND id = v_job.item_id;
    IF NOT FOUND OR v_item.removed_at IS NOT NULL OR v_item.current_revision_id IS NULL THEN
      UPDATE public.knowledge_grain_job SET state = 'failed', lease_token = NULL, lease_until = NULL,
        error_code = 'GRAIN_TARGET_UNAVAILABLE', updated_at = now() WHERE user_id = v_job.user_id AND item_id = v_job.item_id;
      v_discarded := v_discarded + 1;
      CONTINUE;
    END IF;
    IF v_item.current_revision_id <> v_job.revision_id THEN
      -- Missed transition (should not happen with the trigger): retarget with a fresh budget.
      v_job.revision_id := v_item.current_revision_id; v_job.attempts := 0;
      UPDATE public.knowledge_grain_job SET revision_id = v_job.revision_id, attempts = 0, updated_at = now()
        WHERE user_id = v_job.user_id AND item_id = v_job.item_id;
    END IF;
    IF v_job.attempts >= 5 THEN
      UPDATE public.knowledge_grain_job SET state = 'failed', lease_token = NULL, lease_until = NULL,
        error_code = 'GRAIN_ATTEMPTS_EXHAUSTED', updated_at = now() WHERE user_id = v_job.user_id AND item_id = v_job.item_id;
      v_discarded := v_discarded + 1;
      CONTINUE;
    END IF;
    SELECT left(r.body_text, 8000) INTO v_body FROM public.knowledge_content_revision r
      WHERE r.user_id = v_item.user_id AND r.item_id = v_item.id AND r.id = v_job.revision_id;
    v_title := coalesce((SELECT s.title FROM public.saved_urls s WHERE s.user_id = v_item.user_id AND s.id = v_item.saved_url_id), v_item.title_norm);
    v_token := gen_random_uuid();
    UPDATE public.knowledge_grain_job SET state = 'leased', attempts = attempts + 1, lease_token = v_token,
      lease_until = clock_timestamp() + make_interval(secs => v_lease), error_code = NULL, updated_at = now()
      WHERE user_id = v_job.user_id AND item_id = v_job.item_id;
    INSERT INTO public.knowledge_grain_attempt (user_id, item_id, revision_id, lease_token)
      VALUES (v_job.user_id, v_job.item_id, v_job.revision_id, v_token);
    v_used := v_used + 1;
    v_claimed := v_claimed + 1;
    v_out := v_out || jsonb_build_array(jsonb_build_object('user_id', v_job.user_id, 'item_id', v_job.item_id,
      'revision_id', v_job.revision_id, 'lease_token', v_token, 'title', coalesce(v_title, ''), 'body', coalesce(v_body, '')));
  END LOOP;
  RETURN jsonb_build_object('jobs', v_out, 'discarded', v_discarded, 'used_today', v_used, 'cap', v_cap);
END $$;

-- Locks item then job and checks the lease, expiry, removal and current revision.
CREATE OR REPLACE FUNCTION knowledge_grain_private.lock_lease(p_user uuid, p_item uuid, p_token uuid)
RETURNS public.knowledge_grain_job LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_item public.content_item; v_job public.knowledge_grain_job;
BEGIN
  SELECT * INTO v_item FROM public.content_item WHERE user_id = p_user AND id = p_item FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v_job FROM public.knowledge_grain_job WHERE user_id = p_user AND item_id = p_item FOR UPDATE;
  IF NOT FOUND OR v_job.state <> 'leased' OR v_job.lease_token IS DISTINCT FROM p_token OR v_job.lease_until <= clock_timestamp()
     OR v_item.removed_at IS NOT NULL OR v_item.current_revision_id IS DISTINCT FROM v_job.revision_id THEN
    RETURN NULL;
  END IF;
  RETURN v_job;
END $$;
REVOKE ALL ON FUNCTION knowledge_grain_private.lock_lease(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Replace the article's grains with the validated set (outcome 'done', 1-24 grains, each with a
-- 1024-dimensional embedding) or record 'skipped' (no grains: body too short).
CREATE OR REPLACE FUNCTION public.knowledge_grain_job_complete(p_user uuid, p_item uuid, p_token uuid, p_outcome text, p_grains jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_job public.knowledge_grain_job; v_n integer; v_workspace uuid;
BEGIN
  IF p_user IS NULL OR p_item IS NULL OR p_token IS NULL OR p_outcome NOT IN ('done', 'skipped') OR jsonb_typeof(p_grains) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'GRAIN_INVALID_INPUT' USING ERRCODE = '22023'; END IF;
  v_n := jsonb_array_length(p_grains);
  IF (p_outcome = 'done' AND v_n NOT BETWEEN 1 AND 24) OR (p_outcome = 'skipped' AND v_n <> 0) THEN
    RAISE EXCEPTION 'GRAIN_INVALID_INPUT' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_grains) e WHERE jsonb_typeof(e) <> 'object'
      OR NOT (e ?& ARRAY['kind', 'text', 'embedding'])
      OR EXISTS (SELECT 1 FROM jsonb_object_keys(e) k WHERE k NOT IN ('kind', 'text', 'quote', 'embedding'))
      OR (e->>'kind') NOT IN ('claim', 'data', 'quote', 'conclusion', 'context')
      OR jsonb_typeof(e->'text') <> 'string' OR length(btrim(e->>'text')) NOT BETWEEN 1 AND 600
      OR (e ? 'quote' AND e->'quote' <> 'null'::jsonb AND (jsonb_typeof(e->'quote') <> 'string' OR length(e->>'quote') > 600))
      OR jsonb_typeof(e->'embedding') <> 'array' OR jsonb_array_length(e->'embedding') <> 1024
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(e->'embedding') x WHERE jsonb_typeof(x) <> 'number')) THEN
    RAISE EXCEPTION 'GRAIN_INVALID_INPUT' USING ERRCODE = '22023'; END IF;
  v_job := knowledge_grain_private.lock_lease(p_user, p_item, p_token);
  IF v_job.user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'GRAIN_LEASE_LOST'); END IF;
  SELECT workspace_id INTO v_workspace FROM public.content_item WHERE user_id = p_user AND id = p_item;
  DELETE FROM public.grain WHERE user_id = p_user AND content_item_id = p_item;
  INSERT INTO public.grain (content_item_id, user_id, workspace_id, revision_id, ordinal, kind, text, quote, embedding)
    SELECT p_item, p_user, v_workspace, v_job.revision_id, (e.ord - 1)::integer, e.value->>'kind', btrim(e.value->>'text'),
      nullif(e.value->>'quote', ''), (e.value->'embedding')::text::public.vector
    FROM jsonb_array_elements(p_grains) WITH ORDINALITY AS e(value, ord);
  UPDATE public.knowledge_grain_job SET state = p_outcome, grains = v_n, lease_token = NULL, lease_until = NULL,
    error_code = NULL, updated_at = now() WHERE user_id = p_user AND item_id = p_item;
  UPDATE public.knowledge_grain_attempt SET outcome = p_outcome, finished_at = clock_timestamp() WHERE lease_token = p_token;
  RETURN jsonb_build_object('ok', true, 'state', p_outcome, 'grains', v_n);
END $$;

-- Back off and retry (5, 30, 120, 480 minutes); the fifth failed attempt is final.
CREATE OR REPLACE FUNCTION public.knowledge_grain_job_fail(p_user uuid, p_item uuid, p_token uuid, p_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_job public.knowledge_grain_job; v_final boolean;
BEGIN
  IF p_user IS NULL OR p_item IS NULL OR p_token IS NULL OR p_code IS NULL OR p_code !~ '^[A-Z0-9_]{2,64}$' THEN
    RAISE EXCEPTION 'GRAIN_INVALID_INPUT' USING ERRCODE = '22023'; END IF;
  v_job := knowledge_grain_private.lock_lease(p_user, p_item, p_token);
  IF v_job.user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'GRAIN_LEASE_LOST'); END IF;
  v_final := v_job.attempts >= 5;
  UPDATE public.knowledge_grain_job SET state = CASE WHEN v_final THEN 'failed' ELSE 'queued' END,
    next_run_at = now() + make_interval(mins => (ARRAY[5, 30, 120, 480, 480])[greatest(1, v_job.attempts)]),
    lease_token = NULL, lease_until = NULL, error_code = p_code, updated_at = now()
    WHERE user_id = p_user AND item_id = p_item;
  UPDATE public.knowledge_grain_attempt SET outcome = CASE WHEN v_final THEN 'failed' ELSE 'retry' END,
    error_code = p_code, finished_at = clock_timestamp() WHERE lease_token = p_token;
  RETURN jsonb_build_object('ok', true, 'state', CASE WHEN v_final THEN 'failed' ELSE 'queued' END);
END $$;

REVOKE ALL ON FUNCTION public.knowledge_grain_jobs_claim(integer, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.knowledge_grain_job_complete(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.knowledge_grain_job_fail(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_grain_jobs_claim(integer, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_grain_job_complete(uuid, uuid, uuid, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_grain_job_fail(uuid, uuid, uuid, text) TO service_role;

-- Retrieval: only grains of the current revision of a non-removed article.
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
