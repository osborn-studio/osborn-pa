-- 20261010120000_owner_default_observe.sql — count every write that still leans on the owner default.
--
-- Second-user design §3.1 "去默认值", step 1 (P0-a3). Four production tables still carry
-- `user_id default '<owner uuid>'`: saved_urls, goals, calendar_events, app_state (all NOT NULL).
-- Before P0-h can DROP those defaults we need proof that no writer depends on them. A row trigger
-- cannot give that proof: by the time BEFORE INSERT fires, NEW.user_id already holds the default,
-- so "caller passed the owner" and "caller passed nothing" look identical. A column default that is
-- a function, however, is evaluated ONLY when the column is omitted — so the function itself is the
-- observation point.
--
-- This migration therefore:
--   1. creates public.owner_default_audit(table_name, at), RLS on, no policies, no grants;
--   2. creates one VOLATILE SECURITY DEFINER function per table that appends an audit row and
--      returns the owner uuid; the audit insert is wrapped so a failure there never breaks the
--      caller's write (the default must behave exactly like the constant it replaces);
--   3. swaps the four constant defaults for those functions, keeping NOT NULL;
--   4. exposes admin_owner_default_audit_summary() (service_role only) for the 7-day observation.
--
-- Behaviour for every writer is unchanged: an omitted user_id still resolves to the owner. Only the
-- bookkeeping is new. Idempotent. Paired rollback: supabase/rollbacks/20261010120000_owner_default_observe.sql.
-- Follow-up (P0-h, after 7 days of zero audit rows): DROP DEFAULT on all four, drop the functions
-- and the audit table. Rollback is allowed only while no second user exists (§3.1 step 4).

BEGIN;

CREATE TABLE IF NOT EXISTS public.owner_default_audit (
  id         bigserial PRIMARY KEY,
  table_name text        NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.owner_default_audit IS
  'One row per INSERT that omitted user_id and fell back to the owner default (second-user design §3.1). Empty for 7 days => P0-h drops the defaults.';
ALTER TABLE public.owner_default_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.owner_default_audit FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.owner_default_audit_id_seq FROM PUBLIC, anon, authenticated, service_role;

-- Shared recorder. SECURITY DEFINER so the audit insert succeeds no matter which role's INSERT
-- evaluated the default; EXCEPTION so the audit can never fail the write it is observing.
CREATE OR REPLACE FUNCTION public.owner_default_record(p_table text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  BEGIN
    INSERT INTO public.owner_default_audit(table_name) VALUES (p_table);
  EXCEPTION WHEN OTHERS THEN
    NULL; -- observation only: never break the write
  END;
  RETURN '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;
END;
$$;
REVOKE ALL ON FUNCTION public.owner_default_record(text) FROM PUBLIC, anon, authenticated, service_role;

-- One default function per table so the audit row needs no argument from the column definition.
CREATE OR REPLACE FUNCTION public.owner_default_saved_urls()
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT public.owner_default_record('saved_urls') $$;
CREATE OR REPLACE FUNCTION public.owner_default_goals()
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT public.owner_default_record('goals') $$;
CREATE OR REPLACE FUNCTION public.owner_default_calendar_events()
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT public.owner_default_record('calendar_events') $$;
CREATE OR REPLACE FUNCTION public.owner_default_app_state()
RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$ SELECT public.owner_default_record('app_state') $$;

-- A column default is evaluated with the INSERTing role's privileges, so the roles that may insert
-- into these tables today must be able to EXECUTE the default or their omitted-user_id inserts would
-- start failing with "permission denied for function" — a behaviour change this observe step must not
-- introduce. service_role covers every PA server writer; authenticated covers browser clients under
-- RLS (whose WITH CHECK auth.uid() = user_id already limits the default to the owner's own session).
-- anon never inserts into these tables and keeps no execute right.
REVOKE ALL ON FUNCTION public.owner_default_saved_urls() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.owner_default_goals() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.owner_default_calendar_events() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.owner_default_app_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_default_saved_urls() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.owner_default_goals() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.owner_default_calendar_events() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.owner_default_app_state() TO authenticated, service_role;

ALTER TABLE public.saved_urls      ALTER COLUMN user_id SET DEFAULT public.owner_default_saved_urls();
ALTER TABLE public.goals           ALTER COLUMN user_id SET DEFAULT public.owner_default_goals();
ALTER TABLE public.calendar_events ALTER COLUMN user_id SET DEFAULT public.owner_default_calendar_events();
ALTER TABLE public.app_state       ALTER COLUMN user_id SET DEFAULT public.owner_default_app_state();
ALTER TABLE public.saved_urls      ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.goals           ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.calendar_events ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.app_state       ALTER COLUMN user_id SET NOT NULL;

-- Read side for the observation window. Counts only; service_role executes it from the read-only
-- production path (docs/operations/2026-10-10-user-id-writers.md).
CREATE OR REPLACE FUNCTION public.admin_owner_default_audit_summary()
RETURNS TABLE (table_name text, inserts bigint, first_at timestamptz, last_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a.table_name, count(*)::bigint, min(a.at), max(a.at)
  FROM public.owner_default_audit a
  GROUP BY a.table_name
  ORDER BY a.table_name
$$;
REVOKE ALL ON FUNCTION public.admin_owner_default_audit_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_owner_default_audit_summary() TO service_role;

COMMIT;

-- Verify:
--   select table_name, column_default from information_schema.columns
--    where table_schema='public' and column_name='user_id'
--      and table_name in ('saved_urls','goals','calendar_events','app_state');
--   -- expect owner_default_<table>() on all four
--   set role service_role; select * from public.admin_owner_default_audit_summary();
--   -- expect zero rows after 7 days of normal traffic
