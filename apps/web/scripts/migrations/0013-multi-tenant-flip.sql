-- 0013-multi-tenant-flip.sql — enable RLS across all user-scoped tables.
--
-- Context: 0011 was applied in production as a "RLS-deferred" variant —
-- backfill + NOT NULL landed, but `enable row level security` did not.
-- 0012 added app_state with RLS explicitly OFF pending this coordinated
-- flip (design doc 37 §9 + refactor blueprint v2 PR4).
--
-- This migration:
--   1. Asserts every user-scoped table has zero orphan rows (user_id
--      NOT NULL means the DB already guarantees this, but a runtime
--      SELECT here fails loudly if the previous migrations were skipped
--      or partially applied).
--   2. Enables RLS on goals, calendar_events, saved_urls, app_state.
--   3. Creates "own rows" policies for app_state (goals / calendar_events
--      / saved_urls policies already exist from 0011 and are re-asserted
--      idempotently in case the RLS-deferred variant dropped them).
--
-- PAIRED WITH: apps/web/scripts/migrations/0013-multi-tenant-flip.rollback.sql
-- and docs/osborn-pa-cloud/39_MULTI_TENANT_FLIP_RUNBOOK.md.
--
-- CRITICAL: the app-side `MULTI_TENANT_READS` env flag must flip in the
-- same window as this migration, or every route that reads without a
-- session context will return an empty set. See runbook §3.

begin;

-- ── 1. Orphan guard — abort if any user-scoped row is missing user_id ─────
do $$
declare
  orphan_count int;
begin
  select
    (select count(*) from goals           where user_id is null)
  + (select count(*) from calendar_events where user_id is null)
  + (select count(*) from saved_urls      where user_id is null)
  + (select count(*) from app_state       where user_id is null)
  into orphan_count;

  if orphan_count > 0 then
    raise exception 'ABORT: % orphan rows without user_id — run 0011 backfill first', orphan_count;
  end if;
end $$;

-- ── 2. Enable RLS (idempotent) ────────────────────────────────────────────
alter table goals           enable row level security;
alter table calendar_events enable row level security;
alter table saved_urls      enable row level security;
alter table app_state       enable row level security;

-- ── 3. Policies — re-assert goals/events/knowledge, add app_state ─────────
drop policy if exists "own goals"     on goals;
drop policy if exists "own events"    on calendar_events;
drop policy if exists "own knowledge" on saved_urls;
drop policy if exists "own app_state" on app_state;

create policy "own goals"     on goals           for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own events"    on calendar_events for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own knowledge" on saved_urls      for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own app_state" on app_state       for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;

-- ── Verify (run after commit, as an authenticated user) ──────────────────
--   select relname, relrowsecurity
--     from pg_class
--    where relname in ('goals','calendar_events','saved_urls','app_state');
--   -- expect relrowsecurity = t for all four
--
--   -- from a fresh test account with zero rows:
--   select count(*) from goals;            -- expect 0
--   select count(*) from calendar_events;  -- expect 0
--   select count(*) from saved_urls;       -- expect 0
--   select count(*) from app_state;        -- expect 0
