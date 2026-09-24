begin;
set local lock_timeout='5s';
create schema brain_reading_private;
revoke all on schema brain_reading_private from public,anon,authenticated,service_role;
create table brain_reading_private.account (
 user_id uuid primary key references auth.users(id), epoch bigint not null default 1,
 write_revision bigint not null default 0, runtime_generation bigint not null default 1, clearing uuid,
 state jsonb not null, updated_at timestamptz not null default now()
);
create table brain_reading_private.event (
 user_id uuid not null references auth.users(id), epoch bigint not null, id uuid not null,
 input jsonb not null, record jsonb not null, created_at timestamptz not null default now(),
 primary key(user_id,epoch,id)
);
create table brain_reading_private.plan (
 user_id uuid not null references auth.users(id), epoch bigint not null, id uuid not null,
 request jsonb not null, result jsonb not null, pins jsonb not null,
 profile_revision bigint not null, presentation_revision bigint not null,
 generation bigint not null, served_at timestamptz not null default now(),
 primary key(user_id,epoch,id)
);
create index brain_reading_latest on brain_reading_private.plan(user_id,epoch,served_at desc);
create table brain_reading_private.policy (
 singleton boolean primary key default true check(singleton), generation bigint not null default 1,
 artifact text not null, enabled boolean not null default false
);
insert into brain_reading_private.policy(artifact) values('a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02');
alter table brain_reading_private.account enable row level security;
alter table brain_reading_private.event enable row level security;
alter table brain_reading_private.plan enable row level security;
alter table brain_reading_private.policy enable row level security;
-- Only the SECURITY DEFINER RPC may touch private storage. No service direct reads.
revoke all on all tables in schema brain_reading_private from public,anon,authenticated,service_role;
create function brain_reading_private.empty_state(e bigint) returns jsonb language sql immutable set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('profile',jsonb_build_object('epoch',e,'revision',0,'personalization_enabled',true,'questions','[]'::jsonb,'topics','[]'::jsonb,'blocked_sources','[]'::jsonb),
 'presentation',jsonb_build_object('revision',0,'last_exploration_topic',null,'completed_hashes','[]'::jsonb,'deferred','[]'::jsonb,'served','[]'::jsonb),'values','{}'::jsonb,'targets','{}'::jsonb)
$$;
-- Reauthorization is keyed by pinned identity, independent of the retrieval window.
create function brain_reading_private.source_authorized(u uuid,p jsonb) returns jsonb
language sql stable set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('canonical_id',i.canonical_id,'item_id',i.id,'version_id',r.id,'saved_id',s.id,'body_hash',r.body_hash,
 'body',case when octet_length(r.body_text)<=2097152 then r.body_text else null end,'title',s.title,'url',coalesce(i.url_norm,s.url),'channel',i.channel,
 'available_at',r.created_at,'capture_epoch',a.capture_epoch,'completeness',r.extraction_state,'title_hash',encode(sha256(convert_to(coalesce(s.title,''),'UTF8')),'hex'))
 from public.content_item i join public.knowledge_content_revision r on r.user_id=i.user_id and r.item_id=i.id and r.id=i.current_revision_id
 join public.saved_urls s on s.id=i.saved_url_id and s.user_id=i.user_id join public.knowledge_capture_account a on a.user_id=i.user_id
 where i.user_id=u and i.canonical_id=(p->>'canonical_id')::uuid and r.id=(p->>'version_id')::uuid
 and r.body_hash=p->>'body_hash' and a.capture_epoch=(p->>'capture_epoch')::bigint
 and encode(sha256(convert_to(coalesce(s.title,''),'UTF8')),'hex')=p->>'title_hash'
 and i.removed_at is null and i.identity_state='resolved' and (to_jsonb(i)->>'workspace_id') is null and s.archived_at is null
 and r.extraction_state in ('complete','partial') and length(r.body_text)>0
 and r.body_hash=encode(sha256(convert_to(r.body_text,'UTF8')),'hex')
 and not exists(select 1 from public.knowledge_legacy_import l where l.user_id=u and l.saved_url_id=s.id and (l.item_id<>i.id or s.content is distinct from r.body_text))
