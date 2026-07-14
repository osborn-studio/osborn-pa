-- 0014-articles-queue-user-id.sql — bring articles_queue into multi-tenancy.
--
-- Context: 0011 covered goals / calendar_events / saved_urls; 0012 added
-- app_state with user_id + default owner. articles_queue was skipped
-- because its inserts run inside enqueue() (lib/knowledge/supabase.js)
-- which does not yet accept a userId argument — see blueprint v2 PR5.
--
-- This migration mirrors the app_state pattern: adds user_id defaulting
-- to the owner UUID so existing enqueue() calls keep working unchanged,
-- backfills, enforces NOT NULL, and enables RLS + policy. Once the
-- companion enqueue() wiring lands (follow-up PR) the default can be
-- dropped so writes must carry a real user.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" \
--     -v owner_id="'9f250d89-20be-47bc-9e69-2d8e64ee88e9'" \
--     -f apps/web/scripts/migrations/0014-articles-queue-user-id.sql

begin;

-- ── 1. Add nullable user_id with owner default ────────────────────────────
alter table articles_queue
  add column if not exists user_id uuid
    references auth.users(id) on delete cascade
    default :owner_id;

-- ── 2. Backfill legacy rows ───────────────────────────────────────────────
update articles_queue set user_id = :owner_id where user_id is null;

-- ── 3. Enforce NOT NULL ───────────────────────────────────────────────────
alter table articles_queue alter column user_id set not null;

-- ── 4. Index the per-user query path ──────────────────────────────────────
create index if not exists idx_articles_queue_user_id on articles_queue(user_id);

-- ── 5. RLS + policy ───────────────────────────────────────────────────────
alter table articles_queue enable row level security;

drop policy if exists "own articles_queue" on articles_queue;
create policy "own articles_queue" on articles_queue
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

commit;

-- ── Verify (run after commit) ────────────────────────────────────────────
--   select count(*) from articles_queue where user_id is null;      -- expect 0
--   select relrowsecurity from pg_class where relname = 'articles_queue'; -- expect t
