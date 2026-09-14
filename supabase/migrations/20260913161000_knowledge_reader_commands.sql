begin;
create table if not exists public.knowledge_reader_event (
  user_id uuid not null, event_uuid uuid not null, item_id uuid not null,
  action text not null, request jsonb not null, result jsonb not null, created_at timestamptz not null default now(),
  primary key(user_id,event_uuid),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete cascade
);
alter table public.knowledge_reader_event enable row level security;
revoke all on public.knowledge_reader_event from public,anon,authenticated;
grant all on public.knowledge_reader_event to service_role;

-- Called only by the server after authentication; user IDs never come from
-- browser payloads. Item lock serializes row creation and command updates.
create or replace function public.knowledge_reader_command(
  p_user uuid,p_item uuid,p_event uuid,p_action text,p_payload jsonb,p_expected_version bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_request jsonb; v_prior public.knowledge_reader_event; v_result jsonb;
  v_feedback public.knowledge_value_feedback; v_reading public.knowledge_reader_state;
  v_revision uuid; v_phase text; v_value integer; v_reasons text[];
begin
  if p_user is null or p_item is null or p_event is null or p_expected_version is null or p_expected_version<0
    or p_action is null or p_action not in ('value','complete','reopen','progress')
    or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>16384
  then raise exception 'INVALID_COMMAND' using errcode='22023'; end if;
  -- Serialize UUID reuse across different items as well as same-item writes.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user::text||p_event::text,0));
  perform 1 from public.content_item where user_id=p_user and id=p_item and removed_at is null for update;
  if not found then raise exception 'NOT_FOUND' using errcode='P0002'; end if;
  v_request:=jsonb_build_object('item',p_item,'action',p_action,'payload',p_payload,'expected_version',p_expected_version);
  select * into v_prior from public.knowledge_reader_event where user_id=p_user and event_uuid=p_event;
  if found then
    if v_prior.request<>v_request then raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001'; end if;
    return v_prior.result;
  end if;
  if p_action='value' then
    v_phase:=p_payload->>'phase';
    if v_phase is null or v_phase not in ('expectation','after_read') or jsonb_typeof(p_payload->'value') is distinct from 'number'
      or (p_payload->>'value')!~'^[0-9]{1,3}$' or (p_payload->>'value')::integer>100
    then raise exception 'INVALID_VALUE' using errcode='22023'; end if;
    v_value:=(p_payload->>'value')::integer;
    if p_payload ? 'reasons' and (jsonb_typeof(p_payload->'reasons')<>'array' or jsonb_array_length(p_payload->'reasons')>8) then
      raise exception 'INVALID_REASONS' using errcode='22023'; end if;
    if exists(select 1 from jsonb_array_elements(coalesce(p_payload->'reasons','[]')) r where jsonb_typeof(r)<>'string' or char_length(r#>>'{}')>120) then
      raise exception 'INVALID_REASONS' using errcode='22023'; end if;
    select coalesce(array_agg(r#>>'{}'),'{}') into v_reasons from jsonb_array_elements(coalesce(p_payload->'reasons','[]')) r;
    v_revision:=nullif(p_payload->>'based_on_revision_id','')::uuid;
    if v_revision is not null and not exists(select 1 from public.knowledge_content_revision where user_id=p_user and item_id=p_item and id=v_revision) then
      raise exception 'INVALID_REVISION' using errcode='22023'; end if;
    select * into v_feedback from public.knowledge_value_feedback where user_id=p_user and item_id=p_item and phase=v_phase;
    if coalesce(v_feedback.row_version,0)<>p_expected_version then
      raise exception 'VERSION_CONFLICT' using errcode='P0001',detail=jsonb_build_object('current_version',coalesce(v_feedback.row_version,0))::text; end if;
    insert into public.knowledge_value_feedback(user_id,item_id,phase,value,reasons,revision_id,row_version)
      values(p_user,p_item,v_phase,v_value,v_reasons,v_revision,p_expected_version+1)
      on conflict(user_id,item_id,phase) do update set value=excluded.value,reasons=excluded.reasons,revision_id=excluded.revision_id,row_version=excluded.row_version,updated_at=now()
      returning to_jsonb(knowledge_value_feedback) into v_result;
  else
    select * into v_reading from public.knowledge_reader_state where user_id=p_user and item_id=p_item;
    if coalesce(v_reading.row_version,0)<>p_expected_version then
      raise exception 'VERSION_CONFLICT' using errcode='P0001',detail=jsonb_build_object('current_version',coalesce(v_reading.row_version,0))::text; end if;
    if p_action='progress' then
      v_revision:=nullif(p_payload->>'revision_id','')::uuid;
      if v_revision is null or not exists(select 1 from public.knowledge_content_revision where user_id=p_user and item_id=p_item and id=v_revision) then
        raise exception 'INVALID_REVISION' using errcode='22023'; end if;
      if jsonb_typeof(p_payload->'anchor') is distinct from 'object' then raise exception 'INVALID_ANCHOR' using errcode='22023'; end if;
    end if;
    insert into public.knowledge_reader_state(user_id,item_id,opened_at,completed_at,progress_revision_id,progress_anchor,row_version)
      values(p_user,p_item,coalesce(v_reading.opened_at,now()),
        case when p_action='complete' then now() when p_action='reopen' then null else v_reading.completed_at end,
        case when p_action='progress' then v_revision else v_reading.progress_revision_id end,
        case when p_action='progress' then p_payload->'anchor' else v_reading.progress_anchor end,p_expected_version+1)
      on conflict(user_id,item_id) do update set opened_at=excluded.opened_at,completed_at=excluded.completed_at,
        progress_revision_id=excluded.progress_revision_id,progress_anchor=excluded.progress_anchor,row_version=excluded.row_version
      returning to_jsonb(knowledge_reader_state) into v_result;
  end if;
  insert into public.knowledge_reader_event(user_id,event_uuid,item_id,action,request,result) values(p_user,p_event,p_item,p_action,v_request,v_result);
  return v_result;
end $$;
revoke all on function public.knowledge_reader_command(uuid,uuid,uuid,text,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.knowledge_reader_command(uuid,uuid,uuid,text,jsonb,bigint) to service_role;
commit;
