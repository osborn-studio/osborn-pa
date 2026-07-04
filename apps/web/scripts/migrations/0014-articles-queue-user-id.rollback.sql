-- 0014-articles-queue-user-id.rollback.sql — reverse the RLS + user_id
-- on articles_queue. Data untouched; user_id column stays (drop only if
-- necessary, since dropping the column loses the backfill).

begin;

drop policy if exists "own articles_queue" on articles_queue;
alter table articles_queue disable row level security;
drop index if exists idx_articles_queue_user_id;

-- Uncomment only if you truly want the column gone (backfill is lost):
-- alter table articles_queue drop column if exists user_id;

commit;
