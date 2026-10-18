-- Daily reading-loop health for the PA-side stall alert (same cron as brain_machine_health).
-- Service-only; a day, timestamps, a status word, a count and two booleans (policy paused, account
-- clearing) that the scheduler itself skips on — never plan contents or article data.
-- The daily cron fails closed on dependency outages (the deletion ledger above all) and leaves no
-- trace but a missing brain_reading_private.daily_run row, which is what this exposes.
-- Idempotent: once the P6-a deletion-hold wrapper pair exists the whole block is a no-op (a plain
-- CREATE OR REPLACE would overwrite the wrapper with the implementation on a re-run).
BEGIN;
DO $m$
BEGIN
  IF to_regclass('brain_reading_private.daily_run') IS NULL THEN
    RAISE EXCEPTION 'BRAIN_DAILY_HEALTH_SCHEMA_REQUIRED';
  END IF;
  IF to_regprocedure('account_erase_private.wrap(regprocedure,text,regclass)') IS NULL THEN
    RAISE EXCEPTION 'BRAIN_DAILY_HEALTH_DELETION_GUARD_REQUIRED';
  END IF;
  IF to_regprocedure('account_erase_inner.brain_daily_health(uuid)') IS NOT NULL THEN
    RAISE NOTICE 'brain_daily_health already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.brain_daily_health(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'BRAIN_DAILY_HEALTH_UNWRAPPED_FUNCTION_PRESENT';
  END IF;

  EXECUTE $f$
    CREATE FUNCTION public.brain_daily_health(p_user uuid)
    RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $b$
    DECLARE
      last_day date; last_at timestamptz; last_status text; recent bigint; policy_on boolean; is_clearing boolean;
    BEGIN
      IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
      -- Latest attempt across epochs and runtime generations: the newest row wins, whatever its status.
      SELECT r.day, r.updated_at, r.status INTO last_day, last_at, last_status
        FROM brain_reading_private.daily_run r
       WHERE r.user_id = p_user
       ORDER BY r.updated_at DESC, r.day DESC
       LIMIT 1;
      SELECT count(*) INTO recent FROM brain_reading_private.daily_run r
       WHERE r.user_id = p_user AND r.updated_at >= clock_timestamp() - interval '7 days';
      -- The scheduler skips a paused policy or a clearing account; neither is an outage.
      SELECT p.enabled INTO policy_on FROM brain_reading_private.policy p LIMIT 1;
      SELECT (a.clearing IS NOT NULL) INTO is_clearing FROM brain_reading_private.account a WHERE a.user_id = p_user;
      RETURN jsonb_build_object('last_run_day', last_day, 'last_run_at', last_at, 'last_status', last_status,
        'runs_7d', recent, 'policy_enabled', coalesce(policy_on, false), 'clearing', coalesce(is_clearing, false),
        'checked_at', clock_timestamp());
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.brain_daily_health(uuid) FROM PUBLIC, anon, authenticated';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.brain_daily_health(uuid) TO service_role';
  -- Deletion hold (P6-a): every service function taking a user is moved behind the generic wrapper.
  PERFORM account_erase_private.wrap('public.brain_daily_health(uuid)'::regprocedure, 'user', NULL);
END $m$;
COMMIT;
