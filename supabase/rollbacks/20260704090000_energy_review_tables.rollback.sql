-- Rollback for 20260704090000_energy_review_tables.sql.
-- NOT in the db push ledger (rollback files are kept next to the
-- migration for operator use, applied manually when needed).
-- Both tables are Phase 2 greenfield — dropping them loses only
-- Energy/Review data created after the migration.

begin;

drop table if exists energy_entries;
drop table if exists reviews;

commit;
