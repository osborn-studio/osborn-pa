-- Migration: 0010 — PowerSync replication role (Phase E)
-- Status:    APPLIED to Supabase project pmdexudremfmsanuvnze on 2026-05-10.
-- Reference: docs/osborn-pa-cloud/16_LOCAL_FIRST_ARCHITECTURE.md §8.E
--
-- Purpose:
--   PowerSync Cloud uses a dedicated Postgres role to consume the logical
--   replication stream. This role needs:
--     * REPLICATION   so it can attach to the WAL stream
--     * BYPASSRLS     so it sees every row regardless of RLS policies
--                     (PowerSync filters via Sync Rules, not RLS)
--     * LOGIN         and a password it can authenticate with
--     * SELECT on every replicated table
--   Plus, the `postgres` role (which Supabase's UI uses) needs to be a member
--   of `powersync_role` so PowerSync's setup wizard can `SET ROLE powersync_role`
--   without superuser.
--
-- The password is NOT recorded in this file. It is stored encrypted in Vercel
-- as POWERSYNC_DB_PASSWORD; surface it for PowerSync onboarding via
--   bash scripts/powersync/print-onboarding.sh
--
-- Rollback:
--   drop publication powersync;
--   drop role powersync_role;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'powersync_role') then
    -- Password is set via API at apply time, not stored in source.
    create role powersync_role with bypassrls login password 'CHANGE_ME' replication;
  else
    -- Make the migration idempotent — re-running keeps attributes consistent.
    alter role powersync_role with bypassrls login replication;
  end if;
end $$;

-- Read-only access to every public table (existing + future).
grant usage on schema public to powersync_role;
grant select on all tables in schema public to powersync_role;
alter default privileges in schema public grant select on tables to powersync_role;

-- Let `postgres` SET ROLE to powersync_role. Required by PowerSync's
-- setup wizard.
grant powersync_role to postgres;

-- Publication shipped in migration 0009 but listed here for full Phase E
-- context: PowerSync consumes this publication.
--
--   create publication powersync for table saved_urls, goals,
--     calendar_events, tasks, goal_event_links, goal_task_links;
