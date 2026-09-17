-- Requires 20260917040000_app_state_revision.sql. Disable the application
-- receipt flag first on rollback; retain all receipts, schema and revision trigger.
BEGIN;

CREATE TABLE IF NOT EXISTS public.app_state_operation_receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key IN ('project-priority-v2', 'milestones')),
  operation_id uuid NOT NULL,
  request jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(request) = 'object'),
  outcome text NOT NULL CHECK (outcome IN ('applied', 'state_conflict')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, key, operation_id),
  CHECK ((outcome = 'applied' AND result IS NOT NULL AND pg_catalog.jsonb_typeof(result) = 'object')
    OR (outcome = 'state_conflict' AND result IS NULL))
);
ALTER TABLE public.app_state_operation_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_state_operation_receipts FROM PUBLIC, anon, authenticated, service_role;
-- No user policies or direct service-role writes. Only the definer RPC writes.

CREATE OR REPLACE FUNCTION public.app_state_receipt_immutable()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'app_state receipt is immutable' USING ERRCODE = '55000';
END;
$$;
REVOKE ALL ON FUNCTION public.app_state_receipt_immutable() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER app_state_receipt_immutable
BEFORE UPDATE ON public.app_state_operation_receipts
FOR EACH ROW EXECUTE FUNCTION public.app_state_receipt_immutable();
-- DELETE is denied by privileges, not a trigger: auth.users deletion must be
-- able to cascade. No TTL/cleanup is introduced; owners remain trusted admins.

CREATE OR REPLACE FUNCTION public.app_state_apply_operation(
  p_user_id uuid, p_key text, p_operation_id uuid,
  p_expected_revision uuid, p_create_only boolean, p_value jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_request jsonb;
  v_receipt public.app_state_operation_receipts%ROWTYPE;
  v_state public.app_state%ROWTYPE;
  v_result jsonb;
  v_outcome text;
BEGIN
  IF p_user_id IS NULL OR p_operation_id IS NULL OR p_key IS NULL
    OR p_key NOT IN ('project-priority-v2', 'milestones')
    OR p_create_only IS NULL
    OR (p_create_only AND p_expected_revision IS NOT NULL)
    OR (NOT p_create_only AND p_expected_revision IS NULL)
    OR p_value IS NULL OR p_value = 'null'::jsonb THEN
    RAISE EXCEPTION 'invalid app_state operation arguments' USING ERRCODE = '22023';
  END IF;
  v_request := pg_catalog.jsonb_build_object(
    'create_only', p_create_only, 'expected_revision', p_expected_revision, 'value', p_value);

  -- Hash collisions only serialize distinct operations. Full PK and JSONB
  -- equality below determine identity; caller hashes/timestamps are not used.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(p_user_id, p_key, p_operation_id)::text, 0));
  SELECT * INTO v_receipt FROM public.app_state_operation_receipts
    WHERE user_id = p_user_id AND key = p_key AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.request = v_request THEN
      RETURN pg_catalog.jsonb_build_object('outcome', v_receipt.outcome, 'replayed', true, 'state', v_receipt.result);
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'operation_conflict', 'replayed', false, 'state', NULL);
  END IF;

  IF p_create_only THEN
    -- Catch only the target key collision, never unrelated constraint failures.
    INSERT INTO public.app_state(user_id, key, value, updated_at)
      VALUES (p_user_id, p_key, p_value, pg_catalog.now())
      ON CONFLICT (user_id, key) DO NOTHING RETURNING * INTO v_state;
  ELSE
    UPDATE public.app_state SET value = p_value, updated_at = pg_catalog.now()
      WHERE user_id = p_user_id AND key = p_key AND state_revision = p_expected_revision
      RETURNING * INTO v_state;
  END IF;
  IF FOUND THEN
    v_outcome := 'applied';
    v_result := pg_catalog.to_jsonb(v_state);
  ELSE
    v_outcome := 'state_conflict';
    v_result := NULL;
  END IF;
  -- No exception handler: a receipt failure rolls back the state write too.
  INSERT INTO public.app_state_operation_receipts(user_id, key, operation_id, request, outcome, result)
    VALUES (p_user_id, p_key, p_operation_id, v_request, v_outcome, v_result);
  RETURN pg_catalog.jsonb_build_object('outcome', v_outcome, 'replayed', false, 'state', v_result);
END;
$$;
REVOKE ALL ON FUNCTION public.app_state_apply_operation(uuid, text, uuid, uuid, boolean, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_state_apply_operation(uuid, text, uuid, uuid, boolean, jsonb) TO service_role;
COMMIT;
