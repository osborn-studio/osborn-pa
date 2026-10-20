-- Rollback for 20261020110000_workspace_grant_fence.sql: drop the RESTRICTIVE policies and the helper,
-- and restore the membership helpers exactly as 20260924150000_application_definer_acl.sql left them.
-- Idempotent.
BEGIN;
DROP POLICY IF EXISTS "workspace grant fence insert" ON public.workspace;
DROP POLICY IF EXISTS "workspace grant fence insert" ON public.workspace_member;
DROP POLICY IF EXISTS "workspace grant fence update" ON public.workspace_member;
DROP POLICY IF EXISTS "workspace grant fence insert" ON public.content_item;
DROP POLICY IF EXISTS "workspace grant fence update" ON public.content_item;
DROP POLICY IF EXISTS "workspace grant fence insert" ON public.grain;
DROP POLICY IF EXISTS "workspace grant fence update" ON public.grain;
DROP FUNCTION IF EXISTS public.workspace_grant_holds(uuid);

CREATE OR REPLACE FUNCTION public.my_workspace_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  select workspace_id from public.workspace_member where user_id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.my_writable_workspace_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  select workspace_id from public.workspace_member
  where user_id = auth.uid() and role in ('writer', 'admin');
$$;
REVOKE ALL ON FUNCTION public.my_workspace_ids(), public.my_writable_workspace_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_workspace_ids(), public.my_writable_workspace_ids() TO authenticated;
COMMIT;
