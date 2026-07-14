-- Part A of apps/web/scripts/migrations/0014-articles-queue-user-id.sql:
-- column + backfill + NOT NULL + index, with the owner UUID inlined
-- (psql -v is unavailable through `supabase db push`).
-- RLS + policy for articles_queue ship in the flip migration AFTER the
-- service-role deploy, so the pre-deploy anon-client code keeps writing.

begin;

alter table articles_queue
  add column if not exists user_id uuid
    references auth.users(id) on delete cascade
    default '9f250d89-20be-47bc-9e69-2d8e64ee88e9';

update articles_queue set user_id = '9f250d89-20be-47bc-9e69-2d8e64ee88e9' where user_id is null;

alter table articles_queue alter column user_id set not null;

create index if not exists idx_articles_queue_user_id on articles_queue(user_id);

commit;
