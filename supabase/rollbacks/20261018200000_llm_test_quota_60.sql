BEGIN;
DO $m$
DECLARE target text;
BEGIN
  IF to_regprocedure('account_erase_inner.llm_test_reserve(uuid)') IS NOT NULL THEN target := 'account_erase_inner'; ELSE target := 'public'; END IF;
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION %I.llm_test_reserve(p_actor uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' SET lock_timeout='2s' AS $b$
    DECLARE used integer;
    BEGIN
      IF p_actor IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
      PERFORM pg_advisory_xact_lock(hashtext('llm_private.test_reservation'));
      SELECT count(*) INTO used FROM llm_private.test_reservation WHERE at > clock_timestamp() - interval '1 hour';
      IF used >= 20 THEN RETURN jsonb_build_object('ok', false, 'code', 'LLM_TEST_RATE_LIMITED'); END IF;
      INSERT INTO llm_private.test_reservation(actor) VALUES (p_actor);
      RETURN jsonb_build_object('ok', true, 'remaining', 19 - used);
    END $b$ $f$, target);
END $m$;
COMMIT;
