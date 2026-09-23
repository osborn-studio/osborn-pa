-- S1 additive, disabled until PA_BRIDGE_ENABLED=on and readiness RPC succeeds.
begin;
alter table public.saved_urls add column if not exists bridge_revision bigint not null default 0;
alter table public.saved_urls add column if not exists bridge_withdrawn_at timestamptz;
alter table public.content_item add column if not exists bridge_withdrawn_at timestamptz;
create table public.pa_source_version (
  version_id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  content_item_id uuid not null references public.content_item(id),
  source_id uuid not null,
  workspace_id uuid,
  supersedes_version_id uuid references public.pa_source_version(version_id),
  raw_text text,
  raw_sha256 text,
  normalized_text_sha256 text,
  normalization_version text not null default 'pa-text/1.0' check (normalization_version = 'pa-text/1.0'),
  extraction_status text not null check (extraction_status in ('available','content_unavailable')),
  canonical_uri text,
  first_observed_at timestamptz not null default clock_timestamp(),
  ingested_at timestamptz not null default clock_timestamp(),
  check ((extraction_status = 'available' and raw_text is not null and raw_sha256 is not null and normalized_text_sha256 is not null and raw_sha256 = encode(sha256(convert_to(raw_text,'UTF8')),'hex')
    and normalized_text_sha256 = encode(sha256(convert_to(replace(replace(raw_text,E'\r\n',E'\n'),E'\r',E'\n'),'UTF8')),'hex'))
    or (extraction_status = 'content_unavailable' and raw_text is null and raw_sha256 is null and normalized_text_sha256 is null)),
  check (octet_length(raw_text) <= 1048576)
);
create index pa_source_version_item on public.pa_source_version(user_id,content_item_id,ingested_at desc);
-- Explicit many-to-one legacy mapping; ambiguous legacy rows require operator repair.
create table public.pa_source_link (
  user_id uuid not null references auth.users(id),
  saved_url_id uuid not null references public.saved_urls(id) on delete cascade,
  content_item_id uuid not null references public.content_item(id),
  version_id uuid references public.pa_source_version(version_id),
  primary key(user_id,saved_url_id)
);
insert into public.pa_source_link(user_id,saved_url_id,content_item_id)
 select c.user_id,c.saved_url_id,(array_agg(c.id))[1] from public.content_item c
 join public.saved_urls s on s.id=c.saved_url_id and s.user_id=c.user_id
 group by c.user_id,c.saved_url_id having count(*)=1;
alter table public.pa_source_link enable row level security;
revoke all on public.pa_source_link from anon,authenticated;
grant all on public.pa_source_link to service_role;
create table public.pa_bridge_scope (
  scope_key text primary key,
  user_id uuid not null references auth.users(id),
  workspace_id uuid,
  sequence bigint not null default 0 check(sequence between 0 and 9007199254740991),
  revoked_at timestamptz
);
create table public.pa_bridge_grant (
  user_id uuid not null references auth.users(id),
  grant_id uuid not null,
  source_id uuid not null,
  policy jsonb not null,
  processing_grant jsonb not null,
  primary key(user_id,grant_id)
);
create table public.pa_bridge_outbox (
  user_id uuid not null references auth.users(id),
  event_id uuid not null,
  scope_key text not null,
  producer_sequence bigint not null,
  request_body jsonb not null,
  envelope jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(user_id,event_id),
  unique(scope_key,producer_sequence),
  check (octet_length(envelope::text) <= 65536)
);
-- Same owner predicates regardless of the legacy MULTI_TENANT_READS switch.
alter table public.pa_source_version enable row level security;
alter table public.pa_bridge_scope enable row level security;
alter table public.pa_bridge_grant enable row level security;
alter table public.pa_bridge_outbox enable row level security;
revoke all on public.pa_source_version, public.pa_bridge_scope, public.pa_bridge_grant, public.pa_bridge_outbox from anon, authenticated;
grant all on public.pa_source_version, public.pa_bridge_scope, public.pa_bridge_grant, public.pa_bridge_outbox to service_role;
create function public.pa_bridge_immutable() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'immutable_record'; end $$;
create trigger immutable_source_version before update or delete on public.pa_source_version for each row execute function public.pa_bridge_immutable();
create trigger immutable_bridge_event before update or delete on public.pa_bridge_outbox for each row execute function public.pa_bridge_immutable();
create function public.pa_bridge_revision() returns trigger language plpgsql set search_path='' as $$
begin if old.bridge_revision>=9007199254740991 then raise exception 'revision_limit'; end if; new.bridge_revision := old.bridge_revision + 1; return new; end $$;
create trigger bridge_state_revision before update of read_at,starred_at,archived_at,bridge_withdrawn_at on public.saved_urls for each row execute function public.pa_bridge_revision();

