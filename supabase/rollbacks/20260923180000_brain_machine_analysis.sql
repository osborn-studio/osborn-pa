-- Disable both application flags first. Preserve grants, outputs and receipts.
begin;
set local lock_timeout='5s';
revoke execute on function public.brain_machine_access(uuid,text,jsonb) from service_role;
commit;
