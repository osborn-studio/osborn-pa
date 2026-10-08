BEGIN;
DROP FUNCTION IF EXISTS public.knowledge_reading_outcome(uuid, text, jsonb);
DROP TABLE IF EXISTS public.knowledge_reading_outcome;
COMMIT;
