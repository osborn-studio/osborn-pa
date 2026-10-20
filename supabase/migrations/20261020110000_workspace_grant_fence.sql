-- Second-user P0-b2-B (docs/superpowers/specs/2026-10-09-second-user-design.md §3.2, workspaces
-- paragraph): the `workspaces` feature grant is enforced at the database boundary. The HTTP routes
-- check the grant, but direct PostgREST calls reach the tables with the user's JWT: today any
-- signed-in user may create a workspace (20260802094000 "owner writes workspace") and assign
-- workspace_id on their own content_item / grain. Every path into a workspace now needs the grant:
--   * workspace INSERT                       → the caller holds `workspaces`;
--   * workspace_member INSERT / UPDATE       → the member being added (NEW.user_id) holds it, so a
--                                              granted owner cannot pull an ungranted user in;
--   * content_item / grain INSERT / UPDATE
--     with a non-null workspace_id           → the caller holds it;
--   * my_workspace_ids() / my_writable_workspace_ids() return the empty set without it, so the
--     PERMISSIVE workspace read policies close as well.
-- The policies are RESTRICTIVE and only narrow what the existing PERMISSIVE policies allow. They
-- apply to `authenticated` (anon has no workspace access; service_role bypasses RLS as before).
-- has_feature stays service-only; policies call workspace_grant_holds(), a SECURITY DEFINER helper
-- that answers only about the `workspaces` feature, and only about the caller unless the caller
-- holds the grant (no grant oracle for ungranted users).
-- Additive and idempotent (safe to apply twice). Nothing existing is revoked.
-- Rollback: supabase/rollbacks/20261020110000_workspace_grant_fence.sql.
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.workspace') IS NULL OR to_regclass('public.workspace_member') IS NULL
     OR to_regclass('public.content_item') IS NULL OR to_regclass('public.grain') IS NULL
     OR to_regprocedure('public.has_feature(uuid,text)') IS NULL
     OR to_regprocedure('public.my_workspace_ids()') IS NULL OR to_regprocedure('public.my_writable_workspace_ids()') IS NULL THEN
    RAISE EXCEPTION 'WORKSPACE_GRANT_FENCE_SCHEMA_REQUIRED';
  END IF;
END $$;

-- Memberships held without the grant lose their reads once this applies (intended); report them.
DO $$
DECLARE v_count bigint;
BEGIN
  SELECT count(*) INTO v_count FROM public.workspace_member m
   WHERE NOT public.has_feature(m.user_id, 'workspaces');
  IF v_count > 0 THEN
    RAISE NOTICE 'workspace grant fence: % membership row(s) belong to users without the workspaces grant', v_count;
  END IF;
END $$;

-- ── Helper used by the RESTRICTIVE policies ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.workspace_grant_holds(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND auth.uid() IS NOT NULL
     AND public.has_feature(p_user, 'workspaces')
     AND (p_user = auth.uid() OR public.has_feature(auth.uid(), 'workspaces'))
$$;
REVOKE ALL ON FUNCTION public.workspace_grant_holds(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.workspace_grant_holds(uuid) TO authenticated;

-- ── Membership helpers: empty without the grant ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.my_workspace_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT workspace_id FROM public.workspace_member
   WHERE user_id = auth.uid() AND public.has_feature(auth.uid(), 'workspaces');
$$;

CREATE OR REPLACE FUNCTION public.my_writable_workspace_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT workspace_id FROM public.workspace_member
   WHERE user_id = auth.uid() AND role IN ('writer', 'admin') AND public.has_feature(auth.uid(), 'workspaces');
$$;
-- CREATE OR REPLACE keeps the reviewed ACL (20260924150000); restate it so the file stands alone.
REVOKE ALL ON FUNCTION public.my_workspace_ids(), public.my_writable_workspace_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_workspace_ids(), public.my_writable_workspace_ids() TO authenticated;

-- ── RESTRICTIVE policies ──────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "workspace grant fence insert" ON public.workspace;
CREATE POLICY "workspace grant fence insert" ON public.workspace AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.workspace_grant_holds(auth.uid()));

DROP POLICY IF EXISTS "workspace grant fence insert" ON public.workspace_member;
CREATE POLICY "workspace grant fence insert" ON public.workspace_member AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.workspace_grant_holds(user_id));
DROP POLICY IF EXISTS "workspace grant fence update" ON public.workspace_member;
CREATE POLICY "workspace grant fence update" ON public.workspace_member AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true) WITH CHECK (public.workspace_grant_holds(user_id));

DROP POLICY IF EXISTS "workspace grant fence insert" ON public.content_item;
CREATE POLICY "workspace grant fence insert" ON public.content_item AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (workspace_id IS NULL OR public.workspace_grant_holds(auth.uid()));
DROP POLICY IF EXISTS "workspace grant fence update" ON public.content_item;
CREATE POLICY "workspace grant fence update" ON public.content_item AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true) WITH CHECK (workspace_id IS NULL OR public.workspace_grant_holds(auth.uid()));

DROP POLICY IF EXISTS "workspace grant fence insert" ON public.grain;
CREATE POLICY "workspace grant fence insert" ON public.grain AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (workspace_id IS NULL OR public.workspace_grant_holds(auth.uid()));
DROP POLICY IF EXISTS "workspace grant fence update" ON public.grain;
CREATE POLICY "workspace grant fence update" ON public.grain AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true) WITH CHECK (workspace_id IS NULL OR public.workspace_grant_holds(auth.uid()));
COMMIT;
