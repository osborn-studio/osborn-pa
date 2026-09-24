-- Non-destructive pause. Keep clear/recovery and all epoch fences available.
begin;
set local lock_timeout='5s';
update brain_reading_private.policy set enabled=false,generation=generation+1 where singleton;
commit;
-- Also set BRAIN_READING_ENABLED=off on every application instance.
-- Never drop personal epoch/deletion fences during rollback.