$$;
-- Limit before body hashing; only snapshot retrieval has the recent-100 window.
create function brain_reading_private.sources(u uuid) returns jsonb language sql stable set search_path=pg_catalog,pg_temp as $$
 with limited as materialized (
 select jsonb_build_object('canonical_id',i.canonical_id,'version_id',r.id,'body_hash',r.body_hash,'capture_epoch',a.capture_epoch,'title_hash',encode(sha256(convert_to(coalesce(s.title,''),'UTF8')),'hex')) as pin
 from public.content_item i join public.knowledge_content_revision r on r.user_id=i.user_id and r.item_id=i.id and r.id=i.current_revision_id
 join public.saved_urls s on s.id=i.saved_url_id and s.user_id=i.user_id join public.knowledge_capture_account a on a.user_id=i.user_id
 where i.user_id=u and i.removed_at is null and i.identity_state='resolved' and (to_jsonb(i)->>'workspace_id') is null and s.archived_at is null
 order by r.created_at desc,i.canonical_id limit 100
 ), checked as materialized(select brain_reading_private.source_authorized(u,pin) v from limited), bounded as (
 select v,sum(coalesce(octet_length(v->>'body'),0)) over(order by v->>'available_at' desc,v->>'canonical_id') n from checked where v is not null
 ) select coalesce(jsonb_agg(case when n<=67108864 then v else v||jsonb_build_object('body',null) end order by v->>'available_at' desc,v->>'canonical_id'),'[]'::jsonb) from bounded
$$;
-- Defensive rendering: corrupt offsets cannot poison an otherwise readable plan.
create function brain_reading_private.quote(m jsonb,p jsonb) returns text
language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare body text; a integer; b integer;
begin
 if m->>'unit' is distinct from 'utf8-bytes' or m->>'field' not in ('title','body') then return null; end if;
 if m->>'hash' is distinct from (case when m->>'field'='title' then p->>'title_hash' else p->>'body_hash' end) then return null;end if;
 body:=case when m->>'field'='title' then p->>'title' else p->>'body' end;
 a:=(m->>'start')::integer;b:=(m->>'end')::integer;
 if a is null or b is null or a<0 or b<=a or b-a>16384 or b>octet_length(body) then return null;end if;
 return convert_from(substring(convert_to(body,'UTF8') from a+1 for b-a),'UTF8');
