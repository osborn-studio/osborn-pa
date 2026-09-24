-- Disable access without deleting immutable authorization/revocation evidence.
begin;
set local lock_timeout='5s';
revoke execute on function public.brain_jev_access(uuid,text,jsonb) from service_role;
commit;
