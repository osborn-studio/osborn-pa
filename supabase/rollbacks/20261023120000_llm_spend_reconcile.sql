BEGIN;
DELETE FROM account_erase_private.wrapped w WHERE w.public_fn = to_regprocedure('public.llm_spend_reconcile(uuid)');
DROP FUNCTION IF EXISTS public.llm_spend_reconcile(uuid);
DROP FUNCTION IF EXISTS account_erase_inner.llm_spend_reconcile(uuid);
DROP FUNCTION IF EXISTS public.llm_spend_reconcile_users();
DROP FUNCTION IF EXISTS llm_private.llm_reconcile_scan(uuid, uuid);
DROP INDEX IF EXISTS llm_private.usage_call;
-- Original retention (20260929120000_llm_config.sql): CREATE OR REPLACE keeps the owner and grants.
CREATE OR REPLACE FUNCTION public.llm_usage_retention() RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE u integer; r integer;
BEGIN
  DELETE FROM llm_private.usage WHERE at < clock_timestamp() - interval '180 days'; GET DIAGNOSTICS u = ROW_COUNT;
  DELETE FROM llm_private.test_reservation WHERE at < clock_timestamp() - interval '2 days'; GET DIAGNOSTICS r = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'usage_deleted', u, 'reservations_deleted', r);
END $$;
COMMIT;
