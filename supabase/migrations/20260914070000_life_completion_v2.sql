-- R42 causal completion v2. Additive upgrade of 20260914060000; one ledger.
-- Run as the trusted migration administrator, never an application/API role.
-- No record rewrites, predecessor FK, application wiring or production rollout.
begin;
-- Guard queries must see commits made while the protocol lock was awaited.
-- Pin before the first query even if the operator defaults to RR/SERIALIZABLE.
-- An already-used higher-isolation outer transaction rejects this SET atomically;
-- do not silently continue inside its stale snapshot (BEGIN alone is ignored).
set transaction isolation level read committed;

-- R42 reserves the two-int advisory namespace (1380012594, 2) for the global
-- completion protocol. Two-int keys do not overlap the bigint per-user keys.
-- Always acquire global protocol -> per-user -> links -> goals -> events.
-- Migration/rollback take EXCLUSIVE before any DDL or table lock; calls take
-- SHARED at core entry and retain it until their entire transaction finishes.
select pg_catalog.pg_advisory_xact_lock(1380012594,2);

-- Fail atomically before replacing any function; never repair absent v1 here.
-- This checks the infrastructure this upgrade relies on, not full schema parity
-- (for example it does not audit all historical constraints, policies or data).
do $$
declare
  v_table text; v_required record;
begin
  foreach v_table in array array['goals','calendar_events','goal_event_links','life_completion_commands'] loop
    if not exists(select 1 from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname=v_table and c.relkind='r')
    then raise exception 'R42_V2_PREREQUISITE: required v1 table public.%',v_table; end if;
  end loop;
  -- Stabilize table/trigger definitions through commit, after the global lock.
  lock table public.goals,public.calendar_events,public.goal_event_links,public.life_completion_commands
    in access exclusive mode;

  for v_required in select * from (values
    ('public.life_complete_command(uuid,text,uuid,boolean,uuid,timestamptz,boolean)','jsonb'),
    ('public.life_completion_updated_at()','trigger'),
    ('public.set_updated_at_now()','trigger')
  ) as required(signature,result_type) loop
    if not exists(select 1 from pg_catalog.pg_proc p
      where p.oid=pg_catalog.to_regprocedure(v_required.signature)
        and p.prokind='f' and p.prorettype=pg_catalog.to_regtype(v_required.result_type)
        and not p.proretset)
    then raise exception 'R42_V2_PREREQUISITE: required v1 function % returning %',
      v_required.signature,v_required.result_type; end if;
  end loop;

  for v_required in select * from (values
    ('goals','previous_work_status','text'), ('goals','reopened_from','text'),
    ('goals','completion_event_uuid','uuid'), ('calendar_events','completion_event_uuid','uuid'),
    ('goals','updated_at','timestamptz'), ('calendar_events','updated_at','timestamptz'),
    ('life_completion_commands','user_id','uuid'), ('life_completion_commands','event_uuid','uuid'),
    ('life_completion_commands','request','jsonb'), ('life_completion_commands','request_hash','text'),
    ('life_completion_commands','result','jsonb')
  ) as required(table_name,column_name,column_type) loop
    if not exists(select 1 from pg_catalog.pg_attribute a
      where a.attrelid=pg_catalog.to_regclass('public.'||v_required.table_name)
        and a.attname=v_required.column_name and a.attnum>0 and not a.attisdropped
        and a.atttypid=pg_catalog.to_regtype(v_required.column_type))
    then raise exception 'R42_V2_PREREQUISITE: required public.%.% type %',
      v_required.table_name,v_required.column_name,v_required.column_type; end if;
  end loop;
  if not exists(select 1 from pg_catalog.pg_constraint c
    where c.conrelid='public.life_completion_commands'::regclass and c.contype='p'
      and c.convalidated and not c.condeferrable
      and (select array_agg(a.attname::text order by k.ordinality)
        from unnest(c.conkey) with ordinality k(attnum,ordinality)
        join pg_catalog.pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.attnum)
        = array['user_id','event_uuid']::text[])
  then raise exception 'R42_V2_PREREQUISITE: required ledger primary key (user_id,event_uuid)'; end if;

  foreach v_table in array array['goals','calendar_events'] loop
    if not exists(select 1 from pg_catalog.pg_trigger t
      where t.tgrelid=pg_catalog.to_regclass('public.'||v_table)
        and t.tgname='zz_life_completion_updated_at'
        and t.tgenabled in ('O','A') and not t.tgisinternal
        and t.tgfoid='public.life_completion_updated_at()'::regprocedure
        and t.tgtype=19 -- BEFORE UPDATE FOR EACH ROW, no other events
        and t.tgnargs=0 and t.tgattr=''::pg_catalog.int2vector and t.tgqual is null)
    then raise exception 'R42_V2_PREREQUISITE: public.% requires enabled O/A, noninternal, unconditional BEFORE UPDATE ROW zz_life_completion_updated_at bound to life_completion_updated_at()',v_table;
    end if;
  end loop;
