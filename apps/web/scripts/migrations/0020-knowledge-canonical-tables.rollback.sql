-- 0020-knowledge-canonical-tables.rollback.sql — undo 0020.
--
-- Drops the two canonical tables. source_asset first (it FKs content_item).
-- saved_urls / articles_queue are never touched by 0017, so nothing else
-- needs restoring.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0020-knowledge-canonical-tables.rollback.sql

begin;

drop table if exists source_asset;
drop table if exists content_item;

commit;
