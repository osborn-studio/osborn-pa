-- Disable HTTP LH v2 first. Preserve data and retention RPC for forward recovery.
begin;
revoke execute on function public.pa_lh_access(uuid,text,jsonb) from service_role;
commit;
