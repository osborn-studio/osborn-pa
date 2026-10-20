-- 20261020100000_drop_owner_defaults.sql — P0-h: no column may silently assign a row to the owner.
--
-- Second-user design §3.1 "去默认值", step 4. The observation window opened by
-- 20261010120000_owner_default_observe.sql ran from 2026-10-09 to 2026-10-20 and recorded zero rows in
-- owner_default_audit: no writer omits user_id any more (docs/operations/2026-10-10-user-id-writers.md).
-- This migration:
--   1. refuses to run if the audit table has ANY row (a writer still leans on the default: fix it first);
--   2. drops the four function defaults; the columns stay NOT NULL, so an omitted user_id now fails at the
--      database (invariant I2) instead of landing in the owner's account;
--   3. drops the four default functions, the shared recorder, the summary RPC and the audit table.
-- Idempotent. Rollback: supabase/rollbacks/20261020100000_drop_owner_defaults.sql restores the CONSTANT
-- owner default — allowed only while no second user exists (§3.1 step 4; the rollback asserts it).
BEGIN;
-- Block writers first so the audit check and the cutover are one atomic step: an omitted-user_id INSERT
-- cannot slip in between the count and the ALTER (Codex review r1).
LOCK TABLE public.saved_urls, public.goals, public.calendar_events, public.app_state IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE v_rows bigint;
BEGIN
  IF to_regclass('public.owner_default_audit') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.owner_default_audit' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'P0-h refused: owner_default_audit has % row(s); a writer still omits user_id (see docs/operations/2026-10-10-user-id-writers.md §3)', v_rows;
    END IF;
  END IF;
END $$;
ALTER TABLE public.saved_urls      ALTER COLUMN user_id DROP DEFAULT;
ALTER TABLE public.goals           ALTER COLUMN user_id DROP DEFAULT;
ALTER TABLE public.calendar_events ALTER COLUMN user_id DROP DEFAULT;
ALTER TABLE public.app_state       ALTER COLUMN user_id DROP DEFAULT;
ALTER TABLE public.saved_urls      ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.goals           ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.calendar_events ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.app_state       ALTER COLUMN user_id SET NOT NULL;
DROP FUNCTION IF EXISTS public.owner_default_saved_urls();
DROP FUNCTION IF EXISTS public.owner_default_goals();
DROP FUNCTION IF EXISTS public.owner_default_calendar_events();
DROP FUNCTION IF EXISTS public.owner_default_app_state();
DROP FUNCTION IF EXISTS public.owner_default_record(text);
DROP FUNCTION IF EXISTS public.admin_owner_default_audit_summary();
DROP TABLE IF EXISTS public.owner_default_audit;
COMMIT;
-- Verify:
--   select table_name, column_default, is_nullable from information_schema.columns
--    where table_schema='public' and column_name='user_id'
--      and table_name in ('saved_urls','goals','calendar_events','app_state');
--   -- expect column_default NULL and is_nullable NO on all four
--   select to_regclass('public.owner_default_audit');  -- expect NULL
