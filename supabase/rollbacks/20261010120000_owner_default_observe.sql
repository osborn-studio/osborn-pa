-- Rollback for 20261010120000_owner_default_observe.sql.
-- Restores the constant owner default on all four tables and removes the instrumentation.
-- Second-user design §3.1 step 4: a constant default may be restored ONLY while no second user
-- exists. Once a second account is live, do not run this — fix the writer instead.
BEGIN;
ALTER TABLE public.saved_urls      ALTER COLUMN user_id SET DEFAULT '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
ALTER TABLE public.goals           ALTER COLUMN user_id SET DEFAULT '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
ALTER TABLE public.calendar_events ALTER COLUMN user_id SET DEFAULT '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
ALTER TABLE public.app_state       ALTER COLUMN user_id SET DEFAULT '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
DROP FUNCTION IF EXISTS public.admin_owner_default_audit_summary();
DROP FUNCTION IF EXISTS public.owner_default_saved_urls();
DROP FUNCTION IF EXISTS public.owner_default_goals();
DROP FUNCTION IF EXISTS public.owner_default_calendar_events();
DROP FUNCTION IF EXISTS public.owner_default_app_state();
DROP FUNCTION IF EXISTS public.owner_default_record(text);
DROP TABLE IF EXISTS public.owner_default_audit;
COMMIT;
