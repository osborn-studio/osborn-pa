-- 0024-workspaces.rollback.sql - undo 0024.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0024-workspaces.rollback.sql

begin;

drop policy if exists "workspace read content_item"  on content_item;
drop policy if exists "workspace write content_item" on content_item;
drop policy if exists "workspace read grain"  on grain;
drop policy if exists "workspace write grain" on grain;

alter table content_item drop column if exists workspace_id;
alter table grain        drop column if exists workspace_id;

drop function if exists public.my_writable_workspace_ids();
drop function if exists public.my_workspace_ids();

drop table if exists workspace_member;
drop table if exists workspace;

commit;
