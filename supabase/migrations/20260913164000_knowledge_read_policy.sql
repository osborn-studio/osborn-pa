-- P20 owner reader queue. Requires 0020 + foundation + score-worker migration.
-- No rollout: KNOWLEDGE_READER_V2 remains off by default.
begin;
create table if not exists public.knowledge_read_policy_event (
  user_id uuid not null references auth.users(id) on delete cascade,
  event_uuid uuid not null,
  expected_version bigint not null check(expected_version>=1),
  payload jsonb not null check(jsonb_typeof(payload)='object'),
  result jsonb not null check(jsonb_typeof(result)='object'),
  created_at timestamptz not null default now(),
  primary key(user_id,event_uuid)
);
alter table public.knowledge_read_policy_event enable row level security;
drop policy if exists knowledge_owner_read on public.knowledge_read_policy_event;
create policy knowledge_owner_read on public.knowledge_read_policy_event for select to authenticated
  using ((select auth.uid())=user_id);
revoke all on public.knowledge_read_policy_event from public,anon,authenticated;
grant select on public.knowledge_read_policy_event to authenticated;
grant all on public.knowledge_read_policy_event to service_role;

-- Only the active marker can change, once, when a successor is inserted.
-- Cascading account deletion remains possible; clients have no delete grants.
create or replace function public.knowledge_read_policy_immutable() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_table_name='knowledge_read_policy' and old.active and not new.active
    and (to_jsonb(old)-'active')=(to_jsonb(new)-'active') then return new; end if;
  raise exception 'knowledge read policy history is immutable' using errcode='55000';
end $$;
-- Separate event trigger because event rows have no active column.
create or replace function public.knowledge_read_policy_event_immutable() returns trigger
language plpgsql set search_path='' as $$
begin raise exception 'knowledge read policy events are immutable' using errcode='55000'; end $$;
drop trigger if exists knowledge_read_policy_immutable on public.knowledge_read_policy;
create trigger knowledge_read_policy_immutable before update on public.knowledge_read_policy
  for each row execute function public.knowledge_read_policy_immutable();
drop trigger if exists knowledge_read_policy_event_immutable on public.knowledge_read_policy_event;
create trigger knowledge_read_policy_event_immutable before update on public.knowledge_read_policy_event
  for each row execute function public.knowledge_read_policy_event_immutable();

create or replace function public.knowledge_read_policy_current(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_result jsonb;
begin
  if p_user is null then raise exception 'INVALID_POLICY' using errcode='22023'; end if;
  select jsonb_build_object('version',version,'rule_min',rule_min,'value_min',value_min,'allow_personal_override',allow_personal_override)
    into v_result from public.knowledge_read_policy where user_id=p_user and active;
  if found then return v_result; end if;
  -- A damaged/partially migrated history must not silently revert to defaults.
  if exists(select 1 from public.knowledge_read_policy where user_id=p_user) then
    raise exception 'POLICY_STATE_INVALID' using errcode='55000';
  end if;
  return '{"version":1,"rule_min":80,"value_min":75,"allow_personal_override":false}'::jsonb;
end $$;

create or replace function public.knowledge_read_policy_activate(
  p_user uuid,p_event uuid,p_expected_version bigint,p_payload jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_event public.knowledge_read_policy_event; v_current jsonb; v_version bigint; v_result jsonb;
begin
  if p_user is null or p_event is null or p_expected_version is null or p_expected_version<1
    or p_payload is null or jsonb_typeof(p_payload)<>'object'
    or not (p_payload ?& array['activate','rule_min','value_min','allow_personal_override'])
    or (p_payload-array['activate','rule_min','value_min','allow_personal_override'])<>'{}'::jsonb
    or p_payload->'activate' is distinct from 'true'::jsonb
    or jsonb_typeof(p_payload->'rule_min') is distinct from 'number'
    or jsonb_typeof(p_payload->'value_min') is distinct from 'number'
    or (p_payload->>'rule_min')!~'^[0-9]{1,3}$' or (p_payload->>'value_min')!~'^[0-9]{1,3}$'
    or jsonb_typeof(p_payload->'allow_personal_override') is distinct from 'boolean'
  then raise exception 'INVALID_POLICY' using errcode='22023'; end if;
  if (p_payload->>'rule_min')::integer>110 or (p_payload->>'value_min')::integer>100 then
    raise exception 'INVALID_POLICY' using errcode='22023';
  end if;
  -- Serializes even an account's first write, when no policy row yet exists.
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,64000));
  perform 1 from auth.users where id=p_user for key share;
  if not found then raise exception 'INVALID_POLICY' using errcode='22023'; end if;
  v_current:=public.knowledge_read_policy_current(p_user);
  v_version:=(v_current->>'version')::bigint;
  select * into v_event from public.knowledge_read_policy_event where user_id=p_user and event_uuid=p_event;
  if found then
    if v_event.expected_version is distinct from p_expected_version or v_event.payload is distinct from p_payload then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001',detail=jsonb_build_object('current_version',v_version)::text;
    end if;
    return v_event.result;
  end if;
  if p_expected_version<>v_version then
    raise exception 'VERSION_CONFLICT' using errcode='P0001',detail=jsonb_build_object('current_version',v_version)::text;
  end if;
  if not exists(select 1 from public.knowledge_read_policy where user_id=p_user) then
    insert into public.knowledge_read_policy(user_id,version,rule_min,value_min,allow_personal_override,active)
      values(p_user,1,80,75,false,true);
  end if;
  update public.knowledge_read_policy set active=false where user_id=p_user and version=v_version and active;
  insert into public.knowledge_read_policy(user_id,version,rule_min,value_min,allow_personal_override,active)
    values(p_user,v_version+1,(p_payload->>'rule_min')::integer,(p_payload->>'value_min')::integer,
      (p_payload->>'allow_personal_override')::boolean,true);
  v_result:=public.knowledge_read_policy_current(p_user);
  insert into public.knowledge_read_policy_event(user_id,event_uuid,expected_version,payload,result)
    values(p_user,p_event,p_expected_version,p_payload,v_result);
  return v_result;
