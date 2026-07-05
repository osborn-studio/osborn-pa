-- 0020-grain-vector-search.rollback.sql — undo 0020.
-- Leaves the `vector` extension installed (other objects may use it).
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0020-grain-vector-search.rollback.sql

begin;

drop function if exists search_grains_vector(uuid, text, int);
drop index if exists idx_grain_embedding;
alter table grain drop column if exists embedding;

commit;
