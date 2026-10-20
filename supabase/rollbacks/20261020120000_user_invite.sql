-- Rollback of 20261020120000_user_invite.sql. Grants and spend limits already written for invited accounts
-- stay (they belong to those accounts); only the invite records, the trigger and the RPCs go.
BEGIN;
DROP TRIGGER IF EXISTS on_auth_user_profile_invite ON auth.users;
DROP FUNCTION IF EXISTS public.handle_new_user_invite();
DROP TRIGGER IF EXISTS on_auth_user_invite_erased ON auth.users;
DROP FUNCTION IF EXISTS public.handle_deleted_user_invite();
DELETE FROM account_erase_private.wrapped w
 WHERE w.public_fn IN (SELECT to_regprocedure(x) FROM unnest(ARRAY[
   'public.admin_invite_create(uuid,text,jsonb)', 'public.admin_invite_resend(uuid,uuid)', 'public.admin_invite_revoke(uuid,uuid)',
   'public.admin_invite_list(uuid)', 'public.invite_mark_accepted(uuid)']) x WHERE to_regprocedure(x) IS NOT NULL);
DROP FUNCTION IF EXISTS public.admin_invite_create(uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.admin_invite_resend(uuid, uuid);
DROP FUNCTION IF EXISTS public.admin_invite_revoke(uuid, uuid);
DROP FUNCTION IF EXISTS public.admin_invite_list(uuid);
DROP FUNCTION IF EXISTS public.invite_mark_accepted(uuid);
DROP FUNCTION IF EXISTS account_erase_inner.admin_invite_create(uuid, text, jsonb);
DROP FUNCTION IF EXISTS account_erase_inner.admin_invite_resend(uuid, uuid);
DROP FUNCTION IF EXISTS account_erase_inner.admin_invite_revoke(uuid, uuid);
DROP FUNCTION IF EXISTS account_erase_inner.admin_invite_list(uuid);
DROP FUNCTION IF EXISTS account_erase_inner.invite_mark_accepted(uuid);
DELETE FROM account_erase_private.exclusion e WHERE e.relation = to_regclass('public.user_invite');
DROP TABLE IF EXISTS public.user_invite;
COMMIT;
