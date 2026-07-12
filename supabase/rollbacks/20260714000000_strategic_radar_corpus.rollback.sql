-- Rollback for 20260714000000_strategic_radar_corpus.sql.
-- NOT in the db push ledger (rollback files are kept next to the migration
-- for operator use, applied manually when needed).
-- Both tables are greenfield — dropping them loses only baseline corpus data
-- created after the migration.

begin;

drop table if exists strategic_radar_corpus_links;
drop table if exists strategic_radar_corpus_documents;

commit;
