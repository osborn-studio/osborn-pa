-- Rollback for 0019 — restore pre-RLS access on agent_files / agent_history.
--
-- NOTE: this re-opens the anon-readable exposure that 0019 closed. Use only
-- if the RLS change broke a production path that cannot be fixed forward.

begin;

grant select, insert, update, delete on table public.agent_files   to anon, authenticated;
grant select, insert, update, delete on table public.agent_history to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

alter table public.agent_files   disable row level security;
alter table public.agent_history disable row level security;

commit;
