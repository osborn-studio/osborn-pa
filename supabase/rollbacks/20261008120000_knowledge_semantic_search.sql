BEGIN;
DROP FUNCTION IF EXISTS public.knowledge_semantic_search(uuid, text, integer, real, jsonb, uuid[], boolean);
COMMIT;
