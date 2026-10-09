-- P0-d: per-user spend admission wired into every paid model call (second-user design
-- docs/superpowers/specs/2026-10-09-second-user-design.md §3.5 / I8). Database side:
--   * llm_private.usage.user_id      — nullable tenant on every usage row; llm_usage_record accepts
--                                      an optional user_id per row (old callers keep working).
--   * knowledge_grain_jobs_claim     — gains p_user_daily_cap (DEFAULT NULL = no per-user cap),
--                                      claims round-robin across users (within a batch by turn,
--                                      across calls by least recently claimed user), and skips users
--                                      whose llm_text or embedding quota is exhausted or missing
--                                      (spend_status). The 3-argument call still works through the
--                                      default; the old 3-argument overload is dropped so PostgREST
--                                      resolution stays unambiguous.
--   * knowledge_grain_job_defer      — a quota refusal returns the leased job to `queued` at
--                                      p_until (default: next UTC day) and gives the article its
--                                      retry back (attempts decremented). p_paid=false (refused
--                                      before any paid call) also removes the claim's attempt ledger
--                                      row; p_paid=true (extraction paid, embedding refused) keeps it
--                                      as a 'retry' so the daily caps still count the paid call.
--   * pre-deploy checks              — every user holding a feature_grant has llm_text and
--                                      embedding limit rows, and every enabled model a task uses
--                                      has prices (spec §3.5: no safe bound → refuse); otherwise
--                                      the migration refuses so nobody is silently cut off.
-- Idempotent (safe to apply twice); rollback in supabase/rollbacks/20261011110000_llm_usage_user.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regclass('llm_private.usage') IS NULL THEN RAISE EXCEPTION 'LLM_USAGE_USER_SCHEMA_REQUIRED: llm_private.usage'; END IF;
  IF to_regclass('public.knowledge_grain_job') IS NULL THEN RAISE EXCEPTION 'LLM_USAGE_USER_SCHEMA_REQUIRED: knowledge_grain_job'; END IF;
  IF to_regprocedure('public.spend_status(uuid, text)') IS NULL THEN RAISE EXCEPTION 'LLM_USAGE_USER_SCHEMA_REQUIRED: spend_status'; END IF;
  -- Pre-deploy gate (§3.5): a granted user without both text and embedding limits would be refused
  -- everywhere after this deploy. Seed the rows (admin_set_spend_limit) first.
  IF to_regclass('public.feature_grant') IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.feature_grant g
    WHERE NOT EXISTS (SELECT 1 FROM public.user_spend_limit l WHERE l.user_id = g.user_id AND l.meter = 'llm_text')
       OR NOT EXISTS (SELECT 1 FROM public.user_spend_limit l WHERE l.user_id = g.user_id AND l.meter = 'embedding')) THEN
    RAISE EXCEPTION 'SPEND_LIMIT_ROWS_REQUIRED: every user with a feature_grant needs llm_text and embedding limits before P0-d';
  END IF;
  -- Pre-deploy gate (§3.5 "no safe upper bound → refuse"): the current LLM configuration must price
  -- every enabled model a task can use, or every text call would be refused SPEND_BOUND_UNAVAILABLE
  -- after this deploy. Set the prices in /settings/llm first.
  IF EXISTS (
    SELECT 1 FROM (SELECT config FROM llm_private.config_version ORDER BY id DESC LIMIT 1) c
    CROSS JOIN LATERAL jsonb_each(c.config -> 'tasks') t
    CROSS JOIN LATERAL jsonb_array_elements_text(t.value -> 'models') m(id)
    WHERE (c.config -> 'models' -> m.id ->> 'enabled')::boolean
      AND (jsonb_typeof(c.config -> 'models' -> m.id -> 'price' -> 'input') IS DISTINCT FROM 'number'
        OR jsonb_typeof(c.config -> 'models' -> m.id -> 'price' -> 'output') IS DISTINCT FROM 'number')) THEN
    RAISE EXCEPTION 'LLM_MODEL_PRICES_REQUIRED: every enabled model used by a task needs price.input and price.output before P0-d';
  END IF;
END $$;

