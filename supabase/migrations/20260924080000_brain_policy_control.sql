begin;
set local lock_timeout='5s';
alter table brain_reading_private.policy add column manifest_hash text not null default '6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753';
alter table brain_reading_private.policy add column runtime_generation bigint not null default 1;
alter table brain_reading_private.policy add column last_good text not null default 'a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02';
alter table brain_reading_private.policy add column operator_id uuid references auth.users(id) on delete set null;
alter table brain_reading_private.policy add column traffic_class text check(traffic_class in ('synthetic','personal'));
-- Deployment gate: a reviewed owner enrollment and activation procedure is required.
update brain_reading_private.policy set enabled=false,generation=generation+1,runtime_generation=greatest(1,(select coalesce(max(runtime_generation),1) from brain_reading_private.account));
create table brain_reading_private.policy_operation(
 actor uuid not null references auth.users(id) on delete cascade, runtime_generation bigint not null, id uuid not null,
 request jsonb not null, receipt jsonb not null, created_at timestamptz not null default now(),
 primary key(actor,runtime_generation,id)
);
create table brain_reading_private.policy_shadow(
 user_id uuid not null references auth.users(id) on delete cascade, epoch bigint not null, id uuid not null,
 request jsonb not null, metrics jsonb not null, traffic_class text not null,
 created_at timestamptz not null default now(), primary key(user_id,epoch,id)
);
alter table brain_reading_private.policy_operation enable row level security;
alter table brain_reading_private.policy_shadow enable row level security;
revoke all on brain_reading_private.policy_operation,brain_reading_private.policy_shadow from public,anon,authenticated,service_role;
-- Keep merged v1 behavior private. Dynamic PL/pgSQL recursion resolves the public wrapper.
alter function public.brain_reading_access(uuid,text,jsonb) set schema brain_reading_private;
alter function brain_reading_private.brain_reading_access(uuid,text,jsonb) rename to reading_access_v1;
revoke all on function brain_reading_private.reading_access_v1(uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.brain_reading_access(p_user uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare pol brain_reading_private.policy; response jsonb; e bigint;
begin
 -- All W4 reading/control transactions share one lock before legacy capture/account locks.
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 select * into pol from brain_reading_private.policy where singleton for update;
 if coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if (p_input->>'runtime_generation')::bigint<pol.runtime_generation or (p_action<>'restore' and (p_input->>'runtime_generation')::bigint<>pol.runtime_generation) then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action in ('snapshot','commit') and (p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753') then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
 if p_action='commit' and p_input#>>'{result,policy_artifact}' is distinct from pol.artifact then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 response:=brain_reading_private.reading_access_v1(p_user,p_action,p_input);
 if response->>'ok'='true' then
  if p_action='restore' and (p_input->>'runtime_generation')::bigint>pol.runtime_generation then
   update brain_reading_private.policy set enabled=false,generation=generation+1,runtime_generation=(p_input->>'runtime_generation')::bigint where singleton;
  end if;
  if p_action in ('clear_finish','restore') then
   select epoch into e from brain_reading_private.account where user_id=p_user;
   delete from brain_reading_private.policy_shadow where user_id=p_user and epoch<e;
  end if;
 end if;
 return response;
end $$;
revoke all on function public.brain_reading_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_reading_access(uuid,text,jsonb) to service_role;
create function public.brain_policy_access(p_actor uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare pol brain_reading_private.policy; acct brain_reading_private.account; rec brain_reading_private.policy_operation;
 shadow brain_reading_private.policy_shadow; req jsonb; receipt jsonb; metrics jsonb; pin jsonb;
 rid uuid; rg bigint; target text; k text; v numeric;
begin
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 if p_action='shadow_commit' then perform 1 from public.knowledge_capture_account where user_id=p_actor for update;end if;
 select * into pol from brain_reading_private.policy where singleton for update;
 if p_actor is null or pol.operator_id is distinct from p_actor then return jsonb_build_object('ok',false,'code','OPERATOR_REQUIRED');end if;
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>131072 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_action not in ('status','activate','rollback','pause','shadow_snapshot','shadow_get','shadow_commit') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_action<>'pause' and (coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' or (p_input->>'runtime_generation')::bigint<>pol.runtime_generation) then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action='status' then
  select * into acct from brain_reading_private.account where user_id=p_actor;
  return jsonb_build_object('ok',true,'generation',pol.generation,'runtime_generation',pol.runtime_generation,'active',pol.artifact,'last_good',pol.last_good,'enabled',pol.enabled,'manifest_hash',pol.manifest_hash,'traffic_class',pol.traffic_class,
   'shadows',case when acct.clearing is null then coalesce((select jsonb_agg(s) from (select sh.id,sh.metrics,sh.created_at,sh.request from brain_reading_private.policy_shadow sh where sh.user_id=p_actor and sh.epoch=acct.epoch and sh.traffic_class=pol.traffic_class and sh.created_at>now()-interval '30 days' order by sh.created_at desc limit 20) s),'[]'::jsonb) else '[]'::jsonb end);
 end if;
 if p_action in ('shadow_snapshot','shadow_get','shadow_commit') then
  if pol.traffic_class is null then return jsonb_build_object('ok',false,'code','TRAFFIC_CLASS_REQUIRED');end if;
  if coalesce(p_input->>'budget_minutes','') not in ('60','90','120') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  select * into acct from brain_reading_private.account where user_id=p_actor for update;
  if not found or acct.clearing is not null then return jsonb_build_object('ok',false,'code','CLEARING');end if;
  if coalesce(p_input->>'epoch','') !~ '^[1-9][0-9]{0,14}$' or (p_input->>'epoch')::bigint<>acct.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE');end if;
  if p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753' then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
  if acct.runtime_generation<>pol.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
  if p_action='shadow_snapshot' then return jsonb_build_object('ok',true,'state',acct.state,'write_revision',acct.write_revision,'generation',pol.generation,'artifact',pol.artifact,'sources',brain_reading_private.sources(p_actor),'as_of',clock_timestamp());end if;
  rid:=(p_input->>'request_id')::uuid;
  if rid is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  req:=jsonb_build_object('epoch',acct.epoch,'runtime_generation',pol.runtime_generation,'generation',p_input->'generation','budget_minutes',p_input->'budget_minutes','manifest_hash',pol.manifest_hash);
  select * into shadow from brain_reading_private.policy_shadow where user_id=p_actor and epoch=acct.epoch and id=rid;
  if found then
   if shadow.created_at<now()-interval '30 days' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
   if shadow.request is distinct from req then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
   return jsonb_build_object('ok',true,'replayed',true,'metrics',shadow.metrics,'id',rid);
  end if;
  if p_action='shadow_get' then return jsonb_build_object('ok',true,'metrics',null);end if;
  if (p_input->>'generation')::bigint is distinct from pol.generation or (p_input->>'write_revision')::bigint is distinct from acct.write_revision then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  if jsonb_typeof(p_input->'pins') is distinct from 'array' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  if jsonb_array_length(p_input->'pins')>100 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  for pin in select * from jsonb_array_elements(p_input->'pins') loop
   if brain_reading_private.source_authorized(p_actor,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT');end if;
  end loop;
  metrics:=p_input->'metrics';
  if jsonb_typeof(metrics) is distinct from 'object' or (select count(*) from jsonb_object_keys(metrics))<>9 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  for k in select jsonb_object_keys(metrics) loop
   if k not in ('baseline_count','candidate_count','overlap_count','position_changes','known_quality_count','baseline_ms','candidate_ms','model_calls','llm_cost_usd') or jsonb_typeof(metrics->k)<>'number' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   v:=(metrics->>k)::numeric;
   if v<0 or v<>trunc(v) or v>60000 or (k in ('model_calls','llm_cost_usd') and v<>0) or (k like '%count' or k='position_changes') and v>12 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  end loop;
  if (metrics->>'overlap_count')::numeric>least((metrics->>'baseline_count')::numeric,(metrics->>'candidate_count')::numeric) then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  delete from brain_reading_private.policy_shadow where user_id=p_actor and created_at<now()-interval '30 days';
  if (select count(*) from brain_reading_private.policy_shadow where user_id=p_actor and epoch=acct.epoch)>=200 then return jsonb_build_object('ok',false,'code','SHADOW_LIMIT');end if;
  insert into brain_reading_private.policy_shadow values(p_actor,acct.epoch,rid,req,metrics,pol.traffic_class,clock_timestamp());
  return jsonb_build_object('ok',true,'metrics',metrics,'id',rid,'replayed',false);
 end if;
 rid:=(p_input->>'request_id')::uuid;
 if rid is null or coalesce(p_input->>'reason','') not in ('owner_reviewed','baseline_recovery','owner_emergency') or coalesce(p_input->>'actor_kind','') not in ('control_bearer','owner_session') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_input->>'reason' is distinct from (case p_action when 'pause' then 'owner_emergency' when 'rollback' then 'baseline_recovery' else 'owner_reviewed' end) then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 rg:=pol.runtime_generation;
 req:=jsonb_build_object('action',p_action,'generation',p_input->'generation','runtime_generation',rg,'target',p_input->'target','manifest_hash',p_input->'manifest_hash','reason',p_input->'reason','actor_kind',p_input->'actor_kind');
 select * into rec from brain_reading_private.policy_operation where actor=p_actor and runtime_generation=rg and id=rid;
 if found then
  if rec.request is distinct from req then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
  return rec.receipt;
 end if;
 if p_action<>'pause' and (p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753') then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
 if p_action<>'pause' and (p_input->>'generation')::bigint is distinct from pol.generation then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
 target:=case when p_action='rollback' then pol.last_good when p_action='pause' then pol.artifact else p_input->>'target' end;
 if p_action<>'pause' and target not in ('a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02','3d291fe24f326b9919f94d491daad0ed7e95ea968c68a461ca88528811f793ae') then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 if target is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 update brain_reading_private.policy set artifact=target,generation=generation+1,enabled=case when p_action='pause' then false else enabled end where singleton;
 receipt:=jsonb_build_object('ok',true,'request_id',rid,'generation',pol.generation+1,'runtime_generation',rg,'active',target,'enabled',case when p_action='pause' then false else pol.enabled end);
 insert into brain_reading_private.policy_operation values(p_actor,rg,rid,req,receipt,clock_timestamp());
 return receipt;
end $$;
revoke all on function public.brain_policy_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_policy_access(uuid,text,jsonb) to service_role;
commit;
