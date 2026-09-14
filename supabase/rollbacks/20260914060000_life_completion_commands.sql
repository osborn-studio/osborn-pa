-- Empty-use structural rollback only. Once commands run, disable their callers
-- and retain the ledger/provenance; dropping them would erase replay/reopen safety.
begin;
-- Exclude in-flight RPCs and direct writes before checking emptiness.
lock table public.goals,public.calendar_events,public.goal_event_links,public.life_completion_commands in access exclusive mode;
do $$ begin
  if exists(select 1 from public.life_completion_commands)
    or exists(select 1 from public.goals where previous_work_status is not null
      or reopened_from is not null or completion_event_uuid is not null)
    or exists(select 1 from public.calendar_events where completion_event_uuid is not null)
  then raise exception 'refusing structural rollback of nonempty life completion commands'; end if;
end $$;
drop function public.life_complete_command(uuid,text,uuid,boolean,uuid,timestamptz,boolean);
drop table public.life_completion_commands;
drop trigger zz_life_completion_updated_at on public.goals;
drop trigger zz_life_completion_updated_at on public.calendar_events;
drop function public.life_completion_updated_at();
alter table public.goal_event_links drop constraint life_completion_link_goal_owner_fk,
  drop constraint life_completion_link_event_owner_fk;
drop index public.life_completion_goals_owner_id;
drop index public.life_completion_events_owner_id;
alter table public.goals drop column previous_work_status,drop column reopened_from,drop column completion_event_uuid;
alter table public.calendar_events drop column completion_event_uuid;
commit;
