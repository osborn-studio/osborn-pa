-- Synthetic fixture installed by postgres-test.sql. No private data.
begin;
do $$ begin
 if has_function_privilege('anon','public.pa_bridge_scope_move_guard()','EXECUTE')
 or has_function_privilege('authenticated','public.pa_bridge_scope_move_guard()','EXECUTE') then
   raise exception 'trigger function remains client executable';
 end if;
end $$;
-- Prove existing trigger dispatch still enforces scope policy for a caller
-- without EXECUTE. Temporary test grants are rolled back.
revoke execute on function public.pa_bridge_scope_move_guard() from service_role;
grant select, update on public.content_item to service_role;
set local role service_role;
do $$ begin
 if has_function_privilege(current_user,'public.pa_bridge_scope_move_guard()','EXECUTE') then
   raise exception 'fixture caller unexpectedly has execute';
 end if;
 begin
   update public.content_item set workspace_id='20202020-2020-4020-8020-202020202020'
   where id='55555555-5555-4555-8555-555555555555';
   raise exception 'scope move allowed without revocation';
 exception when others then
   if sqlerrm <> 'bridge_scope_change_requires_rights_revocation' then raise; end if;
 end;
end $$;
rollback;
