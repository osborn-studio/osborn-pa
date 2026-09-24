-- Disable automation first. Preserve exposure/receipt data and pruning.
begin;
select pg_advisory_xact_lock(18673921,4);
update brain_reading_private.learning_config set enabled=false;
revoke execute on function public.brain_learning_access(uuid,text,jsonb) from service_role;
commit;
-- Before running this SQL, use the existing policy-control rollback action
-- (baseline_recovery with current generation) and verify active=last_good.
-- This permission rollback intentionally does not invent a deployable artifact.
