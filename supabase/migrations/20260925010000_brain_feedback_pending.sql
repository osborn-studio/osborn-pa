-- Additive worker-only inbox. Existing per-job receipt protocol remains authoritative.
begin;
set local lock_timeout='5s';
create index if not exists brain_feedback_owner_delivery on brain_machine_private.feedback(user_id,created_at,event_id);
create or replace function public.brain_machine_feedback_pending(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
 if p_user is null or coalesce(p_action,'') not in ('feedback_pending','feedback_replay') or (p_action='feedback_pending' and p_input is distinct from '{}'::jsonb) or (p_action='feedback_replay' and (jsonb_typeof(p_input) is distinct from 'object' or not (p_input ? 'after_event_id') or p_input - 'after_event_id' <> '{}'::jsonb or (p_input->'after_event_id' <> 'null'::jsonb and coalesce(p_input->>'after_event_id','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'))) then
  return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT');
 end if;
 if p_action='feedback_replay' then
  select coalesce(jsonb_agg(to_jsonb(x) order by x.event_id),'[]'::jsonb) into result from (
   select f.event_id,f.user_id,f.job_id,f.revision,f.value,r.receipt_id
   from brain_machine_private.feedback f
   join brain_machine_private.job j on j.id=f.job_id and j.user_id=p_user
   join brain_machine_private.feedback_receipt r on r.event_id=f.event_id
   where f.user_id=p_user and ((p_input->>'after_event_id') is null or f.event_id>(p_input->>'after_event_id')::uuid)
   order by f.event_id limit 20
  ) x;
  return jsonb_build_object('ok',true,'events',result);
 end if;
 -- Immutable decisions may be delivered after job withdrawal, exactly as in the
 -- existing per-job outbox. This exports no original or analysis and grants no
 -- permission to process the article. ACK, not a cursor, removes pending events.
 select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at,x.event_id),'[]'::jsonb) into result from (
  select f.event_id,f.user_id,f.job_id,f.revision,f.value,f.created_at
  from brain_machine_private.feedback f
  join brain_machine_private.job j on j.id=f.job_id and j.user_id=p_user
  where f.user_id=p_user and not exists (
   select 1 from brain_machine_private.feedback_receipt r where r.event_id=f.event_id
  ) order by f.created_at,f.event_id limit 20
 ) x;
 return jsonb_build_object('ok',true,'events',result);
end $$;
revoke all on function public.brain_machine_feedback_pending(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_machine_feedback_pending(uuid,text,jsonb) to service_role;
commit;