end $$;

-- Preserve existing trigger names/OIDs: set_updated_at runs first, then the
-- existing zz_life_completion_updated_at BEFORE UPDATE trigger on both tables.
-- Every update advances the version, including legacy metadata-only writers.
-- 0009 set_updated_at_now() already unconditionally assigns now(): supplied
-- past/future client timestamps remain ignored, not preserved by greatest().
create or replace function public.life_completion_updated_at() returns trigger
language plpgsql set search_path='' set timezone='UTC' as $$
begin
  new.updated_at := greatest(pg_catalog.clock_timestamp(),old.updated_at + interval '1 microsecond');
  return new;
end $$;
alter function public.life_completion_updated_at() owner to current_user;
revoke all on function public.life_completion_updated_at() from public,anon,authenticated,service_role;

create or replace function public.life_complete_command_core(
  p_protocol integer, p_user uuid, p_source text, p_source_id uuid, p_done boolean, p_event_uuid uuid,
  p_expected_updated_at timestamptz, p_predecessor_uuid uuid, p_apply_links boolean
) returns jsonb language plpgsql security invoker set search_path='' set timezone='UTC' as $$
declare
  v_request jsonb; v_hash text; v_prior public.life_completion_commands;
  v_replay boolean; v_goals uuid[] := '{}'; v_events uuid[] := '{}';
  v_link record; v_updated_at timestamptz; v_result jsonb;
  v_goal_result jsonb; v_event_result jsonb;
  v_predecessor_result jsonb; v_resolved_expected_updated_at timestamptz;
  v_completion_event_uuid uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(1380012594,2);
  -- A compiled v2 invocation can wait here while rollback drops its wrapper/core.
  -- The lock alone cannot invalidate that compiled invocation. Run a new catalog
  -- query AFTER waking, before per-user/row locks, receipt reads or any writes.
  -- to_regprocedure resolves the current catalog identity (also after DROP).
  if p_protocol=2 and not exists(select 1 from pg_catalog.pg_proc p
    where p.oid=pg_catalog.to_regprocedure(
      'public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)'))
  then raise exception 'TEMPORARILY_UNAVAILABLE' using errcode='55000'; end if;

  if p_protocol is null or p_protocol not in (1,2)
    or (p_protocol=1 and p_predecessor_uuid is not null)
    or (p_protocol=2 and ((p_expected_updated_at is null) = (p_predecessor_uuid is null)
      or p_predecessor_uuid=p_event_uuid))
    or p_user is null or p_source is null or p_source not in ('goal','event')
    or p_source_id is null or p_done is null or p_event_uuid is null or p_apply_links is null
    or (p_expected_updated_at is not null and not pg_catalog.isfinite(p_expected_updated_at))
  then raise exception 'INVALID_COMMAND' using errcode='22023'; end if;

  -- After the global protocol lock, take the user lock BEFORE any row lock.
  -- Hash collisions only serialize unrelated users; they cannot mix their data.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('life_complete:'||p_user::text,0));
  if p_source='goal' then
    select updated_at into v_updated_at from public.goals where id=p_source_id and user_id=p_user;
  else
    select updated_at into v_updated_at from public.calendar_events where id=p_source_id and user_id=p_user;
  end if;
  if not found then raise exception 'NOT_FOUND' using errcode='P0002'; end if;

  -- Typed parameters and epoch normalize UUID, boolean and timestamp semantics.
  -- The precondition and link mode are part of the immutable request too.
  if p_protocol=1 then
    -- Keep the original v1 JSON construction exactly: no null predecessor key.
  v_request := jsonb_build_object('version',1,'user',p_user,'source',p_source,
    'source_id',p_source_id,'done',p_done,'apply_links',p_apply_links,
    'expected_updated_at',extract(epoch from p_expected_updated_at));
  else
    v_request := jsonb_build_object('version',2,'user',p_user,'source',p_source,
      'source_id',p_source_id,'done',p_done,'apply_links',p_apply_links,
      'expected_updated_at',extract(epoch from p_expected_updated_at),
      'predecessor_uuid',p_predecessor_uuid);
  end if;
  v_hash := encode(sha256(convert_to(v_request::text,'UTF8')),'hex');
  select * into v_prior from public.life_completion_commands where user_id=p_user and event_uuid=p_event_uuid;
  v_replay := found;
  if v_replay then
    if v_prior.request_hash<>v_hash or v_prior.request<>v_request then
      raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001';
    end if;
    -- Only inspect IDs on replay: do not rediscover links or return newer state.
    -- Recheck historical targets as well, so an ownership change cannot expose
    -- a former target via the saved response.
    select coalesce(array_agg((x->>'id')::uuid),'{}') into v_goals from jsonb_array_elements(v_prior.result->'goals') x;
    select coalesce(array_agg((x->>'id')::uuid),'{}') into v_events from jsonb_array_elements(v_prior.result->'events') x;
  else
    if p_source='goal' then v_goals:=array[p_source_id]; else v_events:=array[p_source_id]; end if;
    if p_apply_links then
      for v_link in
        select l.* from public.goal_event_links l
        where (p_source='goal' and l.goal_id=p_source_id) or (p_source='event' and l.event_id=p_source_id)
        order by l.id for share
      loop
        -- Inspect every incident link, including disabled ones, but return only
        -- a generic error. Never silently filter a corrupt enabled target out.
        if v_link.user_id is distinct from p_user
          or not exists(select 1 from public.goals where id=v_link.goal_id and user_id=p_user)
          or not exists(select 1 from public.calendar_events where id=v_link.event_id and user_id=p_user)
        then raise exception 'LINK_OWNERSHIP_CONFLICT' using errcode='P0001'; end if;
        if coalesce(v_link.sync_completion, true) then
          if p_source='goal' then v_events:=array_append(v_events,v_link.event_id);
          else v_goals:=array_append(v_goals,v_link.goal_id); end if;
        end if;
      end loop;
    end if;
  end if;
  select coalesce(array_agg(distinct id order by id),'{}') into v_goals from unnest(v_goals) id;
  select coalesce(array_agg(distinct id order by id),'{}') into v_events from unnest(v_events) id;

  -- All targets: goals first, then events, UUID order within each table. Filter
  -- by owner when locking and recheck counts after locks; never return foreign data.
  perform id from public.goals where user_id=p_user and id=any(v_goals) order by id for update;
  perform id from public.calendar_events where user_id=p_user and id=any(v_events) order by id for update;
  if p_source='goal' then
    select updated_at,completion_event_uuid into v_updated_at,v_completion_event_uuid from public.goals where id=p_source_id and user_id=p_user;
  else
    select updated_at,completion_event_uuid into v_updated_at,v_completion_event_uuid from public.calendar_events where id=p_source_id and user_id=p_user;
  end if;
  if not found then raise exception 'NOT_FOUND' using errcode='P0002'; end if;
  if (select count(*) from public.goals where user_id=p_user and id=any(v_goals))<>cardinality(v_goals)
    or (select count(*) from public.calendar_events where user_id=p_user and id=any(v_events))<>cardinality(v_events)
  then raise exception 'LINK_OWNERSHIP_CONFLICT' using errcode='P0001'; end if;
  if v_replay then return v_prior.result; end if;
  -- Resolve only new requests, after immutable replay and target authorization.
  -- Never write this resolved value back into the request or its fingerprint.
  v_resolved_expected_updated_at := p_expected_updated_at;
  if p_protocol=2 and p_predecessor_uuid is not null then
    select result into v_predecessor_result from public.life_completion_commands
      where user_id=p_user and event_uuid=p_predecessor_uuid;
    if not found then raise exception 'PREDECESSOR_UNKNOWN' using errcode='P0001'; end if;
    select (x->>'updated_at')::timestamptz into v_resolved_expected_updated_at
      from jsonb_array_elements(v_predecessor_result->
        (case when p_source='goal' then 'goals' else 'events' end)) x
      where (x->>'id')::uuid=p_source_id;
    if not found or v_resolved_expected_updated_at is null then
      raise exception 'PREDECESSOR_MISMATCH' using errcode='P0001';
    end if;
    if v_completion_event_uuid is distinct from p_predecessor_uuid then
      raise exception 'VERSION_CONFLICT' using errcode='P0001';
    end if;
  end if;
  if v_resolved_expected_updated_at is not null and v_resolved_expected_updated_at<>v_updated_at then
    raise exception 'VERSION_CONFLICT' using errcode='P0001';
  end if;

  update public.goals set
    -- A still-visible non-done state is reliable even on done=true legacy rows.
    -- A repeated complete must never save the compatibility status 'done'.
    previous_work_status = case when status<>'done' then status else previous_work_status end,
    reopened_from = case when not p_done and status='done' and previous_work_status is null
      then 'legacy_done_unknown' else reopened_from end,
    status = case when p_done then 'done' when status<>'done' then status
      else coalesce(previous_work_status,'todo') end,
    done_at = case when not p_done then null when done or status='done'
      then coalesce(done_at,clock_timestamp()) else clock_timestamp() end,
    done = p_done, completion_event_uuid = p_event_uuid
  where user_id=p_user and id=any(v_goals);
  update public.calendar_events set done=p_done, status=case when p_done then 'done' else 'scheduled' end,
    completion_event_uuid=p_event_uuid
  where user_id=p_user and id=any(v_events);

  -- Explicit completion-only snapshots: no titles, schedules or foreign metadata.
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'done',done,'status',status,'done_at',done_at,
    'previous_work_status',previous_work_status,'reopened_from',reopened_from,
    'updated_at',updated_at,'completion_event_uuid',completion_event_uuid) order by id),'[]')
    into v_goal_result from public.goals where user_id=p_user and id=any(v_goals);
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'done',done,'status',status,
    'updated_at',updated_at,'completion_event_uuid',completion_event_uuid) order by id),'[]')
    into v_event_result from public.calendar_events where user_id=p_user and id=any(v_events);
  v_result := jsonb_build_object('version',1,'event_uuid',p_event_uuid,'source',p_source,'source_id',p_source_id,
    'done',p_done,'apply_links',p_apply_links,'goals',v_goal_result,'events',v_event_result);
  if p_protocol=2 then
    v_result := v_result || jsonb_build_object('version',2,
      'predecessor_uuid',p_predecessor_uuid,
      'resolved_expected_updated_at',v_resolved_expected_updated_at);
  end if;
  insert into public.life_completion_commands(user_id,event_uuid,source,source_id,request,request_hash,result)
    values(p_user,p_event_uuid,p_source,p_source_id,v_request,v_hash,v_result);
  return v_result;
