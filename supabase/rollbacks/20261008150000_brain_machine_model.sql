BEGIN;
DROP FUNCTION IF EXISTS public.brain_machine_model(uuid, text, jsonb);
DROP TABLE IF EXISTS brain_machine_private.runtime_model;
COMMIT;
