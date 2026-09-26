-- Reopens the two legacy tables to anon/authenticated clients. Only for a
-- disposable validation database or an explicitly approved rollback: it restores
-- the pre-migration exposure the advisor flagged.
begin;
set local lock_timeout='5s';
alter table if exists public.mac_command_queue disable row level security;
alter table if exists public.sync_log disable row level security;
grant select, insert, update, delete on table public.mac_command_queue to anon, authenticated;
grant select, insert, update, delete on table public.sync_log to anon, authenticated;
commit;