-- ── Usage attribution ──────────────────────────────────────────────────────────────────────────
ALTER TABLE llm_private.usage ADD COLUMN IF NOT EXISTS user_id uuid;
CREATE INDEX IF NOT EXISTS usage_user_at ON llm_private.usage(user_id, at DESC) WHERE user_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.llm_usage_record(p_rows jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  INSERT INTO llm_private.usage(call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms, user_id)
  SELECT call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms, user_id
  FROM jsonb_to_recordset(p_rows) AS r(call_id uuid, attempt smallint, task text, config_version bigint, provider_id text, model text,
    response_model text, ok boolean, error_class text, input_tokens integer, output_tokens integer, unit_price_input bigint,
    unit_price_output bigint, price_version integer, cost_micro_cny bigint, latency_ms integer, user_id uuid);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'inserted', n);
END $$;
REVOKE ALL ON FUNCTION public.llm_usage_record(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.llm_usage_record(jsonb) TO service_role;

-- ── Grain claims: per-user daily cap, round-robin, quota-aware ─────────────────────────────────
CREATE INDEX IF NOT EXISTS knowledge_grain_attempt_user_claimed ON public.knowledge_grain_attempt(user_id, claimed_at DESC);
DROP FUNCTION IF EXISTS public.knowledge_grain_jobs_claim(integer, integer, integer);
CREATE OR REPLACE FUNCTION public.knowledge_grain_jobs_claim(p_limit integer, p_lease_seconds integer, p_daily_cap integer, p_user_daily_cap integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $$
DECLARE
  v_limit integer := least(10, greatest(1, coalesce(p_limit, 1)));
  v_lease integer := least(300, greatest(10, coalesce(p_lease_seconds, 60)));
  v_cap integer := least(5000, greatest(0, coalesce(p_daily_cap, 0)));
  v_user_cap integer := CASE WHEN p_user_daily_cap IS NULL THEN NULL ELSE least(5000, greatest(0, p_user_daily_cap)) END;
  v_day timestamptz := date_trunc('day', clock_timestamp());
  v_used integer;
  v_cand record;
  v_job public.knowledge_grain_job;
  v_item public.content_item;
  v_body text;
  v_title text;
  v_token uuid;
  v_out jsonb := '[]';
  v_claimed integer := 0;
  v_discarded integer := 0;
  v_user_used jsonb := '{}';   -- user_id → attempts claimed today
  v_users uuid[] := '{}';      -- users with due work, under their cap, with quota on both meters
  v_skipped_users integer := 0;
  v_u_used integer;
  v_ok boolean;
  v_status jsonb;
  v_meter text;
  v_key text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-grain-claim', 0));
  SELECT count(*) INTO v_used FROM public.knowledge_grain_attempt WHERE claimed_at >= v_day;
  -- Eligibility pass over the users with due work: a user at the per-user cap, or whose llm_text or
  -- embedding quota is exhausted or missing (§3.5), is skipped whole. Doing this before the candidate
  -- window means blocked users can never crowd eligible ones out of it.
  FOR v_cand IN
    SELECT DISTINCT user_id FROM public.knowledge_grain_job
    WHERE (state = 'queued' AND next_run_at <= clock_timestamp()) OR (state = 'leased' AND lease_until <= clock_timestamp())
  LOOP
    v_key := v_cand.user_id::text;
    IF v_user_cap IS NOT NULL THEN
      SELECT count(*) INTO v_u_used FROM public.knowledge_grain_attempt WHERE user_id = v_cand.user_id AND claimed_at >= v_day;
      v_user_used := v_user_used || jsonb_build_object(v_key, v_u_used);
      IF v_u_used >= v_user_cap THEN CONTINUE; END IF;
    END IF;
    v_ok := true;
    FOREACH v_meter IN ARRAY ARRAY['llm_text', 'embedding'] LOOP
      v_status := public.spend_status(v_cand.user_id, v_meter);
      IF (v_status ->> 'ok')::boolean IS DISTINCT FROM true OR coalesce((v_status ->> 'remaining')::bigint, 0) <= 0 THEN v_ok := false; END IF;
    END LOOP;
    IF NOT v_ok THEN v_skipped_users := v_skipped_users + 1; CONTINUE; END IF;
    v_users := v_users || v_cand.user_id;
  END LOOP;
  -- Round-robin among eligible users: each user's earliest due job first, then everyone's second, and
  -- so on; users are ordered by their most recent claim (least recently served first) so fairness
  -- also holds across a worker's incremental one-slot claims. Rows are locked one at a time below
  -- (a locking clause cannot sit on the window query).
  FOR v_cand IN
    SELECT j.user_id, j.item_id FROM (
      SELECT g.user_id, g.item_id, g.next_run_at,
             row_number() OVER (PARTITION BY g.user_id ORDER BY g.next_run_at, g.item_id) AS turn,
             (SELECT max(a.claimed_at) FROM public.knowledge_grain_attempt a WHERE a.user_id = g.user_id) AS last_claim
      FROM public.knowledge_grain_job g
      WHERE g.user_id = ANY (v_users)
        AND ((g.state = 'queued' AND g.next_run_at <= clock_timestamp()) OR (g.state = 'leased' AND g.lease_until <= clock_timestamp()))
    ) j
    -- Scan past discarded candidates (bounded) so they cannot hide valid due jobs.
    ORDER BY j.turn, j.last_claim NULLS FIRST, j.next_run_at, j.item_id LIMIT v_limit + 100
  LOOP
    EXIT WHEN v_used >= v_cap OR v_claimed >= v_limit;
    v_key := v_cand.user_id::text;
    IF v_user_cap IS NOT NULL AND (v_user_used ->> v_key)::integer >= v_user_cap THEN CONTINUE; END IF;
    SELECT * INTO v_job FROM public.knowledge_grain_job
      WHERE user_id = v_cand.user_id AND item_id = v_cand.item_id
        AND ((state = 'queued' AND next_run_at <= clock_timestamp()) OR (state = 'leased' AND lease_until <= clock_timestamp()))
      FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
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
    IF v_user_cap IS NOT NULL THEN
      v_user_used := v_user_used || jsonb_build_object(v_key, (v_user_used ->> v_key)::integer + 1);
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('user_id', v_job.user_id, 'item_id', v_job.item_id,
      'revision_id', v_job.revision_id, 'lease_token', v_token, 'title', coalesce(v_title, ''), 'body', coalesce(v_body, '')));
  END LOOP;
  RETURN jsonb_build_object('jobs', v_out, 'discarded', v_discarded, 'used_today', v_used, 'cap', v_cap,
                            'user_cap', v_user_cap, 'skipped_users', v_skipped_users);
END $$;
REVOKE ALL ON FUNCTION public.knowledge_grain_jobs_claim(integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_grain_jobs_claim(integer, integer, integer, integer) TO service_role;

-- ── Defer on quota: back to queued at the window reset, attempt uncounted ──────────────────────
DROP FUNCTION IF EXISTS public.knowledge_grain_job_defer(uuid, uuid, uuid, timestamptz);
CREATE OR REPLACE FUNCTION public.knowledge_grain_job_defer(p_user uuid, p_item uuid, p_token uuid, p_until timestamptz DEFAULT NULL, p_paid boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $$
DECLARE v_job public.knowledge_grain_job; v_until timestamptz; v_attempts integer;
BEGIN
  IF p_user IS NULL OR p_item IS NULL OR p_token IS NULL THEN
    RAISE EXCEPTION 'GRAIN_INVALID_INPUT' USING ERRCODE = '22023'; END IF;
  -- Default: the next UTC day (a 'day' spend window resets there); never earlier than now.
  v_until := greatest(coalesce(p_until, date_trunc('day', clock_timestamp()) + interval '1 day'), clock_timestamp());
  v_job := knowledge_grain_private.lock_lease(p_user, p_item, p_token);
  IF v_job.user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'GRAIN_LEASE_LOST'); END IF;
  v_attempts := greatest(v_job.attempts - 1, 0);
  UPDATE public.knowledge_grain_job SET state = 'queued', attempts = v_attempts, lease_token = NULL, lease_until = NULL,
    next_run_at = v_until, error_code = 'SPEND_LIMIT', updated_at = now()
    WHERE user_id = p_user AND item_id = p_item;
  IF coalesce(p_paid, false) THEN
    -- Extraction was paid: the claim stays in the daily-cap ledger as a retry.
    UPDATE public.knowledge_grain_attempt SET outcome = 'retry', error_code = 'SPEND_LIMIT', finished_at = clock_timestamp() WHERE lease_token = p_token;
  ELSE
    -- Nothing was paid: it must not count against the deployment or per-user daily caps.
    DELETE FROM public.knowledge_grain_attempt WHERE lease_token = p_token;
  END IF;
  RETURN jsonb_build_object('ok', true, 'state', 'queued', 'attempts', v_attempts, 'next_run_at', v_until, 'paid', coalesce(p_paid, false));
END $$;
REVOKE ALL ON FUNCTION public.knowledge_grain_job_defer(uuid, uuid, uuid, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_grain_job_defer(uuid, uuid, uuid, timestamptz, boolean) TO service_role;
COMMIT;
