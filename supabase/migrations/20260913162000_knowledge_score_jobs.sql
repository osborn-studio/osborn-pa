-- P12 local scoring foundation. Requires 0020 + 20260913160000.
-- No ingest/extraction rollout. Pinned identities deliberately require a new
-- reviewed migration when the bundled scoring implementation changes.
begin;
alter table public.knowledge_rule_score add column if not exists result_snapshot jsonb
  check(result_snapshot is null or jsonb_typeof(result_snapshot)='object');
-- The active lease must be cleared on success by the foundation constraint.
-- Retain its fence/deadline separately for bounded, read-only commit replay.
alter table public.knowledge_job add column if not exists score_completed_token uuid;
alter table public.knowledge_job add column if not exists score_completed_until timestamptz;
alter table public.knowledge_job add column if not exists score_result_id uuid
  references public.knowledge_rule_score(id);
create index if not exists idx_knowledge_score_job_due
  on public.knowledge_job(next_run_at,id) where kind='score' and state in ('ready','retry_wait','leased');

create or replace function public.knowledge_score_jobs_claim(
  p_batch_size integer default 5, p_lease_seconds integer default 60
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_job public.knowledge_job; v_token uuid; v_result jsonb:='[]';
  v_size integer:=least(5,greatest(1,coalesce(p_batch_size,5)));
  v_lease integer:=least(60,greatest(1,coalesce(p_lease_seconds,60)));
begin
  for v_job in
    select j.* from public.knowledge_job j
    where j.kind='score' and (
      (j.state in ('ready','retry_wait') and j.next_run_at<=clock_timestamp())
      or (j.state='leased' and j.lease_until<=clock_timestamp()))
    order by j.next_run_at,j.id limit v_size for update of j skip locked
  loop
    if v_job.revision_id is null or not exists(
      select 1 from public.content_item i join public.knowledge_content_revision r
        on r.user_id=i.user_id and r.item_id=i.id
      where i.user_id=v_job.user_id and i.id=v_job.item_id and i.removed_at is null and r.id=v_job.revision_id
    ) then
      update public.knowledge_job set state='cancelled',lease_token=null,lease_until=null,error_code='SCORE_TARGET_UNAVAILABLE'
        where id=v_job.id;
    elsif v_job.attempts>=5 or v_job.payload_version<>1 then
      update public.knowledge_job set state='dead',lease_token=null,lease_until=null,
        error_code=case when v_job.attempts>=5 then 'SCORE_ATTEMPTS_EXHAUSTED' else 'SCORE_PAYLOAD_UNSUPPORTED' end
        where id=v_job.id;
    else
      v_token:=gen_random_uuid();
      update public.knowledge_job set state='leased',attempts=attempts+1,
        lease_token=v_token,lease_until=clock_timestamp()+make_interval(secs=>v_lease),error_code=null,
        score_completed_token=null,score_completed_until=null,score_result_id=null
        where id=v_job.id;
      v_result:=v_result||jsonb_build_array(jsonb_build_object('job_id',v_job.id,'lease_token',v_token,'kind','score'));
    end if;
  end loop;
  return v_result;
end $$;

-- Internal helper uses the same revoked EXECUTE boundary as the public RPCs.
-- Lock item before job: removals/deletes serialize with input and commit, without
-- acquiring a job lock while waiting for the item's removal transaction.
create or replace function public.knowledge_score_job_lock(
  p_job_id uuid,p_lease_token uuid,p_allow_completed boolean default false
) returns public.knowledge_job language plpgsql security definer set search_path='' as $$
declare v_initial public.knowledge_job; v_job public.knowledge_job;
begin
  select * into v_initial from public.knowledge_job where id=p_job_id and kind='score';
  if not found or p_lease_token is null then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  perform 1 from public.content_item
    where id=v_initial.item_id and user_id=v_initial.user_id and removed_at is null for share;
  if not found then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  select * into v_job from public.knowledge_job where id=p_job_id and kind='score' for update;
  if not found or v_job.user_id<>v_initial.user_id or v_job.item_id<>v_initial.item_id
    or v_job.revision_id is distinct from v_initial.revision_id or v_job.revision_id is null
    or not exists(select 1 from public.knowledge_content_revision
      where user_id=v_job.user_id and item_id=v_job.item_id and id=v_job.revision_id)
  then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  if v_job.state='leased' and v_job.lease_token=p_lease_token and v_job.lease_until>clock_timestamp() then return v_job; end if;
  if p_allow_completed and v_job.state='succeeded' and v_job.score_completed_token=p_lease_token
    and v_job.score_completed_until>clock_timestamp() and v_job.score_result_id is not null then return v_job; end if;
  raise exception 'SCORE_LEASE_LOST' using errcode='P0002';
end $$;

create or replace function public.knowledge_score_job_input(p_job_id uuid,p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job; v_result jsonb;
begin
  v_job:=public.knowledge_score_job_lock(p_job_id,p_lease_token);
  select to_jsonb(r) into v_result from public.knowledge_content_revision r
    where r.user_id=v_job.user_id and r.item_id=v_job.item_id and r.id=v_job.revision_id;
  if v_job.lease_until<=clock_timestamp() then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  return v_result;
end $$;

create or replace function public.knowledge_score_job_renew(
  p_job_id uuid,p_lease_token uuid,p_lease_seconds integer default 60
) returns boolean language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job;
begin
  v_job:=public.knowledge_score_job_lock(p_job_id,p_lease_token);
  update public.knowledge_job
    set lease_until=clock_timestamp()+make_interval(secs=>least(60,greatest(1,coalesce(p_lease_seconds,60))))
    where id=v_job.id and lease_until>clock_timestamp();
  if not found then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  return true;
end $$;

create or replace function public.knowledge_score_job_fail(
  p_job_id uuid,p_lease_token uuid,p_error_code text default 'SCORE_WORKER_FAILED'
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job; v_seconds integer; v_state text;
begin
  v_job:=public.knowledge_score_job_lock(p_job_id,p_lease_token);
  -- 1/5/30/120 minutes, 20% jitter, hard ceiling 120 minutes. No caller
  -- deadlines, attempt counters, user IDs or arbitrary error messages accepted.
  v_seconds:=least(7200,ceil((case v_job.attempts when 1 then 60 when 2 then 300 when 3 then 1800 else 7200 end)
    *(0.8+random()*0.4))::integer);
  v_state:=case when v_job.attempts>=5 then 'dead' else 'retry_wait' end;
  update public.knowledge_job set state=v_state,lease_token=null,lease_until=null,
    next_run_at=clock_timestamp()+make_interval(secs=>v_seconds),
    error_code=case when p_error_code in ('SCORE_WORKER_FAILED','SCORE_INPUT_INVALID','SCORE_ENGINE_FAILED')
      then p_error_code else 'SCORE_WORKER_FAILED' end
    where id=v_job.id and lease_until>clock_timestamp();
  if not found then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  return jsonb_build_object('state',v_state);
end $$;

create or replace function public.knowledge_score_job_complete(
  p_job_id uuid,p_lease_token uuid,p_result jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_job public.knowledge_job; v_revision public.knowledge_content_revision;
  v_score public.knowledge_rule_score; v_expected jsonb; v_reason text; v_title text;
  v_body_hash text; v_value integer; v_level text;
begin
  v_job:=public.knowledge_score_job_lock(p_job_id,p_lease_token,true);
  if v_job.state='succeeded' then
    select * into v_score from public.knowledge_rule_score
      where id=v_job.score_result_id and user_id=v_job.user_id and revision_id=v_job.revision_id;
    if not found or v_job.score_completed_until<=clock_timestamp() then
      raise exception 'SCORE_LEASE_LOST' using errcode='P0002';
    end if;
    return v_score.result_snapshot;
  end if;
  select * into strict v_revision from public.knowledge_content_revision
    where user_id=v_job.user_id and item_id=v_job.item_id and id=v_job.revision_id;
  v_title:=case when jsonb_typeof(v_revision.source_metadata->'original_title')='string'
    then v_revision.source_metadata->>'original_title' else '' end;
  v_body_hash:=encode(sha256(convert_to(v_revision.body_text,'UTF8')),'hex');
  v_expected:=jsonb_build_object(
    'revision_id',v_revision.id,'body_hash',v_body_hash,
    'title_hash',encode(sha256(convert_to(v_title,'UTF8')),'hex'),
    'domain',v_revision.domain,'language',v_revision.language,'format',v_revision.format,
    'engine_version','2.0.0-osborn.1',
    'engine_hash','bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13',
    'config_version','2.0.0-osborn.1',
    'config_hash','19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700',
    'adapter_version','pa-article-quality-2','normalization_version','original-utf8-identity-1','max_score',110);
  if p_result is null or jsonb_typeof(p_result)<>'object' or octet_length(p_result::text)>262144
    or not (p_result @> v_expected) or v_revision.body_hash<>v_body_hash
    or p_result ?| array['user_id','item_id','target_id','target_kind']
    or not (p_result ?& array['applicability','reason_code','scoring_state','score','level','profile','fast_rejected','details'])
    or jsonb_typeof(p_result->'details') is distinct from 'object'
    or jsonb_typeof(p_result->'fast_rejected') is distinct from 'boolean'
  then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  -- Mirror the pinned adapter's applicability gates in the same order. ECMAScript
  -- trim whitespace is explicit so a whitespace-only body cannot qualify here.
  v_reason:=case
    when v_revision.extraction_state<>'complete' then 'incomplete_original'
    when v_revision.source_metadata->'content_kind' is distinct from '"original"'::jsonb then 'original_required'
    when btrim(v_revision.body_text,E' \t\n\r\f'||chr(11)||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')='' then 'missing_original_body'
    when v_revision.language is null or v_revision.language not in ('zh','zh-CN','zh-Hans','zh-Hans-CN') then 'unsupported_language'
    when v_revision.domain is null or v_revision.domain not in ('finance','biopharma','technology','socio-political','linguistics','mindset') then 'unsupported_domain'
    when v_revision.format not in ('text','markdown') or v_revision.source_metadata->'article_format' is distinct from '"longform"'::jsonb then 'unsupported_format'
    else null end;
  if v_reason is null then
    if not (p_result @> '{"applicability":"applicable","scoring_state":"complete","reason_code":null}'::jsonb)
      or jsonb_typeof(p_result->'score') is distinct from 'number'
      or (p_result->>'score')!~'^[0-9]{1,3}$'
    then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    if p_result->'fast_rejected'='true'::jsonb then
      if not (p_result @> '{"score":0,"level":"C","profile":null,"details":{}}'::jsonb)
        or p_result->'details'<>'{}'::jsonb
      then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    elsif jsonb_typeof(p_result->'profile') is distinct from 'string' then
      raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023';
    end if;
    v_value:=(p_result->>'score')::integer;
    v_level:=case when v_value>=80 then 'S' when v_value>=60 then 'A' when v_value>=40 then 'B' else 'C' end;
    if v_value>110 or p_result->>'level' is distinct from v_level then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  else
    if not (p_result @> jsonb_build_object('applicability','not_applicable','scoring_state','not_applicable',
      'reason_code',v_reason,'score',null,'level',null,'profile',null,'fast_rejected',false,'details','{}'::jsonb))
      or p_result->'details'<>'{}'::jsonb
    then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  end if;
  insert into public.knowledge_rule_score(user_id,revision_id,applicability,score,max_score,level,details,
    engine_version,engine_hash,config_hash,normalization_version,result_snapshot)
  values(v_job.user_id,v_job.revision_id,p_result->>'applicability',v_value,110,v_level,p_result->'details',
    p_result->>'engine_version',p_result->>'engine_hash',p_result->>'config_hash',p_result->>'normalization_version',p_result)
  on conflict(user_id,revision_id,engine_hash,config_hash,normalization_version) do nothing
  returning * into v_score;
  if not found then
    select * into strict v_score from public.knowledge_rule_score
      where user_id=v_job.user_id and revision_id=v_job.revision_id and engine_hash=p_result->>'engine_hash'
        and config_hash=p_result->>'config_hash' and normalization_version=p_result->>'normalization_version';
    -- Never overwrite a prior score, including legacy rows without a snapshot.
    if v_score.result_snapshot is distinct from p_result then raise exception 'SCORE_RESULT_CONFLICT' using errcode='22023'; end if;
  end if;
  update public.knowledge_job set state='succeeded',score_completed_token=lease_token,
    score_completed_until=lease_until,score_result_id=v_score.id,lease_token=null,lease_until=null,error_code=null
    where id=v_job.id and lease_token=p_lease_token and lease_until>clock_timestamp();
  if not found then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  -- A trigger or constraint can delay the final write after its WHERE check.
  -- Raising here also rolls back the score INSERT and completed-job update.
  if v_job.lease_until<=clock_timestamp() then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  return v_score.result_snapshot;
end $$;

-- Function ACLs, not spoofable JWT/session variables, enforce worker access.
revoke all on function public.knowledge_score_jobs_claim(integer,integer),
  public.knowledge_score_job_lock(uuid,uuid,boolean), public.knowledge_score_job_input(uuid,uuid),
  public.knowledge_score_job_renew(uuid,uuid,integer), public.knowledge_score_job_fail(uuid,uuid,text),
  public.knowledge_score_job_complete(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.knowledge_score_jobs_claim(integer,integer),
  public.knowledge_score_job_lock(uuid,uuid,boolean), public.knowledge_score_job_input(uuid,uuid),
  public.knowledge_score_job_renew(uuid,uuid,integer), public.knowledge_score_job_fail(uuid,uuid,text),
  public.knowledge_score_job_complete(uuid,uuid,jsonb) to service_role;
commit;
