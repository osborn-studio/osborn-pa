-- Fail closed without deleting data, reverting the write fence, or stopping canonical Reader.
-- Disable PA bridge flags before applying. Re-enable via the forward migration only after checks.
begin;
revoke execute on function public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean) from service_role;
revoke execute on function public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz) from service_role;
create or replace function public.pa_bridge_ready() returns jsonb language sql set search_path='' as $$
 select jsonb_build_object('version','1.0','canonical_reader',true,'ready',false);
$$;
commit;
