begin;
set local lock_timeout='5s';
create table brain_reading_private.daily_run(
 user_id uuid not null references auth.users(id) on delete cascade,
 epoch bigint not null, runtime_generation bigint not null, day date not null,
 plan_id uuid not null, attempt uuid not null, status text not null check(status in ('running','ready','failed')),
 error_code text, started_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 primary key(user_id,epoch,runtime_generation,day)
);
create table brain_reading_private.reading_action(
 user_id uuid not null references auth.users(id) on delete cascade, epoch bigint not null,
 id uuid not null default gen_random_uuid(), draft_id uuid not null, task_status text not null default 'todo' check(task_status in ('todo','done')),
 pin jsonb not null, plan_id uuid not null, title text not null,
 suspended boolean not null default false, result text, revision bigint not null default 0, completed_at timestamptz, created_at timestamptz not null default now(),
 primary key(user_id,epoch,id), unique(user_id,epoch,draft_id)
);

create table brain_reading_private.action_receipt(
 user_id uuid not null references auth.users(id) on delete cascade, epoch bigint not null,
 runtime_generation bigint not null, request_id uuid not null, request jsonb not null, action_id uuid not null,
 primary key(user_id,epoch,runtime_generation,request_id)
);
alter table brain_reading_private.daily_run enable row level security;
alter table brain_reading_private.reading_action enable row level security;
alter table brain_reading_private.action_receipt enable row level security;
revoke all on brain_reading_private.daily_run,brain_reading_private.reading_action,brain_reading_private.action_receipt from public,anon,authenticated,service_role;

-- Execution remains in the Reader ledger boundary. No private text is copied to
-- general-purpose tasks (whose APIs do not reconcile the independent ledger).
-- A clear applies to the entire reading-created action chain, including task text.
-- Epoch restoration runs this same purge, before any new request is served.
create function brain_reading_private.purge_daily_actions() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if new.epoch<>old.epoch or (new.clearing is not null and old.clearing is null) then
  delete from brain_reading_private.reading_action where user_id=new.user_id;
  delete from brain_reading_private.action_receipt where user_id=new.user_id;
  delete from brain_reading_private.daily_run where user_id=new.user_id;
 elsif new.runtime_generation<>old.runtime_generation then
  delete from brain_reading_private.daily_run where user_id=new.user_id;
  delete from brain_reading_private.action_receipt where user_id=new.user_id;
 end if;
 return new;
end $$;
revoke all on function brain_reading_private.purge_daily_actions() from public,anon,authenticated,service_role;
create trigger purge_daily_actions after update on brain_reading_private.account for each row execute function brain_reading_private.purge_daily_actions();


create function brain_reading_private.withdraw_daily_action() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if tg_op='UPDATE' and new.confirmation_required then
  update brain_reading_private.reading_action set suspended=true,revision=revision+1 where user_id=old.user_id and epoch=old.epoch and draft_id=old.id and not suspended;
  return null;
 end if;
 if tg_op='DELETE' or new.status<>'accepted' or new.confirmation_required then
  delete from brain_reading_private.action_receipt r using brain_reading_private.reading_action a where a.user_id=old.user_id and a.epoch=old.epoch and a.draft_id=old.id and r.user_id=a.user_id and r.epoch=a.epoch and r.action_id=a.id;
  delete from brain_reading_private.reading_action where user_id=old.user_id and epoch=old.epoch and draft_id=old.id;
 end if;
 return null;
end $$;
revoke all on function brain_reading_private.withdraw_daily_action() from public,anon,authenticated,service_role;
create trigger withdraw_daily_action after update or delete on brain_reading_private.action_draft for each row execute function brain_reading_private.withdraw_daily_action();

