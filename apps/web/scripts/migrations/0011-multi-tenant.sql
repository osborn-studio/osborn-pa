-- 0011-multi-tenant.sql — per-user data isolation (design doc 37, Phase 2).
--
-- Adds user_id to the three data tables, backfills every existing row to
-- the OWNER account, enforces NOT NULL, then turns on Row-Level Security
-- so each authenticated user can only see their own rows.
--
-- USAGE (owner runs this AFTER registering so an auth.users row exists):
--
--   psql "$SUPABASE_DB_URL" \
--     -v owner_id="'<your-auth-users-uuid>'" \
--     -f apps/web/scripts/migrations/0011-multi-tenant.sql
--
-- Get <your-auth-users-uuid> from:
--   select id, email from auth.users where email = 'you@example.com';
--
-- CRITICAL: the backfill must run while user_id is still nullable AND
-- before RLS is enabled, otherwise the owner's existing knowledge /
-- goals / schedule become orphaned and invisible. This script does all
-- three steps in one transaction, in the correct order.

begin;

-- ── 1. Add nullable user_id (existing rows survive) ────────────────────────
alter table goals            add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table calendar_events  add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table saved_urls       add column if not exists user_id uuid references auth.users(id) on delete cascade;

-- ── 2. Backfill all pre-existing rows to the owner ─────────────────────────
update goals           set user_id = :owner_id where user_id is null;
update calendar_events set user_id = :owner_id where user_id is null;
update saved_urls      set user_id = :owner_id where user_id is null;

-- ── 3. Enforce NOT NULL now that every row has an owner ────────────────────
alter table goals            alter column user_id set not null;
alter table calendar_events  alter column user_id set not null;
alter table saved_urls       alter column user_id set not null;

-- ── 4. Index for the per-user query path ───────────────────────────────────
create index if not exists idx_goals_user_id           on goals(user_id);
create index if not exists idx_calendar_events_user_id on calendar_events(user_id);
create index if not exists idx_saved_urls_user_id      on saved_urls(user_id);

-- ── 5. Row-Level Security — each user sees only their own rows ──────────────
alter table goals           enable row level security;
alter table calendar_events enable row level security;
alter table saved_urls      enable row level security;

drop policy if exists "own goals"     on goals;
drop policy if exists "own events"    on calendar_events;
drop policy if exists "own knowledge" on saved_urls;

create policy "own goals"     on goals           for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own events"    on calendar_events for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own knowledge" on saved_urls      for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;

-- ── Verify (run after commit) ──────────────────────────────────────────────
--   select count(*) from goals           where user_id is null;  -- expect 0
--   select count(*) from calendar_events where user_id is null;  -- expect 0
--   select count(*) from saved_urls      where user_id is null;  -- expect 0
