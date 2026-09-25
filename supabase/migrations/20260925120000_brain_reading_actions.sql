begin;
set local lock_timeout='5s';
create table brain_reading_private.action_draft (
 user_id uuid not null references auth.users(id), epoch bigint not null, id uuid not null,
 revision bigint not null, plan_id uuid not null, pin jsonb not null,
 text text not null check((status='deleted' and text='') or (length(btrim(text))>0 and length(text)<=2000)),
 status text not null check(status in ('draft','accepted','dismissed','deleted')),
 confirmation_required boolean not null default false, accepted_at timestamptz, updated_at timestamptz not null default now(),
 request_id uuid not null, request jsonb not null,
 primary key(user_id,epoch,id)
);
alter table brain_reading_private.action_draft enable row level security;
revoke all on brain_reading_private.action_draft from public,anon,authenticated,service_role;
-- Clear and restore reconciliation erase action text together with personal state.
create function brain_reading_private.clear_actions() returns trigger language plpgsql
set search_path=pg_catalog,pg_temp as $$
begin
 if new.epoch<>old.epoch then delete from brain_reading_private.action_draft where user_id=new.user_id;
 elsif new.runtime_generation<>old.runtime_generation then
  -- A backup may precede withdrawal of intent. Never resurrect acceptance.
  update brain_reading_private.action_draft set status='draft',accepted_at=null,confirmation_required=true,revision=revision+1,request_id=gen_random_uuid(),request='{}'::jsonb where user_id=new.user_id and status<>'deleted';
 end if;
 return new;