create function public.pa_bridge_ready() returns jsonb language sql set search_path='' as $$
 select jsonb_build_object('version','1.0','ready',true);
$$;

-- Persist a snapshot only from owned canonical+legacy rows. Observation time is NOW, never backdated from saved_urls.
create function public.pa_bridge_snapshot(p_user uuid,p_item uuid,p_saved uuid,p_raw text,p_available boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.content_item; v public.pa_source_version; prior public.pa_source_version; hash text;
begin
  select * into c from public.content_item where id=p_item and user_id=p_user for update;
  if not found or not exists(select 1 from public.saved_urls where id=p_saved and user_id=p_user) or not exists(select 1 from public.pa_source_link where user_id=p_user and saved_url_id=p_saved and content_item_id=p_item) then raise exception 'scope_denied'; end if;
  if p_available is null then raise exception 'invalid_schema'; end if;
  if p_available and p_raw is distinct from (select content from public.saved_urls where id=p_saved and user_id=p_user) then raise exception 'revision_conflict'; end if;
  if p_available and (p_raw is null or octet_length(p_raw)>1048576) then raise exception 'input_limit'; end if;
  if not p_available then p_raw:=null; end if;
  hash:=case when p_raw is null then null else encode(sha256(convert_to(p_raw,'UTF8')),'hex') end;
  -- Each saved alias remembers its captured version; another alias must not starve it.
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

-- Canonical identity resolution, alias mapping and immutable version are one transaction.
create function public.pa_bridge_capture(p_user uuid,p_saved uuid,p_candidate uuid,p_title text,p_url text,p_channel text,p_signal text,p_workspace uuid,p_available boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.saved_urls; c public.content_item; v jsonb; candidates integer;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into s from public.saved_urls where id=p_saved and user_id=p_user for update;
 if not found then raise exception 'scope_denied'; end if;
 select ci.* into c from public.content_item ci join public.pa_source_link l on ci.id=l.content_item_id and ci.user_id=l.user_id where l.user_id=p_user and l.saved_url_id=p_saved;
 if not found then
   select count(*) into candidates from public.content_item where user_id=p_user and ((p_url is not null and url_norm=p_url) or canonical_id=p_candidate or saved_url_id=p_saved);
   if candidates>1 then raise exception 'ambiguous_identity'; end if;
   select * into c from public.content_item where user_id=p_user and ((p_url is not null and url_norm=p_url) or canonical_id=p_candidate or saved_url_id=p_saved);
 end if;
 if c.id is null then
   if p_workspace is not null and not exists(select 1 from public.workspace where id=p_workspace and owner_id=p_user) then raise exception 'scope_denied'; end if;
   insert into public.content_item(user_id,canonical_id,title_norm,url_norm,channel,identity_signal,saved_url_id,workspace_id)
     values(p_user,p_candidate,p_title,p_url,p_channel,p_signal,p_saved,p_workspace) returning * into c;
 else
   update public.content_item set title_norm=p_title,url_norm=coalesce(p_url,url_norm),channel=coalesce(p_channel,channel),last_seen_at=clock_timestamp() where id=c.id;
 end if;
 insert into public.pa_source_link(user_id,saved_url_id,content_item_id) values(p_user,p_saved,c.id) on conflict(user_id,saved_url_id) do nothing;
 v:=public.pa_bridge_snapshot(p_user,c.id,p_saved,s.content,p_available and s.content is not null);
 return jsonb_build_object('contentItemId',c.id,'canonicalId',c.canonical_id,'workspaceId',c.workspace_id,'versionId',v->>'version_id','bridgeState','ready','assetId',null);
end $$;
revoke all on function public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean) to service_role;

-- One transaction: CAS state + monotonic scope sequence + immutable event/outbox.
-- p_config only used for rights.changed; validated by the application before this service-role-only RPC.
create function public.pa_bridge_event(p_user uuid,p_saved uuid,p_event uuid,p_type text,p_expected bigint,p_config jsonb default null,p_occurred_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.saved_urls; c public.content_item; v public.pa_source_version;
  prior public.pa_bridge_outbox; req jsonb; env jsonb; sk text; seq bigint; stamp text; scope jsonb; sr jsonb;
begin
  if p_type not in ('knowledge.read','knowledge.unread','knowledge.starred','knowledge.unstarred','knowledge.archived','knowledge.unarchived','source.withdrawn','scope.revoked','rights.changed') or p_event is null or p_expected is null or p_expected<0 then raise exception 'invalid_schema'; end if;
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
  insert into public.pa_bridge_outbox(user_id,event_id,scope_key,producer_sequence,request_body,envelope) values(p_user,p_event,sk,seq,req,env);
  return jsonb_build_object('status','accepted','event',env);
end $$;
-- Explicit repair only for a missing mapping. Never silently reassign an exported identity.
create function public.pa_bridge_link(p_user uuid,p_saved uuid,p_item uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare existing uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 if not exists(select 1 from public.saved_urls where id=p_saved and user_id=p_user) or not exists(select 1 from public.content_item where id=p_item and user_id=p_user) then raise exception 'scope_denied'; end if;
 select content_item_id into existing from public.pa_source_link where user_id=p_user and saved_url_id=p_saved;
 if existing is not null and existing<>p_item then raise exception 'mapping_conflict'; end if;
 insert into public.pa_source_link(user_id,saved_url_id,content_item_id) values(p_user,p_saved,p_item) on conflict do nothing;
 return jsonb_build_object('linked',true,'content_item_id',p_item,'snapshot_required',true);
end $$;
revoke all on function public.pa_bridge_link(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pa_bridge_link(uuid,uuid,uuid) to service_role;

-- A single MVCC snapshot for source, current rights and tombstones. Grant metadata in a package is never the authority.
create function public.pa_bridge_export_snapshot(p_user uuid,p_saved uuid,p_version uuid,p_grant uuid)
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
 if p_version is null and v.extraction_status='available' and v.raw_sha256 is distinct from encode(sha256(convert_to(coalesce(s.content,''),'UTF8')),'hex') then raise exception 'source_unavailable'; end if;
 select * into scope_state from public.pa_bridge_scope where scope_key=p_user::text||':'||coalesce(c.workspace_id::text,'personal');
 if scope_state.revoked_at is not null then raise exception 'scope_revoked'; end if;
 if c.bridge_withdrawn_at is not null or s.bridge_withdrawn_at is not null then raise exception 'source_withdrawn'; end if;
 select * into g from public.pa_bridge_grant where user_id=p_user and source_id=c.canonical_id and grant_id=p_grant;
 if not found then raise exception 'policy_blocked'; end if;
 return jsonb_build_object('saved',to_jsonb(s)-'content','canonical',to_jsonb(c),'version',to_jsonb(v),
  'scope',jsonb_build_object('user_id',p_user,'workspace_id',c.workspace_id),'config',jsonb_build_object('rights',g.policy,'grant',g.processing_grant));
end $$;
revoke all on function public.pa_bridge_export_snapshot(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pa_bridge_export_snapshot(uuid,uuid,uuid,uuid) to service_role;
create function public.pa_bridge_scope_move_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.workspace_id is distinct from old.workspace_id and exists(select 1 from public.pa_bridge_grant where user_id=old.user_id and source_id=old.canonical_id and policy->>'redistribution'='allowed') then
   raise exception 'bridge_scope_change_requires_rights_revocation';
 end if;
 return new;
end $$;
create trigger bridge_scope_move_guard before update of workspace_id on public.content_item for each row execute function public.pa_bridge_scope_move_guard();
-- Readiness verifies schema, write functions, permissions and critical triggers, not merely this function's presence.
create or replace function public.pa_bridge_ready() returns jsonb language sql set search_path='' as $$
 select jsonb_build_object('version','1.0','ready',
   to_regclass('public.pa_source_version') is not null and to_regclass('public.pa_source_link') is not null
   and to_regclass('public.pa_bridge_scope') is not null and to_regclass('public.pa_bridge_grant') is not null and to_regclass('public.pa_bridge_outbox') is not null
   and exists(select 1 from information_schema.columns where table_schema='public' and table_name='saved_urls' and column_name='bridge_revision')
   and exists(select 1 from pg_catalog.pg_trigger where tgname='immutable_source_version' and tgenabled='O')
   and exists(select 1 from pg_catalog.pg_trigger where tgname='immutable_bridge_event' and tgenabled='O')
   and exists(select 1 from pg_catalog.pg_trigger where tgname='bridge_state_revision' and tgenabled='O')
   and has_function_privilege('service_role','public.pa_bridge_capture(uuid,uuid,uuid,text,text,text,text,uuid,boolean)','EXECUTE')
   and has_function_privilege('service_role','public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz)','EXECUTE')
   and has_function_privilege('service_role','public.pa_bridge_export_snapshot(uuid,uuid,uuid,uuid)','EXECUTE'));
$$;
revoke all on function public.pa_bridge_ready(),public.pa_bridge_snapshot(uuid,uuid,uuid,text,boolean),public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz) from public,anon,authenticated;
grant execute on function public.pa_bridge_ready(),public.pa_bridge_snapshot(uuid,uuid,uuid,text,boolean),public.pa_bridge_event(uuid,uuid,uuid,text,bigint,jsonb,timestamptz) to service_role;
commit;
