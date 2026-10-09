-- Rollback of 20261010110000_user_spend: removes the per-user spend tables and RPCs. Ledger rows and
-- limits are lost; audit_log entries ('spend.limit_set') are kept. Safe to run twice.
BEGIN;
DROP FUNCTION IF EXISTS public.admin_set_spend_limit(uuid, text, text, bigint, uuid);
DROP FUNCTION IF EXISTS public.spend_status(uuid, text);
DROP FUNCTION IF EXISTS public.spend_release(uuid);
DROP FUNCTION IF EXISTS public.spend_settle(uuid, bigint);
DROP FUNCTION IF EXISTS public.spend_reserve(uuid, text, bigint, uuid, integer);
DROP FUNCTION IF EXISTS public.spend_admin_actor(uuid);
DROP FUNCTION IF EXISTS public.spend_window_start(text);
DROP TABLE IF EXISTS public.user_spend_ledger;
DROP TABLE IF EXISTS public.user_spend_limit;
COMMIT;
