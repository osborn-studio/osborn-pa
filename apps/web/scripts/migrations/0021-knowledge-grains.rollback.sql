-- 0021-knowledge-grains.rollback.sql — undo 0021.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0021-knowledge-grains.rollback.sql

begin;

drop table if exists grain;

commit;
