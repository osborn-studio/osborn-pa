-- Part B of apps/web/scripts/migrations/0014-articles-queue-user-id.sql:
-- RLS + policy, applied after the service-role deploy so no anon-client
-- code path is still writing to articles_queue.

begin;

alter table articles_queue enable row level security;

drop policy if exists "own articles_queue" on articles_queue;
create policy "own articles_queue" on articles_queue
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

commit;
