begin;
set local lock_timeout='5s';
create table brain_reading_private.learning_config(singleton boolean primary key default true check(singleton),enabled boolean not null default false,disabled_reason text);
insert into brain_reading_private.learning_config values(true,false,'default_off');
create table brain_reading_private.exposure(
 user_id uuid not null references auth.users(id) on delete cascade,epoch bigint not null,
 plan_id uuid not null,body_hash text not null check(body_hash ~ '^[a-f0-9]{64}$'),
 observed_at timestamptz not null default now(),primary key(user_id,epoch,plan_id,body_hash)
);
alter table brain_reading_private.learning_config enable row level security;
alter table brain_reading_private.exposure enable row level security;
revoke all on brain_reading_private.learning_config,brain_reading_private.exposure from public,anon,authenticated,service_role;
-- Wilson bounds, not a claim of causal treatment benefit. Insufficient evidence => hold.
create function brain_reading_private.wilson(k numeric,n numeric,z numeric) returns numeric
language sql immutable set search_path=pg_catalog,pg_temp as $$
 select case when n<=0 then null else (k/n+1.96*1.96/(2*n)+z*sqrt((k/n)*(1-k/n)/n+1.96*1.96/(4*n*n)))/(1+1.96*1.96/n) end
$$;
revoke all on function brain_reading_private.wilson(numeric,numeric,numeric) from public,anon,authenticated,service_role;
create function public.brain_learning_access(p_actor uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare pol brain_reading_private.policy; acct brain_reading_private.account;
 pl brain_reading_private.plan; pin jsonb; cfg boolean; stats jsonb; b jsonb; c jsonb;
 target text; decision text:='hold'; receipt jsonb; op brain_reading_private.policy_operation;
 baseline constant text:='a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02';
 candidate constant text:='3d291fe24f326b9919f94d491daad0ed7e95ea968c68a461ca88528811f793ae';
begin
 -- Status is a read-only hint, not authority. Mutations revalidate under locks.
 if p_action='status' then
  select * into pol from brain_reading_private.policy where singleton;
  select * into acct from brain_reading_private.account where user_id=p_actor;
  select enabled into cfg from brain_reading_private.learning_config where singleton;
  return jsonb_build_object('ok',true,'learning_disabled_reason',(select disabled_reason from brain_reading_private.learning_config where singleton),'learning_enabled',coalesce(pol.operator_id=p_actor and acct.clearing is null and acct.runtime_generation=pol.runtime_generation and (p_input->>'runtime_generation')::bigint=pol.runtime_generation and cfg and pol.enabled and pol.traffic_class='personal' and acct.state#>>'{profile,personalization_enabled}'='true',false));
 end if;
 perform set_config('lock_timeout','5s',true);perform pg_advisory_xact_lock(18673921,4);
 select * into pol from brain_reading_private.policy where singleton for update;
 select * into acct from brain_reading_private.account where user_id=p_actor for update;
 select enabled into cfg from brain_reading_private.learning_config where singleton;
 if pol.operator_id is distinct from p_actor or acct.user_id is null or acct.clearing is not null then return jsonb_build_object('ok',false,'code','OPERATOR_REQUIRED');end if;
 if (p_input->>'runtime_generation')::bigint is distinct from pol.runtime_generation or acct.runtime_generation<>pol.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action='configure' then
  if jsonb_typeof(p_input->'enabled') is distinct from 'boolean' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  select * into op from brain_reading_private.policy_operation where actor=p_actor and runtime_generation=pol.runtime_generation and id=(p_input->>'request_id')::uuid;
  if op.id is not null then
   if op.request<>p_input then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
   return op.receipt;
  end if;
  if (p_input->>'generation')::bigint is distinct from pol.generation then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  update brain_reading_private.learning_config set enabled=(p_input->>'enabled')::boolean,disabled_reason=case when (p_input->>'enabled')::boolean then null else 'operator_disabled' end where singleton;
  update brain_reading_private.policy set generation=generation+1 where singleton;
  receipt:=jsonb_build_object('ok',true,'generation',pol.generation+1,'learning_enabled',(p_input->>'enabled')::boolean);
  insert into brain_reading_private.policy_operation(actor,runtime_generation,id,request,receipt,created_at) values(p_actor,pol.runtime_generation,(p_input->>'request_id')::uuid,p_input,receipt,now());
  return receipt;
 end if;
 if p_action='status' then return jsonb_build_object('ok',true,'learning_enabled',cfg and pol.enabled and pol.traffic_class='personal' and acct.state#>>'{profile,personalization_enabled}'='true');end if;
 if not cfg or pol.traffic_class is distinct from 'personal' or not pol.enabled or acct.state#>>'{profile,personalization_enabled}' is distinct from 'true' then return jsonb_build_object('ok',false,'code','LEARNING_DISABLED');end if;
 delete from brain_reading_private.exposure where user_id=p_actor and (epoch<acct.epoch or observed_at<now()-interval '30 days');
 if p_action='exposure' then
  if (p_input->>'epoch')::bigint is distinct from acct.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE');end if;
  select * into pl from brain_reading_private.plan where user_id=p_actor and epoch=acct.epoch and id=(p_input->>'plan_id')::uuid;
  if pl.id is null or pl.served_at<now()-interval '30 days' or pl.result->>'expired'='true' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  if not exists(select 1 from jsonb_array_elements(pl.result->'selected') x where x->>'body_hash'=p_input->>'body_hash') then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
  select x into pin from jsonb_array_elements(pl.pins) x where x->>'body_hash'=p_input->>'body_hash' limit 1;
  if pin is null or brain_reading_private.source_authorized(p_actor,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
  insert into brain_reading_private.exposure(user_id,epoch,plan_id,body_hash) values(p_actor,acct.epoch,pl.id,p_input->>'body_hash') on conflict do nothing;
  return jsonb_build_object('ok',true);
 end if;
 if p_action='evaluate' and (jsonb_typeof(p_input->'bundled_artifacts') is distinct from 'array' or not coalesce((p_input->'bundled_artifacts') ? baseline and (p_input->'bundled_artifacts') ? candidate,false)) then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 if p_action<>'evaluate' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 select * into op from brain_reading_private.policy_operation where actor=p_actor and runtime_generation=pol.runtime_generation and id=(p_input->>'request_id')::uuid;
 if op.id is not null then
  if op.request<>p_input then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
  return op.receipt;
 end if;
 if (p_input->>'generation')::bigint is distinct from pol.generation or p_input->>'manifest_hash' is distinct from pol.manifest_hash then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
 -- Unique content per policy. Current explicit feedback only; superseded/undone
 -- events do not count. Views and silence are never positive outcomes.
 with observations as (
  select distinct on (rp.result->>'policy_artifact',x.body_hash)
   rp.result->>'policy_artifact' artifact,x.body_hash,e.input->>'value' value
  from brain_reading_private.exposure x
  join brain_reading_private.plan rp on rp.user_id=x.user_id and rp.epoch=x.epoch and rp.id=x.plan_id
  left join brain_reading_private.event e on e.user_id=x.user_id and e.epoch=x.epoch
   and e.input->>'type'='article_value' and e.input->>'plan_id'=x.plan_id::text and e.input->>'target'=x.body_hash
   and e.created_at>=rp.served_at and e.created_at<=x.observed_at+interval '7 days'
   and acct.state#>>array['targets','["article_value","'||x.body_hash||'"]']=e.id::text
  where x.user_id=p_actor and x.epoch=acct.epoch and x.observed_at>now()-interval '30 days'
   and rp.result->>'expired' is distinct from 'true'
   and exists(select 1 from jsonb_array_elements(rp.pins) source_pin where source_pin->>'body_hash'=x.body_hash and brain_reading_private.source_authorized(p_actor,source_pin) is not null)
  order by rp.result->>'policy_artifact',x.body_hash,(e.input->>'value' is null),x.observed_at desc
 ), counts as (
  select artifact,count(*) exposures,count(*) filter(where value in ('useful','not_useful')) outcomes,count(*) filter(where value='useful') useful from observations group by artifact
 ) select coalesce(jsonb_object_agg(artifact,jsonb_build_object('exposures',exposures,'outcomes',outcomes,'useful',useful)),'{}'::jsonb) into stats from counts;
 b:=stats->baseline;c:=stats->candidate;
 if (b->>'exposures')::int>=30 and (c->>'exposures')::int>=30 and (b->>'outcomes')::int>=20 and (c->>'outcomes')::int>=20 then
  if pol.artifact=baseline and brain_reading_private.wilson((c->>'useful')::numeric,(c->>'outcomes')::numeric,-1.96)>brain_reading_private.wilson((b->>'useful')::numeric,(b->>'outcomes')::numeric,1.96) then decision:='promote';target:=candidate;
  elsif pol.artifact=candidate and brain_reading_private.wilson((c->>'useful')::numeric,(c->>'outcomes')::numeric,1.96)<brain_reading_private.wilson((b->>'useful')::numeric,(b->>'outcomes')::numeric,-1.96) then decision:='rollback';target:=baseline;
  end if;
 end if;
 if target is not null then update brain_reading_private.policy set artifact=target,generation=generation+1 where singleton;end if;
 receipt:=jsonb_build_object('ok',true,'decision',decision,'stats',stats,'criteria_version','explicit-outcomes/1','generation',pol.generation+case when target is null then 0 else 1 end,'active',coalesce(target,pol.artifact),'causal_claim',false);
 insert into brain_reading_private.policy_operation(actor,runtime_generation,id,request,receipt,created_at) values(p_actor,pol.runtime_generation,(p_input->>'request_id')::uuid,p_input,receipt,now());
 return receipt;
end $$;
revoke all on function public.brain_learning_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_learning_access(uuid,text,jsonb) to service_role;
create function brain_reading_private.purge_learning() returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if new.epoch<>old.epoch or new.runtime_generation<>old.runtime_generation then
  delete from brain_reading_private.exposure where user_id=new.user_id;
  delete from brain_reading_private.policy_operation where actor=new.user_id and receipt->>'criteria_version'='explicit-outcomes/1';
  -- Erasure wins over personal learning audit retention. Reset the operator's
  -- policy so no unexplained learned state survives the erased evidence.
  if exists(select 1 from brain_reading_private.policy where singleton and operator_id=new.user_id) then
   update brain_reading_private.policy set artifact=last_good,generation=generation+1 where singleton;
   update brain_reading_private.learning_config set enabled=false,disabled_reason='owner_epoch_reset';
  end if;
 end if;
 return new;
end $$;
revoke all on function brain_reading_private.purge_learning() from public,anon,authenticated,service_role;
create trigger purge_learning after update on brain_reading_private.account for each row execute function brain_reading_private.purge_learning();
create function public.brain_learning_prune() returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 perform set_config('lock_timeout','5s',true);perform pg_advisory_xact_lock(18673921,4);
 delete from brain_reading_private.exposure where observed_at<=now()-interval '30 days';
 delete from brain_reading_private.policy_operation where created_at<=now()-interval '30 days' and receipt->>'criteria_version'='explicit-outcomes/1' and receipt->>'decision'='hold';
 update brain_reading_private.policy_operation set receipt=receipt-'stats' where created_at<=now()-interval '30 days' and receipt->>'criteria_version'='explicit-outcomes/1' and receipt ? 'stats';
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.brain_learning_prune() from public,anon,authenticated;
grant execute on function public.brain_learning_prune() to service_role;
commit;