exception when others then return null;
end $$;
create function public.brain_reading_access(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp set timezone='UTC' as $$
declare a brain_reading_private.account; pol brain_reading_private.policy; ev brain_reading_private.event; pl brain_reading_private.plan;
 src jsonb; pin jsonb; row jsonb; result jsonb; st jsonb; e bigint; v_id uuid; base bigint; cur bigint; eligible boolean; selected jsonb; remainder jsonb;
begin
 perform set_config('lock_timeout','5s',true);
 -- Caller/role must set statement_timeout before issuing this RPC.
 if p_user is null or coalesce(p_input->>'epoch','') !~ '^[1-9][0-9]{0,14}$' or coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' or jsonb_typeof(p_input)<>'object' or octet_length(p_input::text)>2000000 then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'READ_COMMITTED_REQUIRED'; end if;
 -- Serialize with canonical capture/remove lock order, then personal state.
 if p_action in ('restore','apply','commit','clear_begin','clear_finish') then perform 1 from public.knowledge_capture_account where user_id=p_user for update;end if;
 insert into brain_reading_private.account(user_id,state) values(p_user,brain_reading_private.empty_state(1)) on conflict do nothing;
 select * into a from brain_reading_private.account where user_id=p_user for update;
 select * into pol from brain_reading_private.policy where singleton for share;
 if p_action in ('event','apply','clear_begin','clear_finish') and coalesce(p_input->>'event_id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if (p_action='commit' or (p_action='load' and p_input->>'plan_id' is not null)) and coalesce(p_input->>'plan_id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_action='clear_begin' and coalesce(p_input->>'expected_revision','') !~ '^[0-9]{1,15}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 e:=(p_input->>'epoch')::bigint;
 -- Restore reconciliation is called only after checking the independent deletion ledger.
 if p_action='restore' then
  if e<a.epoch then return jsonb_build_object('ok',false,'code','LEDGER_BEHIND'); end if;
  if (p_input->>'runtime_generation')::bigint<a.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE'); end if;
  if (p_input->>'runtime_generation')::bigint>a.runtime_generation then
   delete from brain_reading_private.plan where user_id=p_user;
   update brain_reading_private.account set runtime_generation=(p_input->>'runtime_generation')::bigint,write_revision=write_revision+1 where user_id=p_user;
  end if;
  if e>a.epoch then
   delete from brain_reading_private.event where user_id=p_user;
   delete from brain_reading_private.plan where user_id=p_user;
   update brain_reading_private.account set epoch=e,write_revision=write_revision+1,clearing=null,state=brain_reading_private.empty_state(e) where user_id=p_user;
  end if;
  return jsonb_build_object('ok',true);
 end if;
 if (p_input->>'runtime_generation')::bigint is distinct from a.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE'); end if;
 if p_action='clear_begin' then
  if e<>a.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE'); end if;
  v_id:=(p_input->>'event_id')::uuid;
  if a.clearing is not null and a.clearing<>v_id then return jsonb_build_object('ok',false,'code','CLEARING'); end if;
  if a.clearing is null and (p_input->>'expected_revision')::bigint<>(a.state#>>'{profile,revision}')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT'); end if;
  update brain_reading_private.account set clearing=v_id where user_id=p_user;
  return jsonb_build_object('ok',true,'epoch',a.epoch+1);
 end if;
 if p_action='clear_finish' then
  if a.epoch=e and a.clearing is null then return jsonb_build_object('ok',true,'epoch',e); end if;
  if e<>a.epoch+1 or a.clearing is distinct from (p_input->>'event_id')::uuid then return jsonb_build_object('ok',false,'code','CLEAR_CONFLICT'); end if;
  delete from brain_reading_private.event where user_id=p_user;
  delete from brain_reading_private.plan where user_id=p_user;
  update brain_reading_private.account set epoch=e,write_revision=write_revision+1,clearing=null,state=brain_reading_private.empty_state(e) where user_id=p_user;
  return jsonb_build_object('ok',true,'epoch',e);
 end if;
 if a.clearing is not null and p_action='state' then return jsonb_build_object('ok',true,'runtime_generation',a.runtime_generation,'clearing',jsonb_build_object('event_id',a.clearing,'epoch',a.epoch,'expected_revision',(a.state#>>'{profile,revision}')::bigint)); end if;
 if a.clearing is not null then return jsonb_build_object('ok',false,'code','CLEARING'); end if;
 if e is distinct from a.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE'); end if;
 if not pol.enabled and p_action<>'state' then return jsonb_build_object('ok',false,'code','POLICY_DISABLED'); end if;
 if p_action='state' then return jsonb_build_object('ok',true,'state',a.state,'runtime_generation',a.runtime_generation,'write_revision',a.write_revision,'generation',pol.generation,'artifact',pol.artifact,'policy_enabled',pol.enabled); end if;
 if p_action='snapshot' then return jsonb_build_object('ok',true,'state',a.state,'runtime_generation',a.runtime_generation,'write_revision',a.write_revision,'generation',pol.generation,'artifact',pol.artifact,'sources',brain_reading_private.sources(p_user),'as_of',clock_timestamp()); end if;
 if p_action in ('event','apply') then
  v_id:=(p_input->>'event_id')::uuid;
  select * into ev from brain_reading_private.event where user_id=p_user and epoch=e and brain_reading_private.event.id=v_id;
  if found then
   if p_action='event' then return jsonb_build_object('ok',true,'record',ev.record,'input',ev.input); end if;
   if ev.input is distinct from p_input->'input' then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT'); end if;
   return jsonb_build_object('ok',true,'record',ev.record,'replayed',true);
  end if;
  if p_action='event' then return jsonb_build_object('ok',true,'record',null); end if;
  if a.write_revision is distinct from (p_input->>'write_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT'); end if;
  st:=p_input->'state';
  if (st#>>'{profile,epoch}')::bigint is distinct from e or octet_length(st::text)>1000000 then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  -- Article and undo actions must still refer to an authorized, unchanged plan member.
  pin:=p_input->'input';
  if coalesce(pin->>'type','') not in ('topic_set','question_set','source_block_set','personalization_set','article_completed','article_defer','article_value','undo')
   or lower(pin->>'event_id') is distinct from v_id::text or p_input#>'{record,event}' is distinct from pin then
   return jsonb_build_object('ok',false,'code','INVALID_INPUT');
  end if;
  if pin->>'type'='undo' then
   if coalesce(pin->>'target','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   select input into pin from brain_reading_private.event where user_id=p_user and epoch=e and id=(pin->>'target')::uuid;
   if not found or pin->>'type'='undo' or p_input#>'{record,undo_target}' is distinct from pin then return jsonb_build_object('ok',false,'code','UNDO_CONFLICT');end if;
  elsif nullif(p_input#>'{record,undo_target}','null'::jsonb) is not null then
   return jsonb_build_object('ok',false,'code','INVALID_INPUT');
  end if;
  if pin->>'type' like 'article_%' then
   select * into pl from brain_reading_private.plan where user_id=p_user and epoch=e and brain_reading_private.plan.id=(pin->>'plan_id')::uuid;
   if not found or (pl.result->>'expired'='true' or pl.served_at<clock_timestamp()-interval '30 days') then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE'); end if;
   eligible:=false;
   for row in select * from jsonb_array_elements(pl.pins) loop
    if row->>'body_hash'=pin->>'target' and exists(select 1 from jsonb_array_elements(pl.result->'selected') v where v->>'canonical_id'=row->>'canonical_id' and v->>'body_hash'=pin->>'target') and brain_reading_private.source_authorized(p_user,row) is not null then eligible:=true;exit;end if;
   end loop;
   if not eligible then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE'); end if;
  end if;
  insert into brain_reading_private.event values(p_user,e,v_id,p_input->'input',p_input->'record',clock_timestamp());
  update brain_reading_private.account set state=st,write_revision=write_revision+1,updated_at=clock_timestamp() where user_id=p_user;
  return jsonb_build_object('ok',true,'record',p_input->'record','replayed',false);
 end if;
 if p_action in ('load','commit') then
  v_id:=(p_input->>'plan_id')::uuid;
  if v_id is null then
   select * into pl from brain_reading_private.plan where user_id=p_user and epoch=e and served_at::date=current_date and profile_revision=(a.state#>>'{profile,revision}')::bigint and presentation_revision=(a.state#>>'{presentation,revision}')::bigint and generation=pol.generation and request->>'budget_minutes'=p_input->>'budget_minutes' and request->>'include_completed'=p_input->>'include_completed' order by served_at desc limit 1;
  else select * into pl from brain_reading_private.plan where user_id=p_user and epoch=e and brain_reading_private.plan.id=v_id;
  end if;
  if found then
   if p_action='commit' and pl.request is distinct from p_input->'request' then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT'); end if;
   if (pl.result->>'expired'='true' or pl.served_at<clock_timestamp()-interval '30 days') then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
   -- Reauthorize every read; no quotes, reasons, or title survive a revoked revision.
   selected:='[]';remainder:='[]';
   for row in select * from jsonb_array_elements(pl.result->'selected') loop
    select brain_reading_private.source_authorized(p_user,p) into pin from jsonb_array_elements(pl.pins) p where p->>'canonical_id'=row->>'canonical_id' and p->>'version_id'=row->>'version_id';
    if pin is not null then
     -- Store offsets only; reconstruct a small quote from the currently authorized source.
     row:=row||jsonb_build_object('matches',coalesce((select jsonb_agg(m||jsonb_build_object('quote',brain_reading_private.quote(m,pin))) from jsonb_array_elements(row->'matches') m where brain_reading_private.quote(m,pin) is not null),'[]'::jsonb));
     selected:=selected||jsonb_build_array(row||jsonb_build_object('saved_id',pin->'saved_id','title',pin->'title'));
    else remainder:=remainder||jsonb_build_array(jsonb_build_object('reason','SOURCE_UNAVAILABLE')); end if;
   end loop;
   return jsonb_build_object('ok',true,'plan', jsonb_build_object('scope',p_user,'request',pl.request,'as_of',pl.result->'as_of','policy_plan_hash',pl.result->'policy_plan_hash','coverage',pl.result->'coverage','selected',selected,'unavailable_count',jsonb_array_length(remainder),'plan_id',pl.id,'epoch',e),'replayed',true);
  end if;
  if p_action='load' then return jsonb_build_object('ok',true,'plan',null); end if;
  if a.write_revision is distinct from (p_input->>'write_revision')::bigint or pol.generation is distinct from (p_input->>'generation')::bigint or pol.artifact is distinct from p_input->>'artifact' then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT'); end if;
  if jsonb_typeof(p_input->'pins') is distinct from 'array' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  if jsonb_array_length(p_input->'pins')>100 or (select count(*) from (select distinct p->>'canonical_id',p->>'version_id' from jsonb_array_elements(p_input->'pins') p) d)<>jsonb_array_length(p_input->'pins') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  for pin in select * from jsonb_array_elements(p_input->'pins') loop
   if brain_reading_private.source_authorized(p_user,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT'); end if;
  end loop;
  st:=p_input->'state';result:=p_input->'result';
  if exists(select 1 from jsonb_array_elements(result->'selected') v where not exists(select 1 from jsonb_array_elements(p_input->'pins') p where p->>'canonical_id'=v->>'canonical_id' and p->>'version_id'=v->>'version_id' and p->>'body_hash'=v->>'body_hash' and p->>'title_hash'=v->>'title_hash')) then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT'); end if;
  if (st#>>'{profile,epoch}')::bigint is distinct from e or (st#>>'{presentation,revision}')::bigint<>(a.state#>>'{presentation,revision}')::bigint+1 or result->>'scope' is distinct from p_user::text or jsonb_array_length(result->'selected')>12 then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  update brain_reading_private.plan set result=jsonb_build_object('expired',true),pins='[]'::jsonb where user_id=p_user and served_at<clock_timestamp()-interval '30 days' and brain_reading_private.plan.result->>'expired' is distinct from 'true';
  insert into brain_reading_private.plan values(p_user,e,v_id,p_input->'request',result,p_input->'pins',(st#>>'{profile,revision}')::bigint,(st#>>'{presentation,revision}')::bigint,pol.generation,clock_timestamp());
  update brain_reading_private.account set state=st,write_revision=write_revision+1,updated_at=clock_timestamp() where user_id=p_user;
  return public.brain_reading_access(p_user,'load',jsonb_build_object('epoch',e,'plan_id',v_id,'runtime_generation',a.runtime_generation));
 end if;
 return jsonb_build_object('ok',false,'code','INVALID_ACTION');
end $$;
revoke all on all functions in schema brain_reading_private from public,anon,authenticated,service_role;
revoke all on function public.brain_reading_access(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.brain_reading_access(uuid,text,jsonb) to service_role;
commit;
