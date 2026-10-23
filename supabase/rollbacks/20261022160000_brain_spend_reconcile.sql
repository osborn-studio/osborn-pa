BEGIN;
DELETE FROM account_erase_private.wrapped w WHERE w.public_fn = to_regprocedure('public.brain_spend_reconcile(uuid)');
DROP FUNCTION IF EXISTS public.brain_spend_reconcile(uuid);
DROP FUNCTION IF EXISTS account_erase_inner.brain_spend_reconcile(uuid);
DROP FUNCTION IF EXISTS public.brain_spend_reconcile_users();
COMMIT;
