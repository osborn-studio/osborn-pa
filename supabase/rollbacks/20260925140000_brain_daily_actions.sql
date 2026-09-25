-- Destructive schema rollback for disposable validation or an explicitly approved
-- data-loss rollback only. Routine production rollback disables flags and retains
-- execution/results. Never run this automatically after collecting owner data.
begin;
set local lock_timeout='5s';
drop function public.brain_daily_access(uuid,text,jsonb);
drop function public.brain_reading_access(uuid,text,jsonb);
alter function brain_reading_private.reading_access_v3(uuid,text,jsonb) rename to brain_reading_access;
alter function brain_reading_private.brain_reading_access(uuid,text,jsonb) set schema public;
revoke all on function public.brain_reading_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_reading_access(uuid,text,jsonb) to service_role;
drop trigger withdraw_daily_action on brain_reading_private.action_draft;
drop function brain_reading_private.withdraw_daily_action();
drop trigger purge_daily_actions on brain_reading_private.account;
drop function brain_reading_private.purge_daily_actions();
drop table brain_reading_private.action_receipt;
drop table brain_reading_private.reading_action;
drop table brain_reading_private.daily_run;
commit;
