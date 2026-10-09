-- Rollback for 20261011100000_principal_observation.sql: removes the observation table and both
-- functions. The application keeps working — resolve-user.js treats a failed observation write as
-- one content-free log line. Safe to apply twice.
BEGIN;
DROP FUNCTION IF EXISTS public.admin_principal_observation_summary();
DROP FUNCTION IF EXISTS public.principal_observe(text, text, text, boolean, boolean);
DROP TABLE IF EXISTS public.principal_observation;
COMMIT;
