-- Disable PA_READER_BRIDGE_ENABLED first. Keep immutable evidence; no data destruction.
begin;
revoke all on function public.pa_reader_delivery_state(uuid,uuid),public.pa_reader_pending(uuid,uuid,boolean),public.pa_reader_event_context(uuid,uuid),public.pa_reader_context(uuid,uuid),public.pa_reader_delivery(uuid,uuid,text,text,jsonb,text),public.pa_reader_ready() from service_role;
commit;
