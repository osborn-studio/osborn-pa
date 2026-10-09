-- Rollback of 20261011110000_llm_usage_user: restores the 3-argument knowledge_grain_jobs_claim
-- (no per-user cap, no quota skip), removes knowledge_grain_job_defer, restores llm_usage_record
-- without user_id and drops llm_private.usage.user_id (attribution is lost). Jobs deferred with
-- error_code SPEND_LIMIT stay queued at their next_run_at; attempt rows marked SPEND_DEFERRED (unpaid
-- deferrals) then count toward the restored deployment-wide cap, which is conservative. Safe to run twice.
BEGIN;
DROP FUNCTION IF EXISTS public.knowledge_grain_job_defer(uuid, uuid, uuid, timestamptz, boolean);
DROP FUNCTION IF EXISTS public.knowledge_grain_job_defer(uuid, uuid, uuid, timestamptz);
DROP FUNCTION IF EXISTS public.knowledge_grain_jobs_claim(integer, integer, integer, integer);
DROP INDEX IF EXISTS public.knowledge_grain_attempt_user_claimed;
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
REVOKE ALL ON FUNCTION public.knowledge_grain_jobs_claim(integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_grain_jobs_claim(integer, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.llm_usage_record(p_rows jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  INSERT INTO llm_private.usage(call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms)
  SELECT call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms
  FROM jsonb_to_recordset(p_rows) AS r(call_id uuid, attempt smallint, task text, config_version bigint, provider_id text, model text,
    response_model text, ok boolean, error_class text, input_tokens integer, output_tokens integer, unit_price_input bigint,
    unit_price_output bigint, price_version integer, cost_micro_cny bigint, latency_ms integer);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'inserted', n);
END $$;
REVOKE ALL ON FUNCTION public.llm_usage_record(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.llm_usage_record(jsonb) TO service_role;
DROP INDEX IF EXISTS llm_private.usage_user_at;
ALTER TABLE llm_private.usage DROP COLUMN IF EXISTS user_id;
COMMIT;
