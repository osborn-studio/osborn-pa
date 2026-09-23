-- Integrate S1/S3 with canonical reader writes. Does not activate any user fence.
-- Apply together with the preceding bridge migrations before enabling bridge flags.
begin;
-- BEFORE triggers run by name: validate the requested row change before advancing
-- the server-owned CAS counter. Existing reader/extraction permits stay exact.
do $$ begin
 if exists(select 1 from pg_catalog.pg_trigger where tgrelid='public.saved_urls'::regclass and tgname='bridge_state_revision') then
  alter trigger bridge_state_revision on public.saved_urls rename to zz_pa_bridge_revision;
 end if;
end $$;
CREATE OR REPLACE FUNCTION knowledge_fence_private.matches(p_op text,p_relation text,p_old jsonb,p_new jsonb,p_expected jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog SET timezone='UTC' AS $$
DECLARE keys text[]; rest jsonb; e record; defaults jsonb;
BEGIN
  IF p_new IS NULL OR p_expected IS NULL OR jsonb_typeof(p_expected)<>'object' OR p_expected='{}'::jsonb THEN RETURN false; END IF;
  FOR e IN SELECT key,value FROM jsonb_each(p_expected) LOOP
    IF NOT(p_new ? e.key) OR p_new->e.key IS DISTINCT FROM e.value THEN RETURN false; END IF;
  END LOOP;
  SELECT array_agg(key) INTO keys FROM jsonb_object_keys(p_expected) AS x(key);
  IF p_op='UPDATE' THEN
    RETURN p_new->'id'=p_old->'id' AND p_new->'user_id'=p_old->'user_id'
      AND p_new-keys=p_old-keys;
  END IF;
  IF p_op<>'INSERT' THEN RETURN false; END IF;
  IF p_new->>'id' IS NULL THEN RETURN false; END IF;
  IF p_new ? 'created_at' AND p_new->'created_at'<>'null'::jsonb AND p_new->'created_at' IS DISTINCT FROM to_jsonb(now()) THEN RETURN false; END IF;
  IF p_new ? 'updated_at' AND p_new->'updated_at'<>'null'::jsonb AND p_new->'updated_at' IS DISTINCT FROM to_jsonb(now()) THEN RETURN false; END IF;
  defaults:=CASE WHEN p_relation='saved_urls' THEN '{"corpus_state":"pending","action_state":"pending","review_priority":50,"bridge_revision":0}'::jsonb
    ELSE '{"retry_count":0}'::jsonb END;
  rest:=p_new-keys-ARRAY['id','created_at','updated_at'];
  FOR e IN SELECT key,value FROM jsonb_each(rest) LOOP
    IF e.value<>'null'::jsonb AND (NOT(defaults ? e.key) OR defaults->e.key IS DISTINCT FROM e.value) THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;
create or replace function public.pa_bridge_event_apply(p_user uuid,p_saved uuid,p_event uuid,p_type text,p_expected bigint,p_config jsonb default null,p_occurred_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='5s' as $$
declare s public.saved_urls; c public.content_item; v public.pa_source_version;
  prior public.pa_bridge_outbox; req jsonb; env jsonb; sk text; seq bigint; stamp text; scope jsonb; sr jsonb; reader_result jsonb; permit_id uuid; withdrawn timestamptz; reader_status text;
begin
  if p_type not in ('knowledge.read','knowledge.unread','knowledge.starred','knowledge.unstarred','knowledge.archived','knowledge.unarchived','source.withdrawn','scope.revoked','rights.changed','reading.value.worth_reading','reading.value.defer','reading.value.not_relevant','reading.value.changed_view','reading.value.action_taken') or p_event is null or p_expected is null or p_expected<0 then raise exception 'invalid_schema'; end if;
  req:=jsonb_build_object('item',p_saved,'type',p_type,'expected',p_expected,'config',p_config,'occurred_at',p_occurred_at);
  if p_occurred_at is not null and (p_occurred_at > clock_timestamp()+interval '5 minutes' or p_occurred_at < '1970-01-01'::timestamptz) then raise exception 'invalid_schema'; end if;
  -- Use the canonical account-first lock order before saved-row and bridge locks.
  perform 1 from public.knowledge_capture_account where user_id=p_user for update;
  if not found then raise exception 'source_unavailable'; end if;
  if not exists(select 1 from public.knowledge_legacy_write_policies where user_id=p_user) then raise exception 'canonical_fence_required'; end if;
  -- Serialize idempotency checks across items before state locks (avoids conflict races).
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into prior from public.pa_bridge_outbox where user_id=p_user and event_id=p_event;
  if found then
    if prior.request_body<>req then raise exception 'idempotency_conflict'; end if;
    return jsonb_build_object('status','duplicate','event',prior.envelope);
  end if;
  if exists(select 1 from public.knowledge_legacy_reader_receipt where user_id=p_user and event_uuid=p_event) then raise exception 'idempotency_conflict'; end if;
  select * into s from public.saved_urls where id=p_saved and user_id=p_user for update;
  if not found then raise exception 'scope_denied'; end if;
  if s.bridge_revision<>p_expected then raise exception 'revision_conflict'; end if;
  select ci.* into c from public.content_item ci join public.pa_source_link l on l.content_item_id=ci.id and l.user_id=ci.user_id where l.saved_url_id=p_saved and l.user_id=p_user and ci.saved_url_id=p_saved and ci.removed_at is null for update of ci;
  if not found then raise exception 'source_unavailable'; end if;
  select * into v from public.pa_source_version where content_item_id=c.id and user_id=p_user and version_id=(select version_id from public.pa_source_link where user_id=p_user and saved_url_id=p_saved) and workspace_id is not distinct from c.workspace_id;
  if not found then raise exception 'source_unavailable'; end if;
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
  -- Canonical reader state, activity, and durable receipt remain one transaction.
  -- A no-op still represents a distinct bridge feedback event, so advance CAS once.
  if p_type like 'knowledge.%' then
    reader_status:=case p_type when 'knowledge.read' then 'read' when 'knowledge.unread' then 'unread'
      when 'knowledge.starred' then 'star' when 'knowledge.unstarred' then 'unstar'
      when 'knowledge.archived' then 'archive' when 'knowledge.unarchived' then 'unarchive' end;
    reader_result:=public.knowledge_legacy_reader_status(p_user,p_saved,p_event,reader_status);
    select * into s from public.saved_urls where id=p_saved and user_id=p_user;
  end if;
  if s.bridge_revision=p_expected then
    withdrawn:=case when p_type='source.withdrawn' then clock_timestamp() else s.bridge_withdrawn_at end;
    permit_id:=knowledge_fence_private.permit(p_user,'saved_urls','UPDATE',s.id,
      jsonb_build_object('bridge_withdrawn_at',withdrawn));
    update public.saved_urls set bridge_withdrawn_at=withdrawn
      where id=p_saved and user_id=p_user returning * into s;
    perform knowledge_fence_private.finish(permit_id);
  end if;
  if s.bridge_revision<>p_expected+1 then raise exception 'revision_conflict'; end if;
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

-- Durable negative receipts prevent late retries from resurrecting an explicitly rejected event.
create table if not exists public.pa_bridge_rejection (
 user_id uuid not null references auth.users(id), event_id uuid not null,
 request_body jsonb not null, error_code text not null,
 created_at timestamptz not null default clock_timestamp(), primary key(user_id,event_id),
 check(octet_length(request_body::text)<=65536)
);
alter table public.pa_bridge_rejection enable row level security;
revoke all on public.pa_bridge_rejection from public,anon,authenticated,service_role;
create or replace trigger immutable_bridge_rejection before update or delete on public.pa_bridge_rejection
 for each row execute function public.pa_bridge_immutable();
revoke all on function public.pa_bridge_event_apply(uuid,uuid,uuid,text,bigint,jsonb,timestamptz) from public,anon,authenticated,service_role;
create or replace function public.pa_bridge_event(p_user uuid,p_saved uuid,p_event uuid,p_type text,p_expected bigint,p_config jsonb default null,p_occurred_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='5s' as $$
declare req jsonb; prior public.pa_bridge_rejection; problem text;
begin
 perform 1 from public.knowledge_capture_account where user_id=p_user for update;
 if not found then raise exception 'source_unavailable'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 req:=jsonb_build_object('item',p_saved,'type',p_type,'expected',p_expected,'config',p_config,'occurred_at',p_occurred_at);
 -- Never label a previously committed event absent, even when policy/readiness changes.
 if exists(select 1 from public.pa_bridge_outbox where user_id=p_user and event_id=p_event) then
  return public.pa_bridge_event_apply(p_user,p_saved,p_event,p_type,p_expected,p_config,p_occurred_at);
 end if;
 select * into prior from public.pa_bridge_rejection where user_id=p_user and event_id=p_event;
 if found then
  if prior.request_body<>req then raise exception 'idempotency_conflict'; end if;
  return jsonb_build_object('status','rejected','error',prior.error_code,'event_absent',true,'event_id',p_event);
 end if;
 begin
  return public.pa_bridge_event_apply(p_user,p_saved,p_event,p_type,p_expected,p_config,p_occurred_at);
 exception when others then
  get stacked diagnostics problem=MESSAGE_TEXT;
  if problem not in ('revision_conflict','scope_denied','source_unavailable','source_withdrawn',
    'LEGACY_READER_DRIFT','READER_MAPPING_CONFLICT','CANONICAL_IMPORT_REQUIRED','READER_NOT_FOUND') then raise; end if;
  -- The nested transaction has rolled back ALL partial reader/outbox mutations.
  insert into public.pa_bridge_rejection(user_id,event_id,request_body,error_code) values(p_user,p_event,req,problem);
  return jsonb_build_object('status','rejected','error',problem,'event_absent',true,'event_id',p_event);
 end;
end $$;

-- Existing canonical capture owns identity; bridge only attaches its snapshot.
create or replace function public.pa_bridge_capture(p_user uuid,p_saved uuid,p_candidate uuid,p_title text,p_url text,p_channel text,p_signal text,p_workspace uuid,p_available boolean)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='5s' as $$
declare s public.saved_urls; c public.content_item; v jsonb; candidates integer;
begin
 perform 1 from public.knowledge_capture_account where user_id=p_user for update;
 if not found then raise exception 'source_unavailable'; end if;
 if not exists(select 1 from public.knowledge_legacy_write_policies where user_id=p_user) then raise exception 'canonical_fence_required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into s from public.saved_urls where id=p_saved and user_id=p_user for update;
 if not found then raise exception 'scope_denied'; end if;
 select count(*) into candidates from public.content_item where user_id=p_user and saved_url_id=p_saved and removed_at is null;
 if candidates<>1 then raise exception 'ambiguous_identity'; end if;
 select * into c from public.content_item where user_id=p_user and saved_url_id=p_saved and removed_at is null for update;
 if exists(select 1 from public.pa_source_link where user_id=p_user and saved_url_id=p_saved and content_item_id<>c.id) then raise exception 'ambiguous_identity'; end if;
 insert into public.pa_source_link(user_id,saved_url_id,content_item_id) values(p_user,p_saved,c.id) on conflict(user_id,saved_url_id) do nothing;
 v:=public.pa_bridge_snapshot(p_user,c.id,p_saved,s.content,p_available and s.content is not null);
 return jsonb_build_object('contentItemId',c.id,'canonicalId',c.canonical_id,'workspaceId',c.workspace_id,'versionId',v->>'version_id','bridgeState','ready','assetId',null);
end $$;
create or replace function public.pa_bridge_ready() returns jsonb language sql set search_path='' as $$
 select jsonb_build_object('version','1.0','canonical_reader',true,'ready',
   to_regclass('public.pa_bridge_rejection') is not null
   and not has_function_privilege('service_role','public.pa_bridge_event_apply(uuid,uuid,uuid,text,bigint,jsonb,timestamptz)','EXECUTE')
   and exists(select 1 from pg_catalog.pg_trigger where tgrelid='public.pa_bridge_rejection'::regclass and tgname='immutable_bridge_rejection' and tgenabled='O')
   and to_regclass('public.pa_source_version') is not null and to_regclass('public.pa_source_link') is not null
   and to_regclass('public.pa_bridge_scope') is not null and to_regclass('public.pa_bridge_grant') is not null and to_regclass('public.pa_bridge_outbox') is not null
   and exists(select 1 from information_schema.columns where table_schema='public' and table_name='saved_urls' and column_name='bridge_revision')
   and exists(select 1 from pg_catalog.pg_trigger where tgname='immutable_source_version' and tgenabled='O')
   and exists(select 1 from pg_catalog.pg_trigger where tgname='immutable_bridge_event' and tgenabled='O')
   and exists(select 1 from pg_catalog.pg_trigger where tgname='zz_pa_bridge_revision' and tgenabled='O')
   and has_function_privilege('service_role','public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean)','EXECUTE')
   and has_function_privilege('service_role','public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz)','EXECUTE')
   and has_function_privilege('service_role','public.pa_bridge_export_snapshot(uuid,uuid,uuid,uuid)','EXECUTE'));
$$;
-- Bridge and legacy events share an idempotency namespace. Preserve legacy receipt replay.
create or replace function public.knowledge_legacy_reader_status(p_user uuid,p_saved uuid,p_event uuid,p_status text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='5s' as $$
declare
  s public.saved_urls; i public.content_item; r public.knowledge_reader_state;
  prior public.knowledge_legacy_reader_receipt; mapped uuid; imported uuid; mapping_count bigint; fingerprint text;
  changed boolean:=false; permit_id uuid; result jsonb; event_type text;
begin
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'READER_READ_COMMITTED_REQUIRED' using errcode='0A000'; end if;
  if p_user is null or p_saved is null or p_event is null or p_status is null
    or p_status not in ('read','unread','archive','unarchive','star','unstar') then
    raise exception 'INVALID_READER_STATUS' using errcode='22023'; end if;
  -- Import or capture must already have provisioned the account. Serialize even different
  -- items reusing the same request UUID before looking up a receipt.
  perform 1 from public.knowledge_capture_account where user_id=p_user for update;
  if not found then raise exception 'READER_NOT_FOUND' using errcode='P0002'; end if;
  select * into prior from public.knowledge_legacy_reader_receipt where user_id=p_user and event_uuid=p_event;
  if prior.event_uuid is null and (exists(select 1 from public.pa_bridge_outbox where user_id=p_user and event_id=p_event) or exists(select 1 from public.pa_bridge_rejection where user_id=p_user and event_id=p_event)) then
    raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001'; end if;
  if prior.event_uuid is not null and (prior.saved_url_id<>p_saved or prior.status<>p_status) then
    raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001'; end if;
  select * into s from public.saved_urls where user_id=p_user and id=p_saved for update;
  if not found then raise exception 'READER_NOT_FOUND' using errcode='P0002'; end if;
  -- Canonical capture creates content_item.saved_url_id without an import row.
  -- Resolve the canonical relation for both new captures and imported history.
  select count(*),min(id::text)::uuid into mapping_count,mapped from public.content_item
    where user_id=p_user and saved_url_id=p_saved and removed_at is null;
  if mapping_count=0 then raise exception 'CANONICAL_IMPORT_REQUIRED' using errcode='P0001'; end if;
  if mapping_count<>1 then raise exception 'READER_MAPPING_CONFLICT' using errcode='P0001'; end if;
  select item_id into imported from public.knowledge_legacy_import where user_id=p_user and saved_url_id=p_saved;
  if found and imported is distinct from mapped then raise exception 'READER_MAPPING_CONFLICT' using errcode='P0001'; end if;
  select * into i from public.content_item where user_id=p_user and id=mapped and saved_url_id=p_saved and removed_at is null for update;
  if not found then raise exception 'READER_NOT_FOUND' using errcode='P0002'; end if;
  if prior.event_uuid is not null then return prior.result; end if;

  perform a.user_id,a.event_type,a.entity_type,a.entity_id,a.source_channel,a.occurred_at,a.metadata from public.activity_events a limit 0;
  fingerprint:=encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex');
  select * into r from public.knowledge_reader_state where user_id=p_user and item_id=i.id;
  if r.legacy_status_initialized_at is null then
    insert into public.knowledge_reader_state(user_id,item_id,row_version,read_at,starred_at,archived_at,
      legacy_status_initialized_at,legacy_status_saved_id,legacy_status_baseline_hash,legacy_status_projection_hash)
    values(p_user,i.id,0,s.read_at,s.starred_at,s.archived_at,now(),s.id,fingerprint,fingerprint)
    on conflict(user_id,item_id) do update set
      read_at=excluded.read_at,starred_at=excluded.starred_at,archived_at=excluded.archived_at,
      legacy_status_initialized_at=excluded.legacy_status_initialized_at,legacy_status_saved_id=excluded.legacy_status_saved_id,
      legacy_status_baseline_hash=excluded.legacy_status_baseline_hash,legacy_status_projection_hash=excluded.legacy_status_projection_hash
    returning * into r;
  elsif r.legacy_status_saved_id is distinct from s.id
    or r.read_at is distinct from s.read_at or r.starred_at is distinct from s.starred_at or r.archived_at is distinct from s.archived_at then
    raise exception 'LEGACY_READER_DRIFT' using errcode='P0001';
  end if;

  case p_status
    when 'read' then changed:=r.read_at is null; if changed then r.read_at:=now(); end if; event_type:='knowledge.read';
    when 'unread' then changed:=r.read_at is not null; r.read_at:=null; event_type:='knowledge.unread';
    when 'star' then changed:=r.starred_at is null; if changed then r.starred_at:=now(); end if; event_type:='knowledge.starred';
    when 'unstar' then changed:=r.starred_at is not null; r.starred_at:=null; event_type:='knowledge.unstarred';
    when 'archive' then changed:=r.archived_at is null or r.read_at is null;
      if changed then r.archived_at:=coalesce(r.archived_at,now()); r.read_at:=coalesce(r.read_at,now()); end if; event_type:='knowledge.archived';
    when 'unarchive' then changed:=r.archived_at is not null; r.archived_at:=null; event_type:='knowledge.unarchived';
  end case;
  if changed then
    permit_id:=knowledge_fence_private.permit(p_user,'saved_urls','UPDATE',s.id,
      jsonb_build_object('read_at',r.read_at,'starred_at',r.starred_at,'archived_at',r.archived_at));
    update public.saved_urls set read_at=r.read_at,starred_at=r.starred_at,archived_at=r.archived_at
      where user_id=p_user and id=s.id returning * into s;
    perform knowledge_fence_private.finish(permit_id);
    update public.knowledge_reader_state set read_at=r.read_at,starred_at=r.starred_at,archived_at=r.archived_at,
      legacy_status_projection_hash=encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex')
      where user_id=p_user and item_id=i.id returning * into r;
    insert into public.activity_events(user_id,event_type,entity_type,entity_id,source_channel,metadata)
      values(p_user,event_type,'knowledge',s.id::text,s.channel,jsonb_build_object('event_uuid',p_event,'item_id',i.id));
  end if;
  result:=jsonb_build_object('ok',true,'id',s.id,'status',p_status,'event_uuid',p_event,'changed',changed,'bridge_revision',s.bridge_revision,
    'canonical',jsonb_build_object('content_item_id',i.id,'canonical_id',i.canonical_id,'canonical_path',i.canonical_path),
    'reader_state',to_jsonb(r));
  insert into public.knowledge_legacy_reader_receipt(user_id,event_uuid,saved_url_id,item_id,status,result)
    values(p_user,p_event,s.id,i.id,p_status,result);
  return result;
end $$;
revoke all on function public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean),public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz) from public,anon,authenticated;
grant execute on function public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean),public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz) to service_role;
commit;
