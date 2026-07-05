-- 0019-grain-lexical-search.rollback.sql — undo 0019.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0019-grain-lexical-search.rollback.sql

begin;

drop function if exists search_grains(uuid, text, int);
drop index if exists idx_grain_text_search;
alter table grain drop column if exists text_search;

commit;
