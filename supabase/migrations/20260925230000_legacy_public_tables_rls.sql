-- Close the two remaining public tables without row level security that the
-- Supabase advisor flags: mac_command_queue (legacy voice-command bridge, written
-- only by a server route) and sync_log (legacy change feed with no readers or
-- writers in current code). No policies are created on purpose: the service role
-- bypasses RLS, so server-side writers keep working, while anon and authenticated
-- clients can no longer read or write these tables directly.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
alter table if exists public.mac_command_queue enable row level security;
alter table if exists public.sync_log enable row level security;
revoke all on table public.mac_command_queue from anon, authenticated;
revoke all on table public.sync_log from anon, authenticated;
commit;
