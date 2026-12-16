-- Avoid enumerating the entire timezone catalog for the gateway defaults.
-- Keep the existing capture transaction, ACLs and deletion wrapper. Patch only
-- its time predicate and fail closed on drift instead of copying the whole RPC.
BEGIN;
CREATE OR REPLACE FUNCTION agent_gateway_private.tz_valid(p_tz text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_tz IS NOT NULL AND char_length(p_tz) BETWEEN 1 AND 64
     AND CASE WHEN p_tz IN ('Asia/Shanghai', 'UTC') THEN true
              ELSE EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = p_tz) END
$$;

DO $migration$
DECLARE
  target regprocedure := 'account_erase_inner.knowledge_capture(uuid,jsonb,text)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  original text := $old$or not exists(select 1 from pg_catalog.pg_timezone_names where name=c->>'effective_timezone') then$old$;
  optimized text := $new$or (case when c->>'effective_timezone' = 'UTC' then false
              else not exists(select 1 from pg_catalog.pg_timezone_names where name=c->>'effective_timezone') end) then$new$;
BEGIN
  IF strpos(definition, optimized) > 0 THEN RETURN; END IF;
  IF cardinality(string_to_array(definition, original)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected knowledge_capture timezone validation';
  END IF;
  EXECUTE replace(definition, original, optimized);
END $migration$;
COMMIT;
