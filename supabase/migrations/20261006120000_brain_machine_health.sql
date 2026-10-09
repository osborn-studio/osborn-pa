-- Cloud Brain queue health for the PA-side stall alert. Service-only; counts and timestamps only,
-- never article text, titles or results.
BEGIN;
DO $$
BEGIN
  IF to_regclass('brain_machine_private.job') IS NULL OR to_regclass('brain_machine_private.result') IS NULL
    OR to_regclass('brain_machine_private.execution') IS NULL THEN
    RAISE EXCEPTION 'BRAIN_HEALTH_SCHEMA_REQUIRED';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.brain_machine_health(p_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  waiting bigint; oldest timestamptz; first_expiry timestamptz; activity timestamptz;
BEGIN
  IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
  -- Work the cloud runtime could still pick up: authorized, not revoked, not yet expired.
  SELECT count(*), min(j.authorized_at), min(j.expires_at) INTO waiting, oldest, first_expiry
    FROM brain_machine_private.job j
   WHERE j.user_id = p_user AND j.state IN ('pending','claimed') AND j.revoked_at IS NULL
     AND j.expires_at > clock_timestamp();
  -- Any sign of runtime progress: a claim, an execution start or a published result.
  SELECT greatest(
      (SELECT max(j.claimed_at) FROM brain_machine_private.job j WHERE j.user_id = p_user),
      (SELECT max(e.started_at) FROM brain_machine_private.execution e
         JOIN brain_machine_private.job j ON j.id = e.job_id WHERE j.user_id = p_user),
      (SELECT max(r.created_at) FROM brain_machine_private.result r
         JOIN brain_machine_private.job j ON j.id = r.job_id WHERE j.user_id = p_user))
    INTO activity;
  RETURN jsonb_build_object('waiting', waiting, 'oldest_waiting_at', oldest, 'first_expiry_at', first_expiry,
    'last_activity_at', activity, 'checked_at', clock_timestamp());
END $$;
REVOKE ALL ON FUNCTION public.brain_machine_health(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brain_machine_health(uuid) TO service_role;
COMMIT;
