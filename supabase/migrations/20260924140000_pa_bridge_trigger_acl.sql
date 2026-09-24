-- Trigger dispatch does not require caller EXECUTE on the trigger function.
-- Keep existing installations and Supabase default grants least-privileged.
begin;
revoke all on function public.pa_bridge_scope_move_guard() from public, anon, authenticated;
commit;
