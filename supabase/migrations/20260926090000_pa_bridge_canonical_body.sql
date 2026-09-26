-- Bridge snapshots read the canonical revision body. Canonical capture (capture-v2)
-- keeps the article text in knowledge_content_revision and leaves a placeholder in
-- saved_urls.content; the bridge used to snapshot that placeholder. PA Cloud's
-- canonical text is the authority: prefer the current revision body whenever it
-- exists, and fall back to the legacy column only for rows that predate canonical
-- capture. Additive: function redefinitions and one helper; no data rewrite.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

-- Current usable body of a content item: the current revision when it carries text
-- (same rule brain_reading_access uses), else null.
create or replace function public.pa_bridge_canonical_body(p_user uuid,p_item uuid)
returns text language sql stable security definer set search_path='' as $$
 select r.body_text from public.content_item ci
  join public.knowledge_content_revision r on r.user_id=ci.user_id and r.item_id=ci.id and r.id=ci.current_revision_id
  where ci.user_id=p_user and ci.id=p_item and r.extraction_state in ('complete','partial') and length(r.body_text)>0
$$;
revoke all on function public.pa_bridge_canonical_body(uuid,uuid) from public,anon,authenticated;
grant execute on function public.pa_bridge_canonical_body(uuid,uuid) to service_role;

-- What the app must compare a snapshot against: the canonical body, else the legacy column.
create or replace function public.pa_bridge_current_body_sha256(p_user uuid,p_saved uuid)
returns text language sql stable security definer set search_path='' as $$
 select encode(sha256(convert_to(coalesce(public.pa_bridge_canonical_body(p_user,l.content_item_id),s.content,''),'UTF8')),'hex')
  from public.saved_urls s left join public.pa_source_link l on l.user_id=s.user_id and l.saved_url_id=s.id
  where s.user_id=p_user and s.id=p_saved
$$;
revoke all on function public.pa_bridge_current_body_sha256(uuid,uuid) from public,anon,authenticated;
grant execute on function public.pa_bridge_current_body_sha256(uuid,uuid) to service_role;

