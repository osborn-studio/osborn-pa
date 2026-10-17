BEGIN;
DELETE FROM account_erase_private.wrapped w WHERE w.public_fn = to_regprocedure('public.brain_daily_health(uuid)');
DROP FUNCTION IF EXISTS public.brain_daily_health(uuid);
DROP FUNCTION IF EXISTS account_erase_inner.brain_daily_health(uuid);
COMMIT;
