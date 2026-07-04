-- 0015-multi-tenant-tables.rollback.sql — drop the four PR5 tables.
--
-- Only safe while these tables are still unused by the app. Any row of
-- real user data (api_tokens most notably) is lost — export first if the
-- flip has already happened.

begin;

drop table if exists audit_log;
drop table if exists channel_identities;
drop table if exists api_tokens;
drop table if exists user_settings;

commit;
