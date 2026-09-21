-- Containment: deploy with KNOWLEDGE_DIGEST_V2 off and retired legacy writers.
-- Preserve every artifact, claim, constraint, RLS rule and immutability trigger.
begin;
revoke all on function public.knowledge_digest_access(uuid,uuid,text,jsonb,jsonb,uuid,jsonb) from public,anon,authenticated,service_role;
commit;
