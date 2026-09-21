-- Containment only. Preserve every artifact, constraint, RLS policy and trigger.
-- Deploy an application version with translation disabled, NEVER the old writer.
BEGIN;
REVOKE ALL ON FUNCTION public.knowledge_translation_preflight(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.knowledge_translation_publish(uuid,uuid,uuid,uuid,text,bigint,text,text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
