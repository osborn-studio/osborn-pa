-- Operational rollback: set PA_BRIDGE_ENABLED and NEXT_PUBLIC_PA_BRIDGE_ENABLED off,
-- redeploy the reader, retain version/event tables for audit and later recovery.
-- No historical snapshots, grants or outbox records are deleted.
-- Disable callable new paths at the database boundary as an additional safeguard.
begin;
revoke execute on function public.pa_bridge_link(uuid,uuid,uuid),public.pa_bridge_export_snapshot(uuid,uuid,uuid,uuid),public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean),public.pa_bridge_ready(),public.pa_bridge_snapshot(uuid,uuid,uuid,text,boolean),public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz) from service_role;
commit;
