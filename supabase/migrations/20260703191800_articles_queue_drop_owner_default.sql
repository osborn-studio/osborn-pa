-- 0016-articles-queue-drop-owner-default.sql — remove the owner escape hatch.
--
-- 0014 shipped articles_queue.user_id with `default '<owner uuid>'` so
-- existing enqueue() calls kept working while the wiring PR was in
-- flight. That wiring is done — enqueue() and every caller now pass a
-- scope carrying userId — so the default can go. After this migration,
-- any INSERT into articles_queue without a user_id fails, which is
-- exactly the loud failure we want once RLS is on.
--
-- Apply this AFTER the wiring PR is deployed to prod. If a hotfix
-- deploy has to revert the wiring, run the paired rollback first so
-- legacy code paths do not start throwing.

begin;

alter table articles_queue alter column user_id drop default;

commit;

-- Verify:
--   select column_default from information_schema.columns
--    where table_name = 'articles_queue' and column_name = 'user_id';
--   -- expect NULL
