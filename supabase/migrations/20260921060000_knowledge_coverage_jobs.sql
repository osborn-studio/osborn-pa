-- Additive coverage v3. Prerequisites: canonical foundation, v2 score RPCs,
-- revision hash guard. Capture/extraction writers need no API changes.
begin;
set local lock_timeout='5s';
alter table public.knowledge_capture_account add column if not exists coverage_enabled boolean not null default false;
alter table public.knowledge_job add column if not exists score_recipe text not null default 'pa-article-quality-2'
  check(score_recipe in ('pa-article-quality-2','pa-article-quality-3'));
create index if not exists idx_knowledge_coverage_due on public.knowledge_job(next_run_at,id)
  where kind='score' and score_recipe='pa-article-quality-3' and state in ('ready','retry_wait','leased');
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
    where j.kind='score' and j.score_recipe='pa-article-quality-2' and (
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
  select * into v_initial from public.knowledge_job where id=p_job_id and kind='score' and score_recipe='pa-article-quality-2';
  if not found or p_lease_token is null then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  perform 1 from public.content_item
    where id=v_initial.item_id and user_id=v_initial.user_id and removed_at is null for share;
  if not found then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  select * into v_job from public.knowledge_job where id=p_job_id and kind='score' and score_recipe='pa-article-quality-2' for update;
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

create or replace function public.knowledge_coverage_jobs_claim(
  p_batch_size integer default 5, p_lease_seconds integer default 60
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_job public.knowledge_job; v_token uuid; v_result jsonb:='[]';
  v_size integer:=least(5,greatest(1,coalesce(p_batch_size,5)));
  v_lease integer:=least(60,greatest(1,coalesce(p_lease_seconds,60)));
begin
  for v_job in
    select j.* from public.knowledge_job j
    where j.kind='score' and j.score_recipe='pa-article-quality-3'
      and exists(select 1 from public.knowledge_capture_account a where a.user_id=j.user_id and a.coverage_enabled) and (
      (j.state in ('ready','retry_wait') and j.next_run_at<=clock_timestamp())
      or (j.state='leased' and j.lease_until<=clock_timestamp()))
    order by j.next_run_at,j.id limit v_size for update of j skip locked
  loop
    if v_job.revision_id is null or not exists(
      select 1 from public.content_item i join public.knowledge_content_revision r
        on r.user_id=i.user_id and r.item_id=i.id
      where i.user_id=v_job.user_id and i.id=v_job.item_id and i.removed_at is null and r.id=v_job.revision_id and i.current_revision_id=r.id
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
      v_result:=v_result||jsonb_build_array(jsonb_build_object('job_id',v_job.id,'lease_token',v_token,'kind','score','score_recipe','pa-article-quality-3'));
    end if;
  end loop;
  return v_result;
end $$;

-- Internal helper uses the same revoked EXECUTE boundary as the public RPCs.
-- Lock item before job: removals/deletes serialize with input and commit, without
-- acquiring a job lock while waiting for the item's removal transaction.
create or replace function public.knowledge_coverage_job_lock(
  p_job_id uuid,p_lease_token uuid,p_allow_completed boolean default false
) returns public.knowledge_job language plpgsql security definer set search_path='' as $$
declare v_initial public.knowledge_job; v_job public.knowledge_job;
begin
  select * into v_initial from public.knowledge_job where id=p_job_id and kind='score' and score_recipe='pa-article-quality-3';
  if not found or p_lease_token is null then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  -- Account -> item -> job lock order matches canonical capture. Flag changes
  -- fence active work as well as future claims.
  perform 1 from public.knowledge_capture_account where user_id=v_initial.user_id and coverage_enabled for share;
  if not found then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  perform 1 from public.content_item
    where id=v_initial.item_id and user_id=v_initial.user_id and removed_at is null and current_revision_id=v_initial.revision_id for share;
  if not found then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  select * into v_job from public.knowledge_job where id=p_job_id and kind='score' and score_recipe='pa-article-quality-3' for update;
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

create or replace function public.knowledge_coverage_job_input(p_job_id uuid,p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job; v_result jsonb;
begin
  v_job:=public.knowledge_coverage_job_lock(p_job_id,p_lease_token);
  select to_jsonb(r) into v_result from public.knowledge_content_revision r
    where r.user_id=v_job.user_id and r.item_id=v_job.item_id and r.id=v_job.revision_id;
  if v_job.lease_until<=clock_timestamp() then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  return v_result;
end $$;

create or replace function public.knowledge_coverage_job_renew(
  p_job_id uuid,p_lease_token uuid,p_lease_seconds integer default 60
) returns boolean language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job;
begin
  v_job:=public.knowledge_coverage_job_lock(p_job_id,p_lease_token);
  update public.knowledge_job
    set lease_until=clock_timestamp()+make_interval(secs=>least(60,greatest(1,coalesce(p_lease_seconds,60))))
    where id=v_job.id and lease_until>clock_timestamp();
  if not found then raise exception 'SCORE_LEASE_LOST' using errcode='P0002'; end if;
  return true;
end $$;

create or replace function public.knowledge_coverage_job_fail(
  p_job_id uuid,p_lease_token uuid,p_error_code text default 'SCORE_WORKER_FAILED'
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job; v_seconds integer; v_state text;
begin
  v_job:=public.knowledge_coverage_job_lock(p_job_id,p_lease_token);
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

-- Enqueue exactly one immutable recipe per current revision. No body copies.
-- Gate reads here are advisory: a concurrent flag-off may leave a dormant ready
-- job. Claim and publication are fenced. Do not lock account after this trigger
-- has already locked the item: capture locks account before item.
-- Internal helper also checks the owner/current pointer, including trigger calls.
create or replace function public.knowledge_coverage_enqueue(p_user uuid,p_item uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare i public.content_item; changed uuid;
begin
  select * into i from public.content_item where user_id=p_user and id=p_item
    and removed_at is null and current_revision_id is not null for share;
  if not found or not exists(select 1 from public.knowledge_capture_account where user_id=p_user and coverage_enabled)
    then return false; end if;
  if exists(select 1 from public.knowledge_rule_score where user_id=p_user and revision_id=i.current_revision_id
      and normalization_version='available-text-utf8-identity-1'
      and engine_hash='bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13'
      and config_hash='19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700') then return false; end if;
  insert into public.knowledge_job(user_id,item_id,revision_id,kind,score_recipe,dedupe_key)
    values(p_user,p_item,i.current_revision_id,'score','pa-article-quality-3',
      'coverage:pa-article-quality-3:'||i.current_revision_id::text)
    on conflict(user_id,dedupe_key) do update set state='ready',attempts=0,next_run_at=now(),error_code=null
      where knowledge_job.state='cancelled' and knowledge_job.score_recipe='pa-article-quality-3'
        and knowledge_job.revision_id=excluded.revision_id and knowledge_job.item_id=excluded.item_id
    returning id into changed;
  return changed is not null;
end $$;

create or replace function public.knowledge_coverage_on_current()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform public.knowledge_coverage_enqueue(new.user_id,new.id);
  return new;
end $$;
drop trigger if exists knowledge_coverage_on_current on public.content_item;
create trigger knowledge_coverage_on_current after insert or update of current_revision_id,removed_at on public.content_item
  for each row execute function public.knowledge_coverage_on_current();

-- Keyset pagination scans at most five owner rows (not five missing jobs after
-- an unbounded corpus scan). Caller repeats with next_cursor, then wraps to NULL.
create or replace function public.knowledge_coverage_reconcile(p_user uuid,p_after uuid default null,p_limit integer default 5)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i record; scanned integer:=0; enqueued integer:=0; waiting integer:=0; dead_count integer:=0; cursor_id uuid;
begin
  if p_user is null then raise exception 'COVERAGE_OWNER_REQUIRED' using errcode='22023'; end if;
  perform 1 from public.knowledge_capture_account where user_id=p_user and coverage_enabled for share;
  if not found then return jsonb_build_object('enabled',false,'scanned',0,'enqueued',0,'waiting_body',0,'dead_jobs',0,'next_cursor',null); end if;
  for i in select id,current_revision_id from public.content_item where user_id=p_user
      and (p_after is null or id>p_after) order by id limit least(5,greatest(1,coalesce(p_limit,5)))
  loop
    scanned:=scanned+1; cursor_id:=i.id;
    if i.current_revision_id is null then waiting:=waiting+1;
    elsif exists(select 1 from public.knowledge_job j where j.user_id=p_user and j.item_id=i.id and j.revision_id=i.current_revision_id and j.score_recipe='pa-article-quality-3' and j.state='dead') then dead_count:=dead_count+1;
    elsif public.knowledge_coverage_enqueue(p_user,i.id) then enqueued:=enqueued+1; end if;
  end loop;
  return jsonb_build_object('enabled',true,'scanned',scanned,'enqueued',enqueued,'waiting_body',waiting,'dead_jobs',dead_count,'next_cursor',cursor_id);
end $$;

-- Validate canonical identity/provenance independently of the service caller.
-- Numerical engine execution remains in the pinned offline JS worker. SQL checks
-- result grammar, all dimension maxima/ladders, totals, grade, and fast rejection.
create or replace function public.knowledge_coverage_validate(r public.knowledge_content_revision,p jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  title text; body_hash text; title_hash text; expected jsonb; reason text; field text; raw jsonb;
  lang text; category text; profile text; basis text; limits jsonb:='[]';
  chars integer; fast boolean; d jsonb; x jsonb; n integer; total integer:=0; rv integer:=0;
  dim text; maximum integer; allowed integer[]; val integer; expected_score integer;
  blank boolean; safe_domain text; safe_language text;
begin
  if p is null or jsonb_typeof(p)<>'object' or octet_length(p::text)>262144 then
    raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  -- PostgreSQL text is valid UTF-8 without NUL; immutable hash must still match.
  body_hash:=encode(sha256(convert_to(r.body_text,'UTF8')),'hex');
  if r.body_hash is distinct from body_hash then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  if octet_length(r.body_text)>2097152 then body_hash:=null; end if;
  title:=case when r.source_metadata->'original_title' is null or r.source_metadata->'original_title'='null'::jsonb then ''
    when jsonb_typeof(r.source_metadata->'original_title')='string' then r.source_metadata->>'original_title' else null end;
  title_hash:=case when octet_length(title)<=2097152 then encode(sha256(convert_to(title,'UTF8')),'hex') else null end;
  safe_domain:=case when octet_length(r.domain)<=2097152 then r.domain else null end;
  safe_language:=case when octet_length(r.language)<=2097152 then r.language else null end;
  lang:=case when safe_language in ('zh','zh-CN','zh-Hans','zh-Hans-CN') then 'validated' else 'unvalidated' end;
  if safe_domain in ('finance','biopharma','technology','socio-political','linguistics','mindset') then
    category:='exact'; profile:=safe_domain;
  elsif lower(safe_domain) similar to '%(biopharma|clinical|drug|medical|pharma)%' then category:='fuzzy'; profile:='biopharma';
  elsif lower(safe_domain) similar to '%(tech|ai|code|engineering)%' then category:='fuzzy'; profile:='technology';
  else category:='default'; profile:='finance'; end if;
  expected:=jsonb_build_object('revision_id',r.id,'body_hash',body_hash,'title_hash',title_hash,
    'domain',safe_domain,'language',safe_language,'format',r.format,'language_coverage',lang,'category_match',category,
    'engine_version','2.0.0-osborn.1','config_version','2.0.0-osborn.1',
    'engine_hash','bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13',
    'config_hash','19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700',
    'adapter_version','pa-article-quality-3','normalization_version','available-text-utf8-identity-1','max_score',110);
  if not (p @> expected) or (select count(*) from jsonb_object_keys(p))<>25
    or not (p ?& array['applicability','scoring_state','reason_code','quality_basis','coverage_limitations','score','level','profile','fast_rejected','details'])
    then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  blank:=btrim(r.body_text,E' \t\n\r\f'||chr(11)||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')='';
  -- Same gate order as coverage.js (blank takes precedence over bad metadata).
  if blank then reason:='missing_body';
  else
    foreach field in array array['domain','language','format','extraction_state','original_title','content_kind','article_format'] loop
      raw:=case when field in ('original_title','content_kind','article_format') then r.source_metadata->field else to_jsonb(r)->field end;
      if raw is null or raw='null'::jsonb then continue; end if;
      if jsonb_typeof(raw)<>'string' then reason:='invalid_'||field; exit; end if;
      if octet_length(raw#>>'{}')>2097152 then reason:=field||'_too_large'; exit; end if;
    end loop;
    if reason is null then
      reason:=case when octet_length(r.body_text)>2097152 then 'body_too_large'
        when r.format not in ('text','markdown') then 'unsupported_format'
        when coalesce(r.source_metadata->>'content_kind','unverified') not in ('original','unverified') then 'unsupported_content_kind'
        when r.extraction_state='link_only' then 'link_only_placeholder'
        when r.source_metadata->>'article_format' not in ('longform','short','unverified','unknown') then 'unsupported_article_format' else null end;
    end if;
  end if;
  if reason is not null then
    if not (p @> jsonb_build_object('applicability','not_applicable','scoring_state',case when blank then 'waiting_body' else 'not_applicable' end,
      'reason_code',reason,'quality_basis','none','coverage_limitations','[]'::jsonb,'score',null,'level',null,
      'profile',null,'fast_rejected',false,'details','{}'::jsonb)) or p->'details'<>'{}'::jsonb or p->'coverage_limitations'<>'[]'::jsonb
      then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    return;
  end if;
  if r.source_metadata->>'content_kind' is distinct from 'original' then limits:=limits||'"unverified_content"'::jsonb; end if;
  if r.extraction_state<>'complete' then limits:=limits||'"incomplete_extraction"'::jsonb; end if;
  if r.source_metadata->>'article_format' is distinct from 'longform' then limits:=limits||'"unverified_longform"'::jsonb; end if;
  if lang='unvalidated' then limits:=limits||'"unsupported_language_vocabulary"'::jsonb; end if;
  if category='fuzzy' then limits:=limits||'"fuzzy_category_match"'::jsonb; end if;
  if category='default' then limits:=limits||'"default_finance_profile"'::jsonb; end if;
  basis:=case when limits='[]'::jsonb then 'verified_original' else 'available_text' end;
  if not (p @> jsonb_build_object('applicability','applicable','scoring_state','complete','reason_code',null,'quality_basis',basis))
    or p->'coverage_limitations' is distinct from limits or jsonb_typeof(p->'score') is distinct from 'number'
    or (p->>'score')!~'^[0-9]{1,3}$' then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  val:=(p->>'score')::integer;
  if val>110 or p->>'level' is distinct from (case when val>=80 then 'S' when val>=60 then 'A' when val>=40 then 'B' else 'C' end)
    then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  -- JS length counts supplementary characters twice. Compute only for numeric bodies.
  select coalesce(sum(case when ascii(c)>65535 then 2 else 1 end),0)::integer into chars from regexp_split_to_table(r.body_text,'') c;
  fast:=chars<200 or title similar to '%(早报|晚安|快讯|一图读懂|速看|速报|早安)%';
  if p->'fast_rejected' is distinct from to_jsonb(fast) then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  if fast then
    if val<>0 or p->'profile'<>'null'::jsonb or p->'details'<>'{}'::jsonb then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    return;
  end if;
  d:=p->'details';
  if p->>'profile' is distinct from profile or jsonb_typeof(d) is distinct from 'object' then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  if (select count(*) from jsonb_object_keys(d))<>8 then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
  foreach dim in array array['depth','data_indicators','domain_terms','citations','headings','lists','conclusion','research_value'] loop
    x:=d->dim;
    maximum:=case dim when 'depth' then 30 when 'data_indicators' then 10 when 'domain_terms' then 8 when 'citations' then 7 when 'headings' then 10 when 'lists' then 8 when 'conclusion' then 7 else 30 end;
    allowed:=case dim when 'depth' then array[0,10,20,30] when 'data_indicators' then array[0,3,7,10] when 'domain_terms' then array[0,2,5,8]
      when 'citations' then array[0,4,7] when 'headings' then array[0,5,10] when 'lists' then array[0,4,8] when 'conclusion' then array[0,7] else array[0,5,10,15,20,25,30] end;
    if jsonb_typeof(x) is distinct from 'object' or x->'max' is distinct from to_jsonb(maximum)
      or jsonb_typeof(x->'score') is distinct from 'number' or (x->>'score')!~'^[0-9]{1,2}$' then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    expected_score:=(x->>'score')::integer;
    if not (expected_score=any(allowed)) then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    total:=total+expected_score;
    if dim='depth' then
      if x<>jsonb_build_object('score',case when chars>=5000 then 30 when chars>=2000 then 20 when chars>=500 then 10 else 0 end,
        'max',30,'chars',chars,'label',case when chars>=5000 then 'deep' when chars>=2000 then 'medium' when chars>=500 then 'shallow' else 'minimal' end)
        then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    elsif dim in ('data_indicators','domain_terms','headings','lists') then
      if jsonb_typeof(x->'count') is distinct from 'number' or (x->>'count')!~'^[0-9]{1,8}$' then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
      n:=(x->>'count')::integer;
      if n>chars or expected_score<>(case dim
        when 'data_indicators' then case when n>=10 then 10 when n>=5 then 7 when n>=1 then 3 else 0 end
        when 'domain_terms' then case when n>=5 then 8 when n>=2 then 5 when n>=1 then 2 else 0 end
        when 'headings' then case when n>=3 then 10 when n>=1 then 5 else 0 end
        else case when n>=3 then 8 when n>=1 then 4 else 0 end end)
        then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
      if dim='domain_terms' then
        if jsonb_typeof(x->'matched') is distinct from 'array' then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
        if x->'matched' is distinct from (select coalesce(jsonb_agg(term order by ord),'[]') from unnest(array['估值','DCF','营收','利润','毛利率','临床','靶点','FDA','Phase','NDA','AI','模型','Agent','API','ROI','TAM']) with ordinality t(term,ord) where strpos(r.body_text,term)>0)
          or jsonb_array_length(x->'matched')<>n or (select count(*) from jsonb_object_keys(x))<>4 then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
      elsif (select count(*) from jsonb_object_keys(x))<>3 then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    elsif dim='citations' then
      if not (x ? 'tier') or x->'tier' is distinct from (case expected_score when 7 then '"tier1"'::jsonb when 4 then '"tier2"'::jsonb else 'null'::jsonb end)
        or (select count(*) from jsonb_object_keys(x))<>3 then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    elsif dim='conclusion' then
      if x->'matched' is distinct from to_jsonb(expected_score=7) or (select count(*) from jsonb_object_keys(x))<>3 then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    else
      if jsonb_typeof(x->'tiers') is distinct from 'object' then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
      if (select count(*) from jsonb_object_keys(x->'tiers'))<>4 or (select count(*) from jsonb_object_keys(x))<>3 then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
      foreach field in array array['primary','secondary','tertiary','research_weight_bonus'] loop
        raw:=x->'tiers'->field;
        if jsonb_typeof(raw->'hit') is distinct from 'boolean' then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
        n:=case when raw->'hit'='true'::jsonb then case when field in ('primary','research_weight_bonus') then 10 else 5 end else 0 end;
        if raw<>jsonb_build_object('hit',(raw->>'hit')::boolean,'score',n) then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
        rv:=rv+n;
      end loop;
      if rv<>expected_score then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    end if;
  end loop;
  if total<>val then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
end $$;
create or replace function public.knowledge_coverage_job_complete(
  p_job_id uuid,p_lease_token uuid,p_result jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_job public.knowledge_job; v_revision public.knowledge_content_revision;
  v_score public.knowledge_rule_score; v_value integer; v_level text;
begin
  v_job:=public.knowledge_coverage_job_lock(p_job_id,p_lease_token,true);
  if v_job.state='succeeded' then
    select * into v_score from public.knowledge_rule_score
      where id=v_job.score_result_id and user_id=v_job.user_id and revision_id=v_job.revision_id;
    if not found or v_job.score_completed_until<=clock_timestamp() then
      raise exception 'SCORE_LEASE_LOST' using errcode='P0002';
    end if;
    if v_score.result_snapshot is distinct from p_result then raise exception 'INVALID_SCORE_SNAPSHOT' using errcode='22023'; end if;
    return v_score.result_snapshot;
  end if;
  select * into strict v_revision from public.knowledge_content_revision
    where user_id=v_job.user_id and item_id=v_job.item_id and id=v_job.revision_id;
  perform public.knowledge_coverage_validate(v_revision,p_result);
  v_value:=(p_result->>'score')::integer;
  v_level:=p_result->>'level';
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


-- Revoke every new helper too: never rely on spoofable request/JWT settings.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname like 'knowledge_coverage_%'
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
commit;
