-- The optional transaction-pool login has no table rights. Its only
-- invoker-mode operation needs a bridge to the same public deletion fence.
-- No login, password or access grant is installed by this migration.
BEGIN;
CREATE OR REPLACE FUNCTION agent_gateway_private.pool_meter(
  p_user uuid, p_token uuid, p_op text, p_args jsonb, p_at timestamptz, p_limit integer, p_search_limit integer
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.agent_metered_call(p_user, p_token, p_op, p_args, p_at, p_limit, p_search_limit)
$$;
REVOKE ALL ON FUNCTION agent_gateway_private.pool_meter(uuid,uuid,text,jsonb,timestamptz,integer,integer)
  FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
