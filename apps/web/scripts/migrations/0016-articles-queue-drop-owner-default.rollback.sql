-- 0016 rollback — restore the owner default. Only needed if the wiring
-- PR is being reverted and legacy enqueue() calls (no scope.userId) need
-- to keep working.

begin;

alter table articles_queue
  alter column user_id set default '9f250d89-20be-47bc-9e69-2d8e64ee88e9'::uuid;

commit;