end $$;

create index if not exists idx_knowledge_read_candidates_order
  on public.content_item(user_id,first_seen_at desc,id desc) where removed_at is null;

-- The authenticated server supplies its frozen SCORING_IDENTITY. Never choose
-- the latest score across engines: a later shadow score must not hide active data.
-- The materialized CTE bounds revision/body-presence work to at most 51 rows.
create or replace function public.knowledge_read_candidates(
  p_user uuid,p_identity jsonb,p_limit integer default 51,
  p_after_time timestamptz default null,p_after_id uuid default null
) returns setof jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
begin
  if p_user is null or p_identity is null or jsonb_typeof(p_identity)<>'object'
    or not (p_identity ?& array['engine_version','engine_hash','config_version','config_hash','adapter_version','normalization_version'])
    or (p_identity-array['engine_version','engine_hash','config_version','config_hash','adapter_version','normalization_version'])<>'{}'::jsonb
    or exists(select 1 from jsonb_each(p_identity) e where jsonb_typeof(e.value)<>'string' or e.value='""'::jsonb)
    or (p_identity->>'engine_hash')!~'^[0-9a-f]{64}$' or (p_identity->>'config_hash')!~'^[0-9a-f]{64}$'
    or (p_after_time is null)<>(p_after_id is null)
  then raise exception 'INVALID_CANDIDATE_QUERY' using errcode='22023'; end if;
  return query
    with candidates as materialized (
      select i.id,i.canonical_id,i.title_norm,i.url_norm,i.channel,i.first_seen_at,i.current_revision_id,i.user_id
      from public.content_item i
      where i.user_id=p_user and i.removed_at is null
        and (p_after_time is null or (i.first_seen_at,i.id)<(p_after_time,p_after_id))
      order by i.first_seen_at desc,i.id desc limit least(51,greatest(1,coalesce(p_limit,51)))
    )
    select jsonb_build_object(
      'item',jsonb_build_object('id',i.id,'canonical_id',i.canonical_id,'title_norm',i.title_norm,
        'url_norm',i.url_norm,'channel',i.channel,'first_seen_at',i.first_seen_at,'current_revision_id',i.current_revision_id),
      'revision',case when r.id is null then null else jsonb_build_object(
        'id',r.id,'body_hash',r.body_hash,
        'has_original_body',btrim(r.body_text,E' \t\n\r\f'||chr(11)||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>'',
        'format',r.format,'language',r.language,'domain',r.domain,'extraction_state',r.extraction_state,
        'source_metadata',jsonb_build_object('content_kind',r.source_metadata->'content_kind',
          'article_format',r.source_metadata->'article_format',
          'original_title',case when jsonb_typeof(r.source_metadata->'original_title')='string' then r.source_metadata->>'original_title' else '' end)) end,
      'score',s.result_snapshot,
      'reader',case when rs.item_id is null then null else jsonb_build_object('completed_at',rs.completed_at) end,
      'values',coalesce(f.feedback,'[]'::jsonb))
    from candidates i
    left join public.knowledge_content_revision r on r.user_id=p_user and r.user_id=i.user_id and r.item_id=i.id and r.id=i.current_revision_id
    left join public.knowledge_rule_score s on s.user_id=p_user and s.revision_id=r.id
      and s.engine_version=p_identity->>'engine_version' and s.engine_hash=p_identity->>'engine_hash'
      and s.config_hash=p_identity->>'config_hash' and s.normalization_version=p_identity->>'normalization_version'
      and s.result_snapshot @> p_identity
    left join public.knowledge_reader_state rs on rs.user_id=p_user and rs.item_id=i.id
    left join lateral (
      select jsonb_agg(jsonb_build_object('phase',v.phase,'value',v.value) order by v.phase) feedback
      from public.knowledge_value_feedback v where v.user_id=p_user and v.item_id=i.id
    ) f on true
    order by i.first_seen_at desc,i.id desc;
end $$;

revoke all on function public.knowledge_read_policy_current(uuid),
  public.knowledge_read_policy_activate(uuid,uuid,bigint,jsonb),
  public.knowledge_read_candidates(uuid,jsonb,integer,timestamptz,uuid),
  public.knowledge_read_policy_immutable(),public.knowledge_read_policy_event_immutable() from public,anon,authenticated;
grant execute on function public.knowledge_read_policy_current(uuid),
  public.knowledge_read_policy_activate(uuid,uuid,bigint,jsonb),
  public.knowledge_read_candidates(uuid,jsonb,integer,timestamptz,uuid) to service_role;
commit;
