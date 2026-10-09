-- 20261011100000_principal_observation.sql — record every owner fallback and legacy credential hit.
--
-- Second-user design §3.2, plan docs/superpowers/plans/2026-10-10-second-user-p0b.md P0-b1 §3.
-- Before P0-b2 removes resolveUserIdOrOwner's owner fallback and P0-c retires the shared
-- credentials (INBOX_TOKEN, INTEGRATION_TOKEN, CRON_SECRET, IMA_CONNECTOR_TOKEN), production must
-- show which routes still depend on them. resolve-user.js writes one row per observed outcome
-- (throttled in-process to one per (route, provenance) per minute) through principal_observe().
--
-- A row holds only the route path, HTTP method, provenance and two booleans — never a user id, a
-- token, a query string or a body. Table: RLS on, no policies, no grants (RPC only).
-- Read side: admin_principal_observation_summary() (service_role) groups by (route, provenance).
--
-- No existing object is touched; application behaviour is unchanged (the resolver's writes are
-- best effort and asynchronous). Idempotent. Rollback: supabase/rollbacks/20261011100000_principal_observation.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS public.principal_observation (
  id         bigserial   PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  route      text        NOT NULL CHECK (route ~ '^/[^?#[:space:]]{0,255}$'),
  method     text        NOT NULL CHECK (method ~ '^[A-Z]{3,10}$'),
  provenance text        NOT NULL CHECK (provenance IN ('legacy_inbox', 'legacy_integration', 'legacy_cron', 'legacy_ima', 'owner_fallback')),
  had_bearer boolean     NOT NULL,
  had_cookie boolean     NOT NULL
);
COMMENT ON TABLE public.principal_observation IS
  'One row per observed owner fallback or legacy credential hit (second-user design §3.2). Route path, method, provenance and two booleans only. Read via admin_principal_observation_summary().';
CREATE INDEX IF NOT EXISTS idx_principal_observation_route_provenance ON public.principal_observation (route, provenance);
ALTER TABLE public.principal_observation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.principal_observation FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.principal_observation_id_seq FROM PUBLIC, anon, authenticated, service_role;

-- Write side. Validation mirrors the CHECK constraints so a bad call is a stable INVALID_INPUT, not a
-- constraint name. The route is truncated to the path: anything from '?' or '#' on is dropped so a
-- caller can never persist a query string by mistake.
CREATE OR REPLACE FUNCTION public.principal_observe(
  p_route text, p_method text, p_provenance text, p_had_bearer boolean, p_had_cookie boolean)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_route text := split_part(split_part(p_route, '?', 1), '#', 1);
BEGIN
  IF v_route IS NULL OR v_route !~ '^/[^?#[:space:]]{0,255}$'
     OR p_method IS NULL OR p_method !~ '^[A-Z]{3,10}$'
     OR p_provenance IS NULL OR p_provenance NOT IN ('legacy_inbox', 'legacy_integration', 'legacy_cron', 'legacy_ima', 'owner_fallback')
     OR p_had_bearer IS NULL OR p_had_cookie IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  INSERT INTO public.principal_observation (route, method, provenance, had_bearer, had_cookie)
    VALUES (v_route, p_method, p_provenance, p_had_bearer, p_had_cookie);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.principal_observe(text, text, text, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.principal_observe(text, text, text, boolean, boolean) TO service_role;

-- Read side for the 7-day observation window: counts per (route, provenance), service_role only.
CREATE OR REPLACE FUNCTION public.admin_principal_observation_summary()
RETURNS TABLE (route text, provenance text, observations bigint, with_bearer bigint, with_cookie bigint, first_at timestamptz, last_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.route, o.provenance, count(*)::bigint,
         count(*) FILTER (WHERE o.had_bearer)::bigint, count(*) FILTER (WHERE o.had_cookie)::bigint,
         min(o.at), max(o.at)
  FROM public.principal_observation o
  GROUP BY o.route, o.provenance
  ORDER BY o.provenance, o.route
$$;
REVOKE ALL ON FUNCTION public.admin_principal_observation_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_principal_observation_summary() TO service_role;

COMMIT;

-- Verify (after 7 days of normal traffic):
--   set role service_role; select * from public.admin_principal_observation_summary();
--   -- owner_fallback rows name the callers P0-b2 must fix first; legacy_* rows are P0-c's consumer list.
