-- pa_bridge_event signature is identical to 0026 (including p_occurred_at); no overload is introduced.
-- S3 additive cache and explicit file delivery. Off until PA_READER_BRIDGE_ENABLED=on.
begin;
create table public.pa_brain_result (
 user_id uuid not null references auth.users(id) on delete cascade, revision_id uuid not null,
 payload_digest text not null, pack jsonb not null, generated_at timestamptz not null,
 imported_at timestamptz not null default clock_timestamp(),
 primary key(user_id,revision_id), check(octet_length(pack::text)<=8388608)
);
create table public.pa_brain_delivery (
 user_id uuid not null, event_id uuid not null, scope_key text not null, producer_sequence bigint not null,
 input_sha256 text not null, status text not null default 'pending' check(status in ('pending','delivered','blocked')),
 attempts integer not null default 0, receipt jsonb, last_error text, updated_at timestamptz not null default clock_timestamp(),
 primary key(user_id,event_id), foreign key(user_id,event_id) references public.pa_bridge_outbox(user_id,event_id)
);
create table public.pa_brain_cursor (scope_key text primary key, user_id uuid not null references auth.users(id) on delete cascade, cursor bigint not null default 0);
alter table public.pa_brain_result enable row level security;
alter table public.pa_brain_delivery enable row level security;
alter table public.pa_brain_cursor enable row level security;
revoke all on public.pa_brain_result,public.pa_brain_delivery,public.pa_brain_cursor from public,anon,authenticated;
grant all on public.pa_brain_result,public.pa_brain_delivery,public.pa_brain_cursor to service_role;
create trigger immutable_brain_result before update on public.pa_brain_result for each row execute function public.pa_bridge_immutable();
create or replace function public.pa_bridge_event(p_user uuid,p_saved uuid,p_event uuid,p_type text,p_expected bigint,p_config jsonb default null,p_occurred_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.saved_urls; c public.content_item; v public.pa_source_version;
  prior public.pa_bridge_outbox; req jsonb; env jsonb; sk text; seq bigint; stamp text; scope jsonb; sr jsonb;
begin
  if p_type not in ('knowledge.read','knowledge.unread','knowledge.starred','knowledge.unstarred','knowledge.archived','knowledge.unarchived','source.withdrawn','scope.revoked','rights.changed','reading.value.worth_reading','reading.value.defer','reading.value.not_relevant','reading.value.changed_view','reading.value.action_taken') or p_event is null or p_expected is null or p_expected<0 then raise exception 'invalid_schema'; end if;
  req:=jsonb_build_object('item',p_saved,'type',p_type,'expected',p_expected,'config',p_config,'occurred_at',p_occurred_at);
  if p_occurred_at is not null and (p_occurred_at > clock_timestamp()+interval '5 minutes' or p_occurred_at < '1970-01-01'::timestamptz) then raise exception 'invalid_schema'; end if;
  -- Serialize idempotency checks across items before state locks (avoids conflict races).
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into prior from public.pa_bridge_outbox where user_id=p_user and event_id=p_event;
  if found then
    if prior.request_body<>req then raise exception 'idempotency_conflict'; end if;
    return jsonb_build_object('status','duplicate','event',prior.envelope);
  end if;
  select * into s from public.saved_urls where id=p_saved and user_id=p_user for update;
  if not found then raise exception 'scope_denied'; end if;
  if s.bridge_revision<>p_expected then raise exception 'revision_conflict'; end if;
  select ci.* into c from public.content_item ci join public.pa_source_link l on l.content_item_id=ci.id and l.user_id=ci.user_id where l.saved_url_id=p_saved and l.user_id=p_user;
  if not found and p_type not like 'knowledge.%' then raise exception 'source_unavailable'; end if;
  select * into v from public.pa_source_version where content_item_id=c.id and user_id=p_user and version_id=(select version_id from public.pa_source_link where user_id=p_user and saved_url_id=p_saved) and workspace_id is not distinct from c.workspace_id;
  if not found and p_type not like 'knowledge.%' then raise exception 'source_unavailable'; end if;
  if p_type like 'reading.value.%' then
    if p_config is null or coalesce(p_config->>'phase','') not in ('before_reading','after_reading') or nullif(btrim(p_config->>'reason'),'') is null or length(p_config->>'reason')>2048 or p_config->>'rubric_version' is distinct from 'pa-reading-value/1.0' then raise exception 'invalid_schema'; end if;
    if v.raw_sha256 is distinct from encode(sha256(convert_to(coalesce(s.content,''),'UTF8')),'hex') then raise exception 'source_unavailable'; end if;
    if c.bridge_withdrawn_at is not null or s.bridge_withdrawn_at is not null then raise exception 'source_withdrawn'; end if;
  end if;
  sk:=p_user::text||':'||coalesce(c.workspace_id::text,'personal');
  insert into public.pa_bridge_scope(scope_key,user_id,workspace_id) values(sk,p_user,c.workspace_id) on conflict do nothing;
  update public.pa_bridge_scope set sequence=sequence+1,revoked_at=case when p_type='scope.revoked' then clock_timestamp() else revoked_at end where scope_key=sk returning sequence into seq;
  if p_type='rights.changed' then
    if p_config is null or p_config->'grant'->'scope'->>'user_id' is distinct from p_user::text or p_config->'rights'->'owner_scope' is distinct from p_config->'grant'->'scope'
       or (p_config->'grant'->'scope'->>'workspace_id')::uuid is distinct from c.workspace_id then raise exception 'scope_denied'; end if;
    -- Rights belong to the source; a new grant ID must not leave old permissive policies usable.
    update public.pa_bridge_grant set policy=p_config->'rights' where user_id=p_user and source_id=c.canonical_id;
    insert into public.pa_bridge_grant(user_id,grant_id,source_id,policy,processing_grant)
      values(p_user,(p_config->'grant'->>'grant_id')::uuid,c.canonical_id,p_config->'rights',p_config->'grant')
      on conflict(user_id,grant_id) do update set policy=excluded.policy,processing_grant=excluded.processing_grant
      where pa_bridge_grant.source_id=excluded.source_id;
    if not found then raise exception 'idempotency_conflict'; end if;
  end if;
  if p_type='source.withdrawn' then
    update public.content_item set bridge_withdrawn_at=clock_timestamp() where id=c.id and user_id=p_user returning * into c;
  end if;
  -- Control actions also advance CAS revision, without fabricating user read events.
  update public.saved_urls set
    read_at=case when p_type in ('knowledge.read','knowledge.archived') then clock_timestamp() when p_type='knowledge.unread' then null else read_at end,
    starred_at=case when p_type='knowledge.starred' then clock_timestamp() when p_type='knowledge.unstarred' then null else starred_at end,
    archived_at=case when p_type='knowledge.archived' then clock_timestamp() when p_type='knowledge.unarchived' then null else archived_at end,
    bridge_withdrawn_at=case when p_type='source.withdrawn' then clock_timestamp() else bridge_withdrawn_at end
    where id=p_saved and user_id=p_user returning * into s;
  stamp:=to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
  scope:=jsonb_build_object('user_id',p_user,'workspace_id',c.workspace_id);
  sr:=case when v.version_id is null then null else jsonb_build_object('owner_system','pa','owner_scope',scope,'source_id',v.source_id,'version_id',v.version_id,'raw_sha256',v.raw_sha256) end;
  env:=jsonb_build_object('schema_name','feedback-envelope','schema_version','1.0','event_id',p_event,'producer','pa','owner_scope',scope,'actor_ref',p_user,
    'source_ref',sr,'pa_item_id',p_saved,'event_type',p_type,'semantic_version','1.0','origin','pa_reader','plan_id',null,
    'state_after',jsonb_build_object('read_at',to_char(s.read_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'starred_at',to_char(s.starred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'archived_at',to_char(s.archived_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'withdrawn_at',to_char(c.bridge_withdrawn_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'scope_revoked',(select revoked_at is not null from public.pa_bridge_scope where scope_key=sk),
       'rights_policy_ref',case when p_config is null then null else p_config->'rights'->>'policy_id' end),
    'state_revision',s.bridge_revision,'occurred_at',coalesce(to_char(p_occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),stamp),'received_at',stamp,'producer_sequence',seq,'idempotency_key',p_event,'history_completeness',case when v.version_id is null then 'unknown' else 'partial' end,'extensions',jsonb_build_object('pa.control_config',p_config,'pa.occurred_at_basis',case when p_occurred_at is null then 'server_commit' else 'client_reported' end));
  if p_type like 'reading.value.%' then
    env:=env||jsonb_build_object('phase',p_config->>'phase','reason',p_config->>'reason','rubric_version',p_config->>'rubric_version','supersedes_event_id',null);
    env:=jsonb_set(env,'{extensions,pa.control_config}','null'::jsonb);
  end if;
  insert into public.pa_bridge_outbox(user_id,event_id,scope_key,producer_sequence,request_body,envelope) values(p_user,p_event,sk,seq,req,env);
  return jsonb_build_object('status','accepted','event',env);
end $$;

-- One snapshot for the read model, source validity and trusted current grants.
create function public.pa_reader_context(p_user uuid,p_saved uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare source uuid;
begin
 if not exists(select 1 from public.saved_urls where user_id=p_user and id=p_saved) then raise exception 'scope_denied'; end if;
 select v.source_id into source from public.pa_source_link l join public.pa_source_version v on v.version_id=l.version_id where l.user_id=p_user and l.saved_url_id=p_saved;
 return jsonb_build_object(
 'results',(select coalesce(jsonb_agg(r.pack || jsonb_build_object('stored_payload_digest',r.payload_digest) order by r.generated_at desc,r.imported_at desc),'[]') from public.pa_brain_result r where r.user_id=p_user and exists(select 1 from jsonb_array_elements(r.pack->'result'->'source_refs') x where x->>'source_id'=source::text)),
 'sources',(select coalesce(jsonb_agg(jsonb_build_object('saved_id',s.id,'content_hash',encode(sha256(convert_to(coalesce(s.content,''),'UTF8')),'hex'),'source_id',v.source_id,'version_id',v.version_id,'raw_sha256',v.raw_sha256,'normalized_text_sha256',v.normalized_text_sha256,'raw_text',v.raw_text,'workspace_id',c.workspace_id,'version_workspace_id',v.workspace_id,'withdrawn',s.bridge_withdrawn_at is not null or c.bridge_withdrawn_at is not null,'scope_revoked',coalesce(bs.revoked_at is not null,false))), '[]') from public.saved_urls s join public.pa_source_link l on l.user_id=s.user_id and l.saved_url_id=s.id join public.pa_source_version v on v.version_id=l.version_id join public.content_item c on c.id=l.content_item_id left join public.pa_bridge_scope bs on bs.scope_key=p_user::text||':'||coalesce(c.workspace_id::text,'personal') where s.user_id=p_user and (s.id=p_saved or exists(select 1 from public.pa_brain_result r cross join lateral jsonb_array_elements(r.pack->'result'->'source_refs') ref where r.user_id=p_user and ref->>'source_id'=v.source_id::text and exists(select 1 from jsonb_array_elements(r.pack->'result'->'source_refs') target where target->>'source_id'=source::text)))),
 'configs',(select coalesce(jsonb_agg(jsonb_build_object('rights',g.policy,'grant',g.processing_grant)),'[]') from public.pa_bridge_grant g where g.user_id=p_user));
end $$;
-- Feedback export takes one consistent snapshot of current scope/source/grants.
create function public.pa_reader_event_context(p_user uuid,p_event uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare e public.pa_bridge_outbox; v public.pa_source_version; c public.content_item; revoked boolean;
begin
 select * into e from public.pa_bridge_outbox where user_id=p_user and event_id=p_event;
 if not found then raise exception 'scope_denied'; end if;
 select * into v from public.pa_source_version where user_id=p_user and version_id=(e.envelope->'source_ref'->>'version_id')::uuid;
 select * into c from public.content_item where user_id=p_user and id=v.content_item_id;
 select revoked_at is not null into revoked from public.pa_bridge_scope where scope_key=e.scope_key;
 return jsonb_build_object('event',e.envelope,'version',to_jsonb(v),'canonical',to_jsonb(c),'scope_revoked',coalesce(revoked,false),'configs',(select coalesce(jsonb_agg(jsonb_build_object('rights',g.policy,'grant',g.processing_grant)),'[]') from public.pa_bridge_grant g where g.user_id=p_user and g.source_id=v.source_id));
end $$;
revoke all on function public.pa_reader_event_context(uuid,uuid) from public,anon,authenticated;
grant execute on function public.pa_reader_event_context(uuid,uuid) to service_role;
create function public.pa_reader_delivery(p_user uuid,p_event uuid,p_hash text,p_status text,p_receipt jsonb default null,p_error text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.pa_bridge_outbox; d public.pa_brain_delivery; cur bigint;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into e from public.pa_bridge_outbox where user_id=p_user and event_id=p_event;
 if not found then raise exception 'scope_denied'; end if;
 if p_status not in ('pending','delivered','blocked') or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'invalid_schema'; end if;
 select * into d from public.pa_brain_delivery where user_id=p_user and event_id=p_event;
 if found and d.input_sha256<>p_hash then raise exception 'idempotency_conflict'; end if;
 if d.status='delivered' then return to_jsonb(d); end if;
 insert into public.pa_brain_delivery(user_id,event_id,scope_key,producer_sequence,input_sha256,status,attempts,receipt,last_error)
 values(p_user,p_event,e.scope_key,e.producer_sequence,p_hash,p_status,case when p_status='pending' then 1 else 0 end,p_receipt,p_error)
 on conflict(user_id,event_id) do update set status=excluded.status,attempts=pa_brain_delivery.attempts+case when p_status='pending' then 1 else 0 end,receipt=excluded.receipt,last_error=excluded.last_error,updated_at=clock_timestamp() returning * into d;
 insert into public.pa_brain_cursor(scope_key,user_id) values(e.scope_key,p_user) on conflict do nothing;
 select cursor into cur from public.pa_brain_cursor where scope_key=e.scope_key for update;
 loop
   exit when not exists(select 1 from public.pa_brain_delivery where user_id=p_user and scope_key=e.scope_key and producer_sequence=cur+1 and status='delivered');
   cur:=cur+1;
 end loop;
 update public.pa_brain_cursor set cursor=cur where scope_key=e.scope_key;
 return to_jsonb(d)||jsonb_build_object('cursor',cur);
end $$;
-- Delivery eligibility is separate from the contiguous acknowledged cursor.
-- A blocked historical event must not starve newer events or controls.
create function public.pa_reader_delivery_state(p_user uuid,p_workspace uuid) returns jsonb language sql stable security definer set search_path='' as $$
 with rows as (
 select e.event_id,e.producer_sequence,case when d.status='pending' and d.attempts>=3 then 'blocked' else coalesce(d.status,'pending') end status,coalesce(d.attempts,0) attempts,d.receipt,d.last_error
 from public.pa_bridge_outbox e left join public.pa_brain_delivery d on d.user_id=e.user_id and d.event_id=e.event_id
 where e.user_id=p_user and e.scope_key=p_user::text||':'||coalesce(p_workspace::text,'personal')
 ), visible as (select * from rows order by case status when 'blocked' then 0 when 'pending' then 1 else 2 end,producer_sequence desc limit 100)
 select jsonb_build_object('cursor',coalesce((select cursor from public.pa_brain_cursor where user_id=p_user and scope_key=p_user::text||':'||coalesce(p_workspace::text,'personal')),0),
 'deliveries',(select coalesce(jsonb_agg(to_jsonb(visible) order by case status when 'blocked' then 0 when 'pending' then 1 else 2 end,producer_sequence desc),'[]') from visible),
 'blocked_count',(select count(*) from rows where status='blocked'),'pending_count',(select count(*) from rows where status='pending'),'delivered_count',(select count(*) from rows where status='delivered'));
$$;
revoke all on function public.pa_reader_delivery_state(uuid,uuid) from public,anon,authenticated;
grant execute on function public.pa_reader_delivery_state(uuid,uuid) to service_role;
create function public.pa_reader_pending(p_user uuid,p_workspace uuid,p_retry boolean default false) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(batch) order by batch.attempted_at,batch.producer_sequence),'[]') from (
 select e.envelope,d.status,d.attempts,coalesce(d.updated_at,e.created_at) attempted_at,e.producer_sequence from public.pa_bridge_outbox e
 left join public.pa_brain_delivery d on d.user_id=e.user_id and d.event_id=e.event_id
 where e.user_id=p_user and e.scope_key=p_user::text||':'||coalesce(p_workspace::text,'personal')
 and d.status is distinct from 'delivered'
 and (p_retry or (d.status is distinct from 'blocked' and coalesce(d.attempts,0)<3))
 order by coalesce(d.updated_at,e.created_at),e.producer_sequence limit 100
 ) batch;
$$;
revoke all on function public.pa_reader_pending(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.pa_reader_pending(uuid,uuid,boolean) to service_role;
create index pa_brain_delivery_scope on public.pa_brain_delivery(user_id,scope_key,producer_sequence);
create index pa_brain_result_generated on public.pa_brain_result(user_id,generated_at desc);
create function public.pa_reader_ready() returns boolean language sql set search_path='' as $$
 select to_regclass('public.pa_brain_result') is not null and to_regclass('public.pa_brain_delivery') is not null and to_regclass('public.pa_brain_cursor') is not null
 and has_function_privilege('service_role','public.pa_reader_pending(uuid,uuid,boolean)','EXECUTE') and has_function_privilege('service_role','public.pa_reader_delivery_state(uuid,uuid)','EXECUTE')
 and has_function_privilege('service_role','public.pa_reader_event_context(uuid,uuid)','EXECUTE')
 and has_function_privilege('service_role','public.pa_reader_context(uuid,uuid)','EXECUTE') and has_function_privilege('service_role','public.pa_reader_delivery(uuid,uuid,text,text,jsonb,text)','EXECUTE');
$$;
revoke all on function public.pa_reader_context(uuid,uuid),public.pa_reader_delivery(uuid,uuid,text,text,jsonb,text),public.pa_reader_ready() from public,anon,authenticated;
grant execute on function public.pa_reader_context(uuid,uuid),public.pa_reader_delivery(uuid,uuid,text,text,jsonb,text),public.pa_reader_ready() to service_role;
commit;
