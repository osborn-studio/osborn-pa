-- 0013-multi-tenant-flip.rollback.sql — reverse the RLS flip.
--
-- Use only if MULTI_TENANT_READS is being flipped OFF at the same time,
-- otherwise the app will keep filtering by session while the DB stops
-- enforcing it — inconsistent but not dangerous. Data is untouched;
-- user_id columns and backfilled values remain.

begin;

drop policy if exists "own goals"     on goals;
drop policy if exists "own events"    on calendar_events;
drop policy if exists "own knowledge" on saved_urls;
drop policy if exists "own app_state" on app_state;

alter table goals           disable row level security;
alter table calendar_events disable row level security;
alter table saved_urls      disable row level security;
alter table app_state       disable row level security;

commit;
