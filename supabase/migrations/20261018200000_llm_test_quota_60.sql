-- Test-call quota: 20 → 60 per rolling hour (owner decision 2026-10-18 after hitting the limit while
-- wiring up new models on the provider-first settings page). The body lives in account_erase_inner
-- once the P6-a deletion guard has wrapped it (public.llm_test_reserve is then the hold wrapper);
-- on a database without the guard it is still the public function. Replace whichever holds the body.
BEGIN;
DO $m$
DECLARE target text;
BEGIN
  IF to_regprocedure('account_erase_inner.llm_test_reserve(uuid)') IS NOT NULL THEN target := 'account_erase_inner';
  ELSIF to_regprocedure('public.llm_test_reserve(uuid)') IS NOT NULL THEN target := 'public';
  ELSE RAISE EXCEPTION 'LLM_TEST_RESERVE_MISSING'; END IF;
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION %I.llm_test_reserve(p_actor uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $b$
    DECLARE used integer;
    BEGIN
      IF p_actor IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
      PERFORM pg_advisory_xact_lock(hashtext('llm_private.test_reservation'));
      SELECT count(*) INTO used FROM llm_private.test_reservation WHERE at > clock_timestamp() - interval '1 hour';
      IF used >= 60 THEN RETURN jsonb_build_object('ok', false, 'code', 'LLM_TEST_RATE_LIMITED', 'limit', 60); END IF;
      INSERT INTO llm_private.test_reservation(actor) VALUES (p_actor);
      RETURN jsonb_build_object('ok', true, 'remaining', 59 - used, 'limit', 60);
    END $b$ $f$, target);
END $m$;
COMMIT;
