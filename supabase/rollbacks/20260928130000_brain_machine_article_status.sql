-- Rollback of 20260928130000_brain_machine_article_status: remove the list-badge reader.
BEGIN;
DROP FUNCTION IF EXISTS public.brain_machine_article_status(uuid,uuid[]);
COMMIT;
