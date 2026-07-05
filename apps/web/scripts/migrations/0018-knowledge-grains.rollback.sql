-- 0018-knowledge-grains.rollback.sql — undo 0018.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0018-knowledge-grains.rollback.sql

begin;

drop table if exists grain;

commit;