end $$;
revoke all on function brain_reading_private.clear_actions() from public,anon,authenticated,service_role;
create trigger clear_actions after update of epoch,runtime_generation on brain_reading_private.account for each row execute function brain_reading_private.clear_actions();
alter function public.brain_reading_access(uuid,text,jsonb) set schema brain_reading_private;
alter function brain_reading_private.brain_reading_access(uuid,text,jsonb) rename to reading_access_v2;
revoke all on function brain_reading_private.reading_access_v2(uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.brain_reading_access(p_user uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare response jsonb; row brain_reading_private.action_draft; pl brain_reading_private.plan;
 pin jsonb; src jsonb; result jsonb:='[]'; omitted integer:=0; e bigint; rev bigint;
begin
 if p_action not in ('actions_list','actions_save','actions_delete') then return brain_reading_private.reading_access_v2(p_user,p_action,p_input);end if;
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 -- Same ordering as reading/control: global policy lock, capture lock, account.
 perform 1 from brain_reading_private.policy where singleton for update;
 perform 1 from public.knowledge_capture_account where user_id=p_user for update;
 response:=brain_reading_private.reading_access_v2(p_user,'state',p_input);
 if response->>'ok' is distinct from 'true' then return response;end if;
 if response ? 'clearing' then return jsonb_build_object('ok',false,'code','CLEARING');end if;
 if response->>'policy_enabled' is distinct from 'true' then return jsonb_build_object('ok',false,'code','POLICY_DISABLED');end if;
 e:=(p_input->>'epoch')::bigint;
 if p_action='actions_list' then
  for row in select * from brain_reading_private.action_draft where user_id=p_user and epoch=e and status<>'deleted' order by updated_at desc,id loop
   src:=brain_reading_private.source_authorized(p_user,row.pin);
   if src is null then omitted:=omitted+1;result:=result||jsonb_build_array(jsonb_build_object('id',row.id,'revision',row.revision,'unavailable',true));continue;end if;
   result:=result||jsonb_build_array(jsonb_build_object('id',row.id,'revision',row.revision,'plan_id',row.plan_id,'canonical_id',row.pin->>'canonical_id','text',row.text,'status',row.status,'confirmation_required',row.confirmation_required,'accepted_at',row.accepted_at,'updated_at',row.updated_at,'saved_id',src->>'saved_id','title',src->>'title'));
  end loop;
  return jsonb_build_object('ok',true,'actions',result,'unavailable_count',omitted);
 end if;
 if p_action='actions_delete' then
  select * into row from brain_reading_private.action_draft where user_id=p_user and epoch=e and id=(p_input->>'action_id')::uuid;
  if row.id is null then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  if row.request_id=(p_input->>'request_id')::uuid and row.request=p_input then return jsonb_build_object('ok',true,'replayed',true);end if;
  if row.status='deleted' or row.revision is distinct from (p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  -- Minimal CAS tombstone prevents a stale create/delete request resurrecting text.
  update brain_reading_private.action_draft set status='deleted',text='',pin='{}',accepted_at=null,confirmation_required=false,revision=revision+1,request_id=(p_input->>'request_id')::uuid,request=p_input,updated_at=clock_timestamp() where user_id=p_user and epoch=e and id=row.id;
  return jsonb_build_object('ok',true,'replayed',false);
 end if;
 if jsonb_typeof(p_input->'text') is distinct from 'string' or length(btrim(p_input->>'text'))=0 or length(p_input->>'text')>2000
  or coalesce(p_input->>'status','') not in ('draft','accepted','dismissed') or coalesce(p_input->>'expected_revision','') !~ '^[0-9]{1,15}$'
  or coalesce(p_input->>'action_id','') !~ '^[0-9a-fA-F-]{36}$' or coalesce(p_input->>'request_id','') !~ '^[0-9a-fA-F-]{36}$'
  or coalesce(p_input->>'plan_id','') !~ '^[0-9a-fA-F-]{36}$' or coalesce(p_input->>'canonical_id','') !~ '^[0-9a-fA-F-]{36}$'
 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 select * into row from brain_reading_private.action_draft where user_id=p_user and epoch=e and id=(p_input->>'action_id')::uuid;
 if row.id is not null then
  if row.status='deleted' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  pin:=row.pin;
  if row.plan_id is distinct from (p_input->>'plan_id')::uuid or pin->>'canonical_id' is distinct from p_input->>'canonical_id' then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT');end if;
 else
  if p_input->>'status'<>'draft' or (p_input->>'expected_revision')::bigint<>0 then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  if (select count(*) from brain_reading_private.action_draft where user_id=p_user and epoch=e and status<>'deleted')>=100 then return jsonb_build_object('ok',false,'code','STATE_LIMIT');end if;
  select * into pl from brain_reading_private.plan where user_id=p_user and epoch=e and id=(p_input->>'plan_id')::uuid;
  if pl.id is null or pl.served_at<clock_timestamp()-interval '30 days' or pl.result->>'expired'='true' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  select p into pin from jsonb_array_elements(pl.pins) p where p->>'canonical_id'=p_input->>'canonical_id'
   and exists(select 1 from jsonb_array_elements(pl.result->'selected') s where s->>'canonical_id'=p->>'canonical_id' and s->>'version_id'=p->>'version_id');
 end if;
 if pin is null or brain_reading_private.source_authorized(p_user,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
 if row.id is not null and row.request_id=(p_input->>'request_id')::uuid then
  if row.request<>p_input then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
  return jsonb_build_object('ok',true,'revision',row.revision,'replayed',true);
 end if;
 if coalesce(row.revision,0)<>(p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
 if p_input->>'status'='accepted' and row.text is distinct from p_input->>'text' then return jsonb_build_object('ok',false,'code','ACTION_REOPEN_REQUIRED');end if;
 -- Accepted wording is immutable until explicitly returned to draft.
 if row.status='accepted' and (p_input->>'status')<>'draft' and row.text is distinct from p_input->>'text' then return jsonb_build_object('ok',false,'code','ACTION_REOPEN_REQUIRED');end if;
 if row.status='dismissed' and p_input->>'status'='accepted' then return jsonb_build_object('ok',false,'code','ACTION_REOPEN_REQUIRED');end if;
 rev:=coalesce(row.revision,0)+1;
 insert into brain_reading_private.action_draft values(p_user,e,(p_input->>'action_id')::uuid,rev,(p_input->>'plan_id')::uuid,pin,p_input->>'text',p_input->>'status',false,case when p_input->>'status'='accepted' then coalesce(row.accepted_at,clock_timestamp()) end,clock_timestamp(),(p_input->>'request_id')::uuid,p_input)
 on conflict(user_id,epoch,id) do update set revision=excluded.revision,text=excluded.text,status=excluded.status,accepted_at=excluded.accepted_at,confirmation_required=false,updated_at=excluded.updated_at,request_id=excluded.request_id,request=excluded.request;
 return jsonb_build_object('ok',true,'revision',rev,'replayed',false);
end $$;
revoke all on function public.brain_reading_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_reading_access(uuid,text,jsonb) to service_role;
commit;
