-- The cloud Brain worker reports its configured analysis model on every claim (knowledge loop
-- item 10, model switching). PA keeps the latest report per owner and uses it for new analysis
-- jobs, so a switched Brain does not hold jobs queued for a model it no longer runs. Switching the
-- model itself is an operator step on the Brain host (budget migration); PA never chooses it.
-- Service-only; no content.
BEGIN;
DO $$
BEGIN
  IF to_regnamespace('brain_machine_private') IS NULL THEN RAISE EXCEPTION 'BRAIN_MACHINE_SCHEMA_REQUIRED'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS brain_machine_private.runtime_model (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  model text NOT NULL CHECK (model IN ('deepseek-flash', 'deepseek-v4-pro')),
  reported_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE brain_machine_private.runtime_model ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brain_machine_private.runtime_model FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brain_machine_model(p_user uuid, p_action text, p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_row brain_machine_private.runtime_model;
  v_auth uuid;
  v_stored text;
BEGIN
  IF p_user IS NULL OR jsonb_typeof(coalesce(p_input, '{}'::jsonb)) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_INPUT');
  END IF;
  IF p_action = 'get' THEN
    -- A retried authorization keeps the model it was stored with, so replay stays identical even
    -- after Brain switched models in between.
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k <> 'authorization_id') THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_INPUT');
    END IF;
    IF p_input ? 'authorization_id' THEN
      BEGIN
        v_auth := (p_input->>'authorization_id')::uuid;
      EXCEPTION WHEN others THEN RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_INPUT');
      END;
      SELECT input->>'model' INTO v_stored FROM brain_machine_private.authorization_request
        WHERE user_id = p_user AND request_id = v_auth;
      IF v_stored IN ('deepseek-flash', 'deepseek-v4-pro') THEN
        RETURN jsonb_build_object('ok', true, 'model', v_stored, 'reported_at', NULL, 'reported', true, 'replay', true);
      END IF;
    END IF;
    SELECT * INTO v_row FROM brain_machine_private.runtime_model WHERE user_id = p_user;
    RETURN jsonb_build_object('ok', true, 'model', coalesce(v_row.model, 'deepseek-flash'),
      'reported_at', v_row.reported_at, 'reported', v_row.user_id IS NOT NULL);
  ELSIF p_action = 'report' THEN
    IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['model']
       OR jsonb_typeof(p_input->'model') IS DISTINCT FROM 'string'
       OR (p_input->>'model') NOT IN ('deepseek-flash', 'deepseek-v4-pro') THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_INPUT');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_NOT_FOUND');
    END IF;
    INSERT INTO brain_machine_private.runtime_model (user_id, model, reported_at)
      VALUES (p_user, p_input->>'model', now())
    ON CONFLICT (user_id) DO UPDATE SET model = EXCLUDED.model, reported_at = EXCLUDED.reported_at;
    RETURN jsonb_build_object('ok', true);
  END IF;
  RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_ACTION');
END $$;
REVOKE ALL ON FUNCTION public.brain_machine_model(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brain_machine_model(uuid, text, jsonb) TO service_role;
COMMIT;
