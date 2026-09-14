-- R42 TEST-FIRST / STUB / NOT-READY. This is deliberately not the protocol.
-- Requires 20260914060000_life_completion_commands.sql. No data/core/trigger
-- changes are authorized in this stage. The first v2 regression must fail with
-- the literal R42_V2_NOT_IMPLEMENTED; replace this stub only in implementation.
begin;
create or replace function public.life_complete_command_v2(
  p_user uuid,
  p_source text,
  p_source_id uuid,
  p_done boolean,
  p_event_uuid uuid,
  p_expected_updated_at timestamptz,
  p_predecessor_uuid uuid,
  p_apply_links boolean
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
  raise exception 'R42_V2_NOT_IMPLEMENTED';
end $$;
alter function public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)
  owner to current_user;
revoke all on function public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)
  to service_role;
commit;