create function public.brain_daily_access(p_user uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp set timezone='UTC' as $$
declare st jsonb; loaded jsonb; v_pin jsonb; run brain_reading_private.daily_run; act brain_reading_private.reading_action;
 draft brain_reading_private.action_draft; rec brain_reading_private.action_receipt; e bigint; rg bigint; req uuid; items jsonb; today date:=current_date;
begin
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 if p_user is null or jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>16384
 or coalesce(p_input->>'epoch','')!~'^[1-9][0-9]{0,14}$' or coalesce(p_input->>'runtime_generation','')!~'^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 e:=(p_input->>'epoch')::bigint;rg:=(p_input->>'runtime_generation')::bigint;
 perform 1 from brain_reading_private.policy where singleton for update;
 perform 1 from public.knowledge_capture_account where user_id=p_user for update;
 st:=public.brain_reading_access(p_user,'state',p_input);
 if st->>'ok' is distinct from 'true' then return st;end if;
 if st->'clearing' is not null then return jsonb_build_object('ok',false,'code','CLEARING');end if;
 if (st#>>'{state,profile,epoch}')::bigint is distinct from e then return jsonb_build_object('ok',false,'code','EPOCH_STALE');end if;
 if (st->>'runtime_generation')::bigint is distinct from rg then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if st->>'policy_enabled' is distinct from 'true' then return jsonb_build_object('ok',false,'code','POLICY_DISABLED');end if;
 if p_action in ('daily_start','daily_finish') then
  if coalesce(p_input->>'attempt','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  select * into run from brain_reading_private.daily_run where user_id=p_user and epoch=e and runtime_generation=rg and ((p_action='daily_start' and day=today) or (p_action='daily_finish' and attempt=(p_input->>'attempt')::uuid)) for update;
  if p_action='daily_start' then
   if found and (run.status='ready' or (run.status='running' and run.started_at>now()-interval '2 minutes')) then
    return jsonb_build_object('ok',true,'run',to_jsonb(run)-'user_id','claimed',false);
   end if;
   delete from brain_reading_private.daily_run where user_id=p_user and day<today-30;
   insert into brain_reading_private.daily_run(user_id,epoch,runtime_generation,day,plan_id,attempt,status)
    values(p_user,e,rg,today,gen_random_uuid(),(p_input->>'attempt')::uuid,'running')
    on conflict(user_id,epoch,runtime_generation,day) do update set attempt=excluded.attempt,status='running',error_code=null,started_at=now(),updated_at=now()
    returning * into run;
  else
   if coalesce(p_input->>'plan_id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   if run.user_id is null or run.attempt is distinct from (p_input->>'attempt')::uuid or run.plan_id is distinct from (p_input->>'plan_id')::uuid then return jsonb_build_object('ok',false,'code','DAILY_STALE');end if;
   if p_input->>'status' not in ('ready','failed') or p_input->>'status' is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   if p_input->>'status'='ready' then
    loaded:=public.brain_reading_access(p_user,'load',p_input);
    if loaded->>'ok' is distinct from 'true' or loaded->'plan' is null or loaded->'plan'='null'::jsonb then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
   end if;
   update brain_reading_private.daily_run set status=p_input->>'status',error_code=case when p_input->>'status'='failed' then case when p_input->>'error_code' in ('POLICY_TIMEOUT','SOURCE_CONFLICT','REVISION_CONFLICT','POLICY_DISABLED','LEDGER_UNAVAILABLE') then p_input->>'error_code' else 'READING_UNAVAILABLE' end else null end,updated_at=now()
    where user_id=p_user and epoch=e and runtime_generation=rg and day=run.day returning * into run;
  end if;
  return jsonb_build_object('ok',true,'run',to_jsonb(run)-'user_id','claimed',p_action='daily_start');
 end if;
 if p_action in ('action_create','action_complete') then
  if coalesce(p_input->>'request_id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  req:=(p_input->>'request_id')::uuid;
  select * into rec from brain_reading_private.action_receipt where user_id=p_user and epoch=e and runtime_generation=rg and request_id=req;
  if found then
   if rec.request is distinct from (p_input||jsonb_build_object('action',p_action)) then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
   if not exists(select 1 from brain_reading_private.reading_action where user_id=p_user and epoch=e and id=rec.action_id and not suspended) then return jsonb_build_object('ok',false,'code','ACTION_GONE');end if;
   return jsonb_build_object('ok',true,'action_id',rec.action_id,'replayed',true);
  end if;
  if (select count(*) from brain_reading_private.action_receipt where user_id=p_user)>=5000 then return jsonb_build_object('ok',false,'code','STATE_LIMIT');end if;
  if p_action='action_create' then
   if p_input->'confirmed' is distinct from 'true'::jsonb or coalesce(p_input->>'draft_id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' or coalesce(p_input->>'expected_revision','')!~'^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   select * into draft from brain_reading_private.action_draft where user_id=p_user and epoch=e and id=(p_input->>'draft_id')::uuid;
   if not found or draft.status<>'accepted' or draft.confirmation_required then return jsonb_build_object('ok',false,'code','ACTION_CONFIRMATION_REQUIRED');end if;
   if draft.revision<>(p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
   v_pin:=draft.pin;
   if brain_reading_private.source_authorized(p_user,v_pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
   select * into act from brain_reading_private.reading_action where user_id=p_user and epoch=e and draft_id=draft.id;
   if not found then
    insert into brain_reading_private.reading_action(user_id,epoch,draft_id,pin,plan_id,title) values(p_user,e,draft.id,v_pin,draft.plan_id,draft.text) returning * into act;
   elsif act.suspended then
    update brain_reading_private.reading_action set suspended=false,revision=revision+1 where user_id=p_user and epoch=e and id=act.id returning * into act;
   end if;
  else
   if coalesce(p_input->>'action_id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' or coalesce(p_input->>'expected_revision','')!~'^[0-9]{1,15}$' or jsonb_typeof(p_input->'result') is distinct from 'string' or length(btrim(p_input->>'result')) not between 1 and 2000 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   select * into act from brain_reading_private.reading_action where user_id=p_user and epoch=e and id=(p_input->>'action_id')::uuid for update;
   if not found then return jsonb_build_object('ok',false,'code','ACTION_GONE');end if;
   if act.suspended then return jsonb_build_object('ok',false,'code','ACTION_CONFIRMATION_REQUIRED');end if;
   if act.revision<>(p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
   if brain_reading_private.source_authorized(p_user,act.pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
   update brain_reading_private.reading_action set task_status='done',result=btrim(p_input->>'result'),revision=revision+1,completed_at=now() where user_id=p_user and epoch=e and id=act.id returning * into act;
  end if;
  insert into brain_reading_private.action_receipt values(p_user,e,rg,req,p_input||jsonb_build_object('action',p_action),act.id);
  return jsonb_build_object('ok',true,'action_id',act.id);
 end if;
 if p_action='loop_state' then
  select * into run from brain_reading_private.daily_run where user_id=p_user and epoch=e and runtime_generation=rg and day=today;
  select coalesce(jsonb_agg(case when a.suspended then jsonb_build_object('id',a.id,'draft_id',a.draft_id,'suspended',true) when src.v is null then jsonb_build_object('id',a.id,'draft_id',a.draft_id,'unavailable',true) else jsonb_build_object('id',a.id,'draft_id',a.draft_id,'title',a.title,'result',a.result,'revision',a.revision,'completed_at',a.completed_at,'task_status',a.task_status,'saved_id',src.v->>'saved_id','read',coalesce(st#>'{state,presentation,completed_hashes}','[]'::jsonb) ? (a.pin->>'body_hash'),'value',st#>array['state','values',a.pin->>'body_hash','value']) end order by a.created_at desc),'[]'::jsonb) into items
  from brain_reading_private.reading_action a
  left join lateral(select brain_reading_private.source_authorized(p_user,a.pin) v) src on true where a.user_id=p_user and a.epoch=e;
  return jsonb_build_object('ok',true,'run',case when run.user_id is null then null else to_jsonb(run)-'user_id' end,'actions',items);
 end if;
 return jsonb_build_object('ok',false,'code','INVALID_INPUT');
end $$;
revoke all on function public.brain_daily_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_daily_access(uuid,text,jsonb) to service_role;

-- Withdrawal warnings must survive a disabled loop flag or failed loop_state.
-- Decorate the existing owner/ledger-gated draft list without exposing result text.
alter function public.brain_reading_access(uuid,text,jsonb) set schema brain_reading_private;
alter function brain_reading_private.brain_reading_access(uuid,text,jsonb) rename to reading_access_v3;
revoke all on function brain_reading_private.reading_access_v3(uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.brain_reading_access(p_user uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare response jsonb; decorated jsonb;
begin
 response:=brain_reading_private.reading_access_v3(p_user,p_action,p_input);
 if p_action='actions_list' and response->>'ok'='true' then
  select coalesce(jsonb_agg(d.value||jsonb_build_object('has_execution',a.id is not null,'execution_suspended',coalesce(a.suspended,false)) order by d.ordinality),'[]'::jsonb) into decorated
  from jsonb_array_elements(response->'actions') with ordinality d(value,ordinality)
  left join brain_reading_private.reading_action a on a.user_id=p_user and a.epoch=(p_input->>'epoch')::bigint and a.draft_id=(d.value->>'id')::uuid;
  response:=jsonb_set(response,'{actions}',decorated);
 end if;
 return response;
end $$;
revoke all on function public.brain_reading_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_reading_access(uuid,text,jsonb) to service_role;

commit;
