begin;
set local lock_timeout='5s';
create schema pa_lh_private;
revoke all on schema pa_lh_private from public,anon,authenticated,service_role;
create table pa_lh_private.account (
 user_id uuid primary key references auth.users(id) on delete cascade,
 epoch bigint not null check(epoch>0), runtime_generation bigint not null check(runtime_generation>0), clearing uuid, last_clear uuid, last_clear_epoch bigint, last_clear_at timestamptz
);
create table pa_lh_private.generation (
 user_id uuid not null references pa_lh_private.account(user_id) on delete cascade,
 id uuid not null, epoch bigint not null, digest text not null check(digest ~ '^[a-f0-9]{64}$'),
 key_version text not null, local_date date not null, timezone text not null,
 created_at timestamptz not null default now(), primary key(user_id,id)
);
create table pa_lh_private.decision (
 user_id uuid not null, generation_id uuid not null, id uuid not null default gen_random_uuid(),
 category text not null check(category in ('work_focus','training_recovery','nutrition_metabolic','sleep_evening')),
 template_id text not null default 'daily-default/2', created_at timestamptz not null default now(),
 primary key(user_id,id), unique(user_id,generation_id,category),
 foreign key(user_id,generation_id) references pa_lh_private.generation(user_id,id) on delete cascade
);
create table pa_lh_private.feedback_state (
 user_id uuid not null references pa_lh_private.account(user_id) on delete cascade,
 target_key text not null, target jsonb not null, revision bigint not null default 0,
 value text, event_id uuid, received_at timestamptz, primary key(user_id,target_key)
);
create table pa_lh_private.feedback_event (
 user_id uuid not null references pa_lh_private.account(user_id) on delete cascade,
 id uuid not null, request jsonb not null, receipt jsonb not null,
 received_at timestamptz not null default now(), primary key(user_id,id)
);
alter table pa_lh_private.account enable row level security;
alter table pa_lh_private.generation enable row level security;
alter table pa_lh_private.decision enable row level security;
alter table pa_lh_private.feedback_state enable row level security;
alter table pa_lh_private.feedback_event enable row level security;
revoke all on all tables in schema pa_lh_private from public,anon,authenticated,service_role;
create function public.pa_lh_access(p_user uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare a pa_lh_private.account; g pa_lh_private.generation; s pa_lh_private.feedback_state;
 ev pa_lh_private.feedback_event; target jsonb; v_target_key text; receipt jsonb;
 e bigint; rg bigint; category text; ts timestamptz;
begin
 perform set_config('lock_timeout','5s',true);
 if p_user is null or not exists(select 1 from auth.users where id=p_user) then return jsonb_build_object('ok',false,'code','target_denied'); end if;
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>32768 then return jsonb_build_object('ok',false,'code','invalid_input');end if;
 if coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','invalid_input');end if;
 rg:=(p_input->>'runtime_generation')::bigint;
 -- Owner-wide serialization covers two first writes, clear, pruning and CAS.
 perform pg_advisory_xact_lock(hashtextextended('pa-lh:'||p_user::text,0));
 select * into a from pa_lh_private.account where user_id=p_user for update;
 if p_action='restore' then
  if coalesce(p_input->>'epoch','') !~ '^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','invalid_input');end if;
  e:=(p_input->>'epoch')::bigint;
  if a.user_id is null then insert into pa_lh_private.account(user_id,epoch,runtime_generation) values(p_user,e,rg);
  elsif rg<a.runtime_generation or e<a.epoch then return jsonb_build_object('ok',false,'code','epoch_stale');
  elsif rg>a.runtime_generation or e>a.epoch then
   delete from pa_lh_private.generation where user_id=p_user;
   delete from pa_lh_private.feedback_event where user_id=p_user;
   delete from pa_lh_private.feedback_state where user_id=p_user;
   update pa_lh_private.account set last_clear=coalesce(a.clearing,a.last_clear),last_clear_epoch=case when a.clearing is not null then a.epoch else a.last_clear_epoch end,last_clear_at=case when a.clearing is not null then now() else a.last_clear_at end,epoch=e,runtime_generation=rg,clearing=null where user_id=p_user;
  end if;
  return jsonb_build_object('ok',true,'epoch',e,'status','restored');
 end if;
 if a.user_id is null or a.runtime_generation<>rg then return jsonb_build_object('ok',false,'code','epoch_stale');end if;
 if p_action='state' then return jsonb_build_object('ok',true,'schemaVersion',2,'epoch',a.epoch,'available',a.clearing is null,'clearing',a.clearing,'serverNow',now());end if;
 if p_action='clear_receipt' then
  return jsonb_build_object('ok',true,'cleared',a.last_clear=(p_input->>'eventId')::uuid and a.last_clear_epoch=(p_input->>'epoch')::bigint and a.epoch=a.last_clear_epoch+1,'epoch',a.epoch,'status','cleared');
 end if;
 if p_action='prune' then
  update pa_lh_private.account set last_clear=null,last_clear_epoch=null,last_clear_at=null where user_id=p_user and last_clear_at<=now()-interval '30 days';
  delete from pa_lh_private.generation where user_id=p_user and created_at<=now()-interval '90 days';
  delete from pa_lh_private.feedback_event where user_id=p_user and received_at<=now()-interval '90 days';
  delete from pa_lh_private.feedback_state where user_id=p_user and received_at<=now()-interval '90 days';
  return jsonb_build_object('ok',true);
 end if;
 if coalesce(p_input->>'epoch','') !~ '^[1-9][0-9]{0,14}$' or (p_input->>'epoch')::bigint<>a.epoch then return jsonb_build_object('ok',false,'code','epoch_stale');end if;
 if p_action='clear_begin' then
  update pa_lh_private.account set clearing=coalesce(clearing,(p_input->>'eventId')::uuid) where user_id=p_user returning * into a;
  -- Immediate local erasure; independent ledger failure leaves a recoverable
  -- intent and blocks every ordinary read/write until reconciliation.
  delete from pa_lh_private.generation where user_id=p_user;
  delete from pa_lh_private.feedback_event where user_id=p_user;
  delete from pa_lh_private.feedback_state where user_id=p_user;
  return jsonb_build_object('ok',true,'eventId',a.clearing);
 end if;
 if a.clearing is not null then return jsonb_build_object('ok',false,'code','epoch_stale');end if;
 if p_action='generate' then
  ts:=(p_input->>'issuedAt')::timestamptz;
  if ts is null or ts<now()-interval '1 day' or ts>now()+interval '1 minute' then return jsonb_build_object('ok',false,'code','expired_target');end if;
  select * into g from pa_lh_private.generation where user_id=p_user and id=(p_input->>'generationId')::uuid;
  if g.id is not null and (g.digest is distinct from p_input->>'digest' or g.key_version is distinct from p_input->>'keyVersion') then return jsonb_build_object('ok',false,'code','event_conflict');end if;
  if g.id is null then
   insert into pa_lh_private.generation(user_id,id,epoch,digest,key_version,local_date,timezone)
    values(p_user,(p_input->>'generationId')::uuid,a.epoch,p_input->>'digest',p_input->>'keyVersion',(p_input->>'date')::date,p_input->>'timezone') returning * into g;
   foreach category in array ARRAY['work_focus','training_recovery','nutrition_metabolic','sleep_evening'] loop
    insert into pa_lh_private.decision(user_id,generation_id,category) values(p_user,g.id,category);
   end loop;
  end if;
  return jsonb_build_object('ok',true,'generatedAt',g.created_at,'decisions',(select jsonb_agg(jsonb_build_object('decisionId',id,'category',d.category) order by d.category) from pa_lh_private.decision d where user_id=p_user and generation_id=g.id));
 end if;
 if p_action not in ('feedback','read') then return jsonb_build_object('ok',false,'code','invalid_input');end if;
 target:=p_input->'target';
 if target->>'kind'='decision' then
  if not exists(select 1 from pa_lh_private.decision d where d.user_id=p_user and d.id=(target->>'decisionId')::uuid and d.category=target->>'category' and d.created_at>now()-interval '90 days') then return jsonb_build_object('ok',false,'code','target_denied');end if;
  v_target_key:='decision:'||(target->>'decisionId');
 elsif target->>'kind'='daily' then
  if (target->>'date')::date<current_date-90 or (target->>'date')::date>current_date+1 then return jsonb_build_object('ok',false,'code','expired_target');end if;
  v_target_key:='daily:'||(target->>'date')||':'||(target->>'timezone');
 else return jsonb_build_object('ok',false,'code','invalid_input');end if;
 select * into s from pa_lh_private.feedback_state where user_id=p_user and feedback_state.target_key=v_target_key;
 if p_action='read' then
  return jsonb_build_object('ok',true,'targetRevision',coalesce(s.revision,0),'value',s.value,'eventId',s.event_id,'receivedAt',s.received_at);
 end if;
 if coalesce(p_input->>'expectedRevision','') !~ '^[0-9]{1,15}$' or (case when target->>'kind'='daily' then coalesce(p_input->>'choice','') not in ('useful','not_useful') else coalesce(p_input->>'verdict','') not in ('helpful','not_helpful','executed','skipped') end) then return jsonb_build_object('ok',false,'code','invalid_input');end if;
 select * into ev from pa_lh_private.feedback_event where user_id=p_user and id=(p_input->>'eventId')::uuid;
 if ev.id is not null then
  if ev.request<>p_input then return jsonb_build_object('ok',false,'code','event_conflict');end if;
  return ev.receipt;
 end if;
 if coalesce(s.revision,0)<>(p_input->>'expectedRevision')::bigint then return jsonb_build_object('ok',false,'code','revision_conflict');end if;
 receipt:=jsonb_build_object('ok',true,'eventId',p_input->>'eventId','targetRevision',coalesce(s.revision,0)+1,'receivedAt',now(),'status','persisted');
 insert into pa_lh_private.feedback_state(user_id,target_key,target,revision,value,event_id,received_at)
 values(p_user,v_target_key,target,coalesce(s.revision,0)+1,coalesce(p_input->>'choice',p_input->>'verdict'),(p_input->>'eventId')::uuid,now())
 on conflict (user_id,target_key) do update set revision=excluded.revision,value=excluded.value,event_id=excluded.event_id,received_at=excluded.received_at;
 insert into pa_lh_private.feedback_event(user_id,id,request,receipt) values(p_user,(p_input->>'eventId')::uuid,p_input,receipt);
 return receipt;
end $$;
revoke all on function public.pa_lh_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.pa_lh_access(uuid,text,jsonb) to service_role;
create function public.pa_lh_prune() returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare a record; n integer:=0; skipped integer:=0;
begin
 perform set_config('lock_timeout','5s',true);
 for a in select user_id,runtime_generation from pa_lh_private.account order by user_id loop
  if not pg_try_advisory_xact_lock(hashtextextended('pa-lh:'||a.user_id::text,0)) then skipped:=skipped+1;continue;end if;
  begin
   perform public.pa_lh_access(a.user_id,'prune',jsonb_build_object('runtime_generation',a.runtime_generation));
   n:=n+1;
  exception when lock_not_available or deadlock_detected then skipped:=skipped+1;
  end;
 end loop;
 return jsonb_build_object('ok',skipped=0,'accounts',n,'skipped',skipped);
end $$;
revoke all on function public.pa_lh_prune() from public,anon,authenticated;
grant execute on function public.pa_lh_prune() to service_role;
commit;
