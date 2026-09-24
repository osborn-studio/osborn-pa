-- Additive CAS foundation. Application rollback: disable APP_STATE_CAS_PROTOCOL
-- first and retain this column/trigger. Removal is deferred until every
-- version-aware client is retired; legacy writes must still rotate revisions.
BEGIN;

-- On first application PostgreSQL evaluates the volatile UUID default for each
-- old row. IF NOT EXISTS avoids rewriting rows or rotating tokens on replay.
ALTER TABLE public.app_state
  ADD COLUMN IF NOT EXISTS state_revision uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid();

CREATE OR REPLACE FUNCTION public.app_state_refresh_revision()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  -- Never accept caller-provided revisions, including on legacy upserts.
  NEW.state_revision := pg_catalog.gen_random_uuid();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER app_state_refresh_revision
BEFORE INSERT OR UPDATE ON public.app_state
FOR EACH ROW EXECUTE FUNCTION public.app_state_refresh_revision();

COMMIT;
