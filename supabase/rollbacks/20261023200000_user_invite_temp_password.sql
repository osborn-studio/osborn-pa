-- Rollback of 20261023200000_user_invite_temp_password.sql: drop the two RPCs and their wrapper records.
BEGIN;
DELETE FROM account_erase_private.wrapped w
 WHERE w.public_fn IN (to_regprocedure('public.admin_invite_password_begin(uuid,uuid)'), to_regprocedure('public.admin_invite_password_issued(uuid,uuid)'));
DROP FUNCTION IF EXISTS public.admin_invite_password_begin(uuid, uuid);
DROP FUNCTION IF EXISTS public.admin_invite_password_issued(uuid, uuid);
DROP FUNCTION IF EXISTS account_erase_inner.admin_invite_password_begin(uuid, uuid);
DROP FUNCTION IF EXISTS account_erase_inner.admin_invite_password_issued(uuid, uuid);
COMMIT;