end $$;
alter function public.life_complete_command_core(integer,uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean) owner to current_user;
revoke all on function public.life_complete_command_core(integer,uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)
  from public,anon,authenticated,service_role;

-- Only these trusted SECURITY DEFINER wrappers can invoke the internal core.
create or replace function public.life_complete_command(
  p_user uuid, p_source text, p_source_id uuid, p_done boolean, p_event_uuid uuid,
  p_expected_updated_at timestamptz default null, p_apply_links boolean default true
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
  return public.life_complete_command_core(1,p_user,p_source,p_source_id,p_done,
    p_event_uuid,p_expected_updated_at,null,p_apply_links);
end $$;
alter function public.life_complete_command(uuid,text,uuid,boolean,uuid,timestamptz,boolean) owner to current_user;
revoke all on function public.life_complete_command(uuid,text,uuid,boolean,uuid,timestamptz,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.life_complete_command(uuid,text,uuid,boolean,uuid,timestamptz,boolean) to service_role;

create or replace function public.life_complete_command_v2(
  p_user uuid,
  p_source text,
  p_source_id uuid,
  p_done boolean,
  p_event_uuid uuid,
  p_expected_updated_at timestamptz,
  p_predecessor_uuid uuid,
  p_apply_links boolean
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
begin
  return public.life_complete_command_core(2,p_user,p_source,p_source_id,p_done,
    p_event_uuid,p_expected_updated_at,p_predecessor_uuid,p_apply_links);
end $$;
alter function public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)
  owner to current_user;
revoke all on function public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.life_complete_command_v2(uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)
  to service_role;
commit;
