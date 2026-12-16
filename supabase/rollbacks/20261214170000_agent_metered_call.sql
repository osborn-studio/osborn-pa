-- Revert the application first. No business data or original gateway functions are changed.
BEGIN;
DELETE FROM account_erase_private.wrapped
  WHERE public_fn = to_regprocedure('public.agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer)');
DROP FUNCTION IF EXISTS public.agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer);
DROP FUNCTION IF EXISTS account_erase_inner.agent_metered_call(uuid,uuid,text,jsonb,timestamptz,integer,integer);
COMMIT;