-- Snapshot: the supplied text must be the current body of the item (canonical or legacy).
create or replace function public.pa_bridge_snapshot(p_user uuid,p_item uuid,p_saved uuid,p_raw text,p_available boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.content_item; v public.pa_source_version; prior public.pa_source_version; hash text; canonical_body text; legacy_body text;
begin
  select * into c from public.content_item where id=p_item and user_id=p_user for update;
  if not found or not exists(select 1 from public.saved_urls where id=p_saved and user_id=p_user) or not exists(select 1 from public.pa_source_link where user_id=p_user and saved_url_id=p_saved and content_item_id=p_item) then raise exception 'scope_denied'; end if;
  if p_available is null then raise exception 'invalid_schema'; end if;
  canonical_body:=public.pa_bridge_canonical_body(p_user,p_item);
  select content into legacy_body from public.saved_urls where id=p_saved and user_id=p_user;
  -- Only the current body is snapshot-able: when a canonical revision exists the legacy column (placeholder) is not accepted.
  if p_available and p_raw is distinct from coalesce(canonical_body,legacy_body) then raise exception 'revision_conflict'; end if;
  if p_available and (p_raw is null or octet_length(p_raw)>1048576) then raise exception 'input_limit'; end if;
  if not p_available then p_raw:=null; end if;
  hash:=case when p_raw is null then null else encode(sha256(convert_to(p_raw,'UTF8')),'hex') end;
  select sv.* into prior from public.pa_source_version sv join public.pa_source_link l on l.version_id=sv.version_id
    where l.user_id=p_user and l.saved_url_id=p_saved and sv.content_item_id=p_item;
  if prior.version_id is not null and prior.raw_sha256 is not distinct from hash and prior.workspace_id is not distinct from c.workspace_id then return to_jsonb(prior); end if;
  select * into prior from public.pa_source_version where user_id=p_user and content_item_id=p_item order by ingested_at desc,version_id desc limit 1;
  if prior.version_id is not null and prior.raw_sha256 is not distinct from hash and prior.workspace_id is not distinct from c.workspace_id then
    update public.pa_source_link set version_id=prior.version_id where user_id=p_user and saved_url_id=p_saved;
    return to_jsonb(prior);
  end if;
  insert into public.pa_source_version(user_id,content_item_id,source_id,workspace_id,supersedes_version_id,raw_text,raw_sha256,normalized_text_sha256,extraction_status,canonical_uri)
    values(p_user,p_item,c.canonical_id,c.workspace_id,prior.version_id,p_raw,hash,
      case when p_raw is null then null else encode(sha256(convert_to(replace(replace(p_raw,E'\r\n',E'\n'),E'\r',E'\n'),'UTF8')),'hex') end,
      case when p_available then 'available' else 'content_unavailable' end,c.url_norm)
    returning * into v;
  update public.pa_source_link set version_id=v.version_id where user_id=p_user and saved_url_id=p_saved;
  return to_jsonb(v);
end $$;

-- Capture: snapshot the canonical body when it exists, else the legacy column.
create or replace function public.pa_bridge_capture(p_user uuid,p_saved uuid,p_candidate uuid,p_title text,p_url text,p_channel text,p_signal text,p_workspace uuid,p_available boolean)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='5s' as $$
declare s public.saved_urls; c public.content_item; v jsonb; candidates integer; body text;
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
 body:=coalesce(public.pa_bridge_canonical_body(p_user,c.id),s.content);
 v:=public.pa_bridge_snapshot(p_user,c.id,p_saved,body,p_available and body is not null);
 return jsonb_build_object('contentItemId',c.id,'canonicalId',c.canonical_id,'workspaceId',c.workspace_id,'versionId',v->>'version_id','bridgeState','ready','assetId',null);
end $$;

-- Export: a current snapshot must match the current body (canonical or legacy).
create or replace function public.pa_bridge_export_snapshot(p_user uuid,p_saved uuid,p_version uuid,p_grant uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare s public.saved_urls; c public.content_item; v public.pa_source_version; g public.pa_bridge_grant; scope_state public.pa_bridge_scope;
begin
 select * into s from public.saved_urls where id=p_saved and user_id=p_user;
 if not found then raise exception 'scope_denied'; end if;
 select ci.* into c from public.content_item ci join public.pa_source_link l on l.content_item_id=ci.id and l.user_id=ci.user_id where l.user_id=p_user and l.saved_url_id=p_saved;
 if not found then raise exception 'source_unavailable'; end if;
 select * into v from public.pa_source_version where content_item_id=c.id and user_id=p_user and (version_id=coalesce(p_version,(select version_id from public.pa_source_link where user_id=p_user and saved_url_id=p_saved))) order by ingested_at desc,version_id desc limit 1;
 if not found then raise exception 'source_unavailable'; end if;
 if v.workspace_id is distinct from c.workspace_id then raise exception 'scope_denied'; end if;
 if p_version is null and v.extraction_status='available' and v.raw_sha256 is distinct from public.pa_bridge_current_body_sha256(p_user,p_saved) then raise exception 'source_unavailable'; end if;
 select * into scope_state from public.pa_bridge_scope where scope_key=p_user::text||':'||coalesce(c.workspace_id::text,'personal');
 if scope_state.revoked_at is not null then raise exception 'scope_revoked'; end if;
 if c.bridge_withdrawn_at is not null or s.bridge_withdrawn_at is not null then raise exception 'source_withdrawn'; end if;
 select * into g from public.pa_bridge_grant where user_id=p_user and source_id=c.canonical_id and grant_id=p_grant;
 if not found then raise exception 'policy_blocked'; end if;
 return jsonb_build_object('saved',to_jsonb(s)-'content','canonical',to_jsonb(c),'version',to_jsonb(v),
  'scope',jsonb_build_object('user_id',p_user,'workspace_id',c.workspace_id),'config',jsonb_build_object('rights',g.policy,'grant',g.processing_grant));
end $$;
-- Reader value events: the snapshot must match the current body (canonical or legacy), same rule as export.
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
    if v.raw_sha256 is distinct from public.pa_bridge_current_body_sha256(p_user,p_saved) then raise exception 'source_unavailable'; end if;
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
-- Reader context: the content hash the Reader compares result packs against follows the same current-body rule.
create or replace function public.pa_reader_context(p_user uuid,p_saved uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare source uuid;
begin
 if not exists(select 1 from public.saved_urls where user_id=p_user and id=p_saved) then raise exception 'scope_denied'; end if;
 select v.source_id into source from public.pa_source_link l join public.pa_source_version v on v.version_id=l.version_id where l.user_id=p_user and l.saved_url_id=p_saved;
 return jsonb_build_object(
 'results',(select coalesce(jsonb_agg(r.pack || jsonb_build_object('stored_payload_digest',r.payload_digest) order by r.generated_at desc,r.imported_at desc),'[]') from public.pa_brain_result r where r.user_id=p_user and exists(select 1 from jsonb_array_elements(r.pack->'result'->'source_refs') x where x->>'source_id'=source::text)),
 'sources',(select coalesce(jsonb_agg(jsonb_build_object('saved_id',s.id,'content_hash',public.pa_bridge_current_body_sha256(p_user,s.id),'source_id',v.source_id,'version_id',v.version_id,'raw_sha256',v.raw_sha256,'normalized_text_sha256',v.normalized_text_sha256,'raw_text',v.raw_text,'workspace_id',c.workspace_id,'version_workspace_id',v.workspace_id,'withdrawn',s.bridge_withdrawn_at is not null or c.bridge_withdrawn_at is not null,'scope_revoked',coalesce(bs.revoked_at is not null,false))), '[]') from public.saved_urls s join public.pa_source_link l on l.user_id=s.user_id and l.saved_url_id=s.id join public.pa_source_version v on v.version_id=l.version_id join public.content_item c on c.id=l.content_item_id left join public.pa_bridge_scope bs on bs.scope_key=p_user::text||':'||coalesce(c.workspace_id::text,'personal') where s.user_id=p_user and (s.id=p_saved or exists(select 1 from public.pa_brain_result r cross join lateral jsonb_array_elements(r.pack->'result'->'source_refs') ref where r.user_id=p_user and ref->>'source_id'=v.source_id::text and exists(select 1 from jsonb_array_elements(r.pack->'result'->'source_refs') target where target->>'source_id'=source::text)))),
 'configs',(select coalesce(jsonb_agg(jsonb_build_object('rights',g.policy,'grant',g.processing_grant)),'[]') from public.pa_bridge_grant g where g.user_id=p_user));
end $$;
commit;
