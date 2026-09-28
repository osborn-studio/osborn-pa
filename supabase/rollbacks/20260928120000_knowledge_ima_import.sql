-- Rollback of 20260928120000_knowledge_ima_import: remove the connector entry point.
-- Imported articles, identities, revisions and import receipts are kept; they are ordinary
-- historical-import-shaped records.
BEGIN;
DROP FUNCTION IF EXISTS public.knowledge_ima_import(uuid,jsonb);
COMMIT;
