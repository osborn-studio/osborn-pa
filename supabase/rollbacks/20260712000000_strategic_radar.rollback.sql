-- Rollback for 20260712000000_strategic_radar.sql.
-- NOT in the db push ledger (rollback files are kept next to the migration
-- for operator use, applied manually when needed).
-- All five tables are greenfield — dropping them loses only strategic radar
-- data created after the migration.

begin;

drop table if exists strategic_radar_decisions;
drop table if exists strategic_radar_insights;
drop table if exists strategic_radar_snapshots;
drop table if exists strategic_radar_runs;
drop table if exists strategic_radar_signals;

commit;
