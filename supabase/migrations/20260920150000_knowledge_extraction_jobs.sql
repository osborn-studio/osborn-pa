-- P15 trusted extraction publication foundation. Requires the knowledge
-- foundation (160000), score jobs (162000), hash guard (163500) and capture
-- (165000) migrations. Additive and dark: no route, flag or worker is enabled
-- here. The SQL performs no network or filesystem access; it only validates and
-- publishes what an explicitly launched, service-role worker reports.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
set local search_path = pg_catalog, public;

-- Completion receipt/fence columns mirror the score worker: the active lease is
-- cleared on success by the foundation CHECK; the completed fence is retained
-- separately for bounded, read-only replay of the same commit.
-- Snapshot a monotonic item version on every claim/reclaim. A publication
-- may record its immutable result after a recapture, but cannot move current.
alter table public.knowledge_job add column if not exists extract_input_row_version bigint;
alter table public.knowledge_job add column if not exists extract_deadline timestamptz;
alter table public.knowledge_job add column if not exists extract_completed_token uuid;
alter table public.knowledge_job add column if not exists extract_completed_until timestamptz;
alter table public.knowledge_job add column if not exists extract_published_revision_id uuid
  references public.knowledge_content_revision(id);
alter table public.knowledge_job add column if not exists extract_result jsonb
  check(extract_result is null or jsonb_typeof(extract_result)='object');
create index if not exists idx_knowledge_extract_job_due
  on public.knowledge_job(next_run_at,id) where kind='extract' and state in ('ready','retry_wait','leased');

-- Claim due extraction jobs. Only resolved items with a public URL are claimed;
-- text notes and pending short links are left untouched for a different worker.
-- Epoch mismatch (erase/revocation) and missing targets are cancelled, never
-- extracted. Lease length is clamped to 1..300 seconds (network work).
create or replace function public.knowledge_extract_jobs_claim(
  p_batch_size integer default 5, p_lease_seconds integer default 120
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_job public.knowledge_job; v_token uuid; v_result jsonb:='[]'; v_epoch bigint; v_item public.content_item;
  v_size integer:=least(5,greatest(1,coalesce(p_batch_size,5)));
  v_lease integer:=least(300,greatest(1,coalesce(p_lease_seconds,120)));
begin
  for v_job in
    select j.* from public.knowledge_job j
    where j.kind='extract' and (
      (j.state in ('ready','retry_wait') and j.next_run_at<=clock_timestamp())
      or (j.state='leased' and j.lease_until<=clock_timestamp()))
      and exists(select 1 from public.content_item i where i.user_id=j.user_id and i.id=j.item_id
        and i.url_norm is not null and i.identity_state='resolved')
    order by j.next_run_at,j.id limit v_size for update of j skip locked
  loop
    select * into v_item from public.content_item where user_id=v_job.user_id and id=v_job.item_id;
    select capture_epoch into v_epoch from public.knowledge_capture_account where user_id=v_job.user_id;
    if v_item.id is null or v_item.removed_at is not null or v_epoch is null
      or (v_job.payload->>'candidate_revision_id' is not null and not exists(
        select 1 from public.knowledge_content_revision r where r.user_id=v_job.user_id and r.item_id=v_job.item_id
          and r.id::text=v_job.payload->>'candidate_revision_id'))
    then
      update public.knowledge_job set state='cancelled',lease_token=null,lease_until=null,error_code='EXTRACT_TARGET_UNAVAILABLE'
        where id=v_job.id;
    elsif jsonb_typeof(v_job.payload->'capture_epoch') is distinct from 'number'
      or (v_job.payload->>'capture_epoch') !~ '^(0|[1-9][0-9]{0,15})$' or v_job.payload_version<>1 then
      update public.knowledge_job set state='dead',lease_token=null,lease_until=null,error_code='EXTRACT_PAYLOAD_UNSUPPORTED'
        where id=v_job.id;
    elsif (v_job.payload->>'capture_epoch')::bigint<>v_epoch then
      update public.knowledge_job set state='cancelled',lease_token=null,lease_until=null,error_code='EXTRACT_EPOCH_CHANGED'
        where id=v_job.id;
    elsif v_job.attempts>=5 then
      update public.knowledge_job set state='dead',lease_token=null,lease_until=null,error_code='EXTRACT_ATTEMPTS_EXHAUSTED'
        where id=v_job.id;
    else
      v_token:=gen_random_uuid();
      update public.knowledge_job set state='leased',attempts=attempts+1,
        lease_token=v_token,lease_until=clock_timestamp()+make_interval(secs=>v_lease),error_code=null,
        extract_input_row_version=v_item.row_version,extract_deadline=clock_timestamp()+interval '5 minutes',
        extract_completed_token=null,extract_completed_until=null,extract_published_revision_id=null,extract_result=null
        where id=v_job.id;
      v_result:=v_result||jsonb_build_array(jsonb_build_object('job_id',v_job.id,'lease_token',v_token,'kind','extract'));
    end if;
  end loop;
  return v_result;
end $$;

-- Internal fence. Lock order matches capture and item removal/erase:
-- account row (share) -> item row -> job row. Publication takes the item row
-- FOR UPDATE because it may move the current pointer; reads take FOR SHARE.
-- The account epoch is compared against the job's frozen capture_epoch so an
-- erased/revoked epoch cannot publish, even with a live lease.
create or replace function public.knowledge_extract_job_lock(
  p_job_id uuid,p_lease_token uuid,p_allow_completed boolean default false,p_for_update boolean default false
) returns public.knowledge_job language plpgsql security definer set search_path='' as $$
declare v_initial public.knowledge_job; v_job public.knowledge_job; v_epoch bigint;
begin
  select * into v_initial from public.knowledge_job where id=p_job_id and kind='extract';
  if not found or p_lease_token is null then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  if p_for_update then
    select capture_epoch into v_epoch from public.knowledge_capture_account where user_id=v_initial.user_id for share;
  else
    select capture_epoch into v_epoch from public.knowledge_capture_account where user_id=v_initial.user_id;
  end if;
  if v_epoch is null or jsonb_typeof(v_initial.payload->'capture_epoch') is distinct from 'number'
    or (v_initial.payload->>'capture_epoch')::numeric<>v_epoch then
    raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002';
  end if;
  if p_for_update then
    perform 1 from public.content_item where id=v_initial.item_id and user_id=v_initial.user_id and removed_at is null for update;
  else
    perform 1 from public.content_item where id=v_initial.item_id and user_id=v_initial.user_id and removed_at is null for share;
  end if;
  if not found then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  select * into v_job from public.knowledge_job where id=p_job_id and kind='extract' for update;
  if not found or v_job.user_id<>v_initial.user_id or v_job.item_id<>v_initial.item_id
    or v_job.payload is distinct from v_initial.payload
    or (v_job.payload->>'candidate_revision_id' is not null and not exists(
      select 1 from public.knowledge_content_revision r where r.user_id=v_job.user_id and r.item_id=v_job.item_id
        and r.id::text=v_job.payload->>'candidate_revision_id'))
  then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  if v_job.state='leased' and v_job.lease_token=p_lease_token and v_job.lease_until>clock_timestamp() and v_job.extract_deadline>clock_timestamp() then return v_job; end if;
  if p_allow_completed and v_job.state='succeeded' and v_job.extract_completed_token=p_lease_token
    and v_job.extract_completed_until>clock_timestamp() and v_job.extract_published_revision_id is not null
    and v_job.extract_result is not null then return v_job; end if;
  raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002';
end $$;

-- Metadata only: no body text leaves the database through this RPC. The
-- worker fetches the public page itself; a client-supplied candidate body is
-- never treated as evidence of anything.
create or replace function public.knowledge_extract_job_input(p_job_id uuid,p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job; v_item public.content_item; v_result jsonb;
begin
  v_job:=public.knowledge_extract_job_lock(p_job_id,p_lease_token);
  select * into strict v_item from public.content_item where user_id=v_job.user_id and id=v_job.item_id;
  v_result:=jsonb_build_object('kind','extract','url',v_item.url_norm,'channel',v_item.channel,'title',v_item.title_norm,
    'identity_state',v_item.identity_state,'capture_epoch',v_job.payload->'capture_epoch','attempt',v_job.attempts,
    'candidate',(select jsonb_build_object('id',r.id,'format',r.format,'body_hash',r.body_hash,
        'extraction_state',r.extraction_state,'claimed_coverage',r.source_metadata->'claimed_coverage')
      from public.knowledge_content_revision r where r.user_id=v_job.user_id and r.item_id=v_job.item_id
        and r.id::text=v_job.payload->>'candidate_revision_id'),
    'current',(select jsonb_build_object('id',r.id,'format',r.format,'body_hash',r.body_hash,
        'extraction_state',r.extraction_state,'extractor_version',r.extractor_version)
      from public.knowledge_content_revision r where r.user_id=v_job.user_id and r.item_id=v_job.item_id
        and r.id=v_item.current_revision_id));
  if v_job.lease_until<=clock_timestamp() then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  return v_result;
end $$;

create or replace function public.knowledge_extract_job_renew(
  p_job_id uuid,p_lease_token uuid,p_lease_seconds integer default 120
) returns boolean language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job;
begin
  v_job:=public.knowledge_extract_job_lock(p_job_id,p_lease_token);
  update public.knowledge_job
    set lease_until=least(extract_deadline,clock_timestamp()+make_interval(secs=>least(300,greatest(1,coalesce(p_lease_seconds,120)))))
    where id=v_job.id and lease_until>clock_timestamp();
  if not found then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  return true;
end $$;

-- Transient failure: 1/5/30/120 minute backoff with 20% jitter, dead after the
-- fifth attempt. Arbitrary messages are never stored; only fixed codes.
create or replace function public.knowledge_extract_job_fail(
  p_job_id uuid,p_lease_token uuid,p_error_code text default 'EXTRACT_WORKER_FAILED'
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_job public.knowledge_job; v_seconds integer; v_state text;
begin
  v_job:=public.knowledge_extract_job_lock(p_job_id,p_lease_token);
  v_seconds:=least(7200,ceil((case v_job.attempts when 1 then 60 when 2 then 300 when 3 then 1800 else 7200 end)
    *(0.8+random()*0.4))::integer);
  v_state:=case when v_job.attempts>=5 then 'dead' else 'retry_wait' end;
  update public.knowledge_job set state=v_state,lease_token=null,lease_until=null,
    next_run_at=clock_timestamp()+make_interval(secs=>v_seconds),
    error_code=case when p_error_code in ('EXTRACT_WORKER_FAILED','EXTRACT_FETCH_FAILED','EXTRACT_INPUT_INVALID')
      then p_error_code else 'EXTRACT_WORKER_FAILED' end
    where id=v_job.id and lease_until>clock_timestamp();
  if not found then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  return jsonb_build_object('state',v_state);
end $$;

-- Atomic publication. Validates the reported result against the pinned
-- extractor contract, records an immutable trusted revision (reusing an exact
-- same-item duplicate), moves the current pointer only when appropriate, enqueues
-- exactly one pinned-identity score job for a complete revision, and marks the
-- job succeeded. Capture receipts, collection events, saved_urls and the
-- articles_queue projection are never touched.
create or replace function public.knowledge_extract_job_complete(
  p_job_id uuid,p_lease_token uuid,p_result jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_job public.knowledge_job; v_item public.content_item;
  v_revision public.knowledge_content_revision; v_outcome text; v_body text; v_hash text; v_format text;
  v_language text; v_domain text; v_title text; v_meta jsonb; v_article_format text; v_reason text;
  v_reused boolean:=false; v_update_current boolean:=false; v_stale boolean:=false; v_score_job uuid; v_result jsonb;
  v_engine_hash text:='bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13';
  v_config_hash text:='19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700';
  v_normalization text:='original-utf8-identity-1';
begin
  v_job:=public.knowledge_extract_job_lock(p_job_id,p_lease_token,true,true);
  if v_job.state='succeeded' then
    -- Read-only replay of the same commit inside its retained deadline.
    perform 1 from public.knowledge_content_revision
      where id=v_job.extract_published_revision_id and user_id=v_job.user_id and item_id=v_job.item_id;
    if not found or v_job.extract_completed_until<=clock_timestamp() then
      raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002';
    end if;
    return v_job.extract_result;
  end if;
  if p_result is null or jsonb_typeof(p_result)<>'object' or octet_length(p_result::text)>12*1024*1024+131072
    or p_result ?| array['user_id','item_id','revision_id','job_id','target_id','target_kind','receipt_id','candidate_revision_id','capture_epoch']
    or not (p_result ?& array['extractor_version','outcome','reason_code','body_text','body_hash','format','language','domain','original_title','source_metadata'])
    or p_result->'extractor_version'<>'"public-web-extractor-v1"'::jsonb
    or jsonb_typeof(p_result->'outcome')<>'string' or p_result->>'outcome' not in ('complete','partial','blocked','failed')
    or jsonb_typeof(p_result->'body_text')<>'string' or jsonb_typeof(p_result->'body_hash')<>'string'
    or jsonb_typeof(p_result->'original_title')<>'string' or jsonb_typeof(p_result->'source_metadata')<>'object'
    or jsonb_typeof(p_result->'format')<>'string' or p_result->>'format' not in ('markdown','text')
    or (jsonb_typeof(p_result->'language')<>'null' and (jsonb_typeof(p_result->'language')<>'string'
      or p_result->>'language' !~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$'))
    or (jsonb_typeof(p_result->'domain')<>'null' and (jsonb_typeof(p_result->'domain')<>'string'
      or p_result->>'domain' not in ('finance','biopharma','technology','socio-political','linguistics','mindset')))
    or (jsonb_typeof(p_result->'reason_code')<>'null' and (jsonb_typeof(p_result->'reason_code')<>'string'
      or p_result->>'reason_code' !~ '^[a-z0-9_:.-]{1,64}$'))
    or (p_result->>'outcome'='complete') <> (jsonb_typeof(p_result->'reason_code')='null')
    or (p_result ? 'article_format' and (p_result->>'outcome'<>'complete'
      or jsonb_typeof(p_result->'article_format')<>'string' or p_result->>'article_format' not in ('longform','short')))
    or (p_result->>'outcome'='complete' and not (p_result ? 'article_format'))
    or octet_length(p_result->>'body_text')>2*1024*1024 or char_length(p_result->>'original_title')>1024
    or octet_length((p_result->'source_metadata')::text)>65536
    or p_result->'source_metadata' ?| array['content_kind','article_format','original_title','capture_method','claimed_coverage',
      'reason_code','extract_job_id','receipt_id','candidate_revision_id','capture_epoch','extractor_version']
  then raise exception 'INVALID_EXTRACTION_RESULT' using errcode='22023'; end if;
  v_outcome:=p_result->>'outcome'; v_body:=p_result->>'body_text'; v_format:=p_result->>'format';
  v_language:=p_result->>'language'; v_domain:=p_result->>'domain'; v_title:=p_result->>'original_title';
  v_reason:=p_result->>'reason_code'; v_article_format:=p_result->>'article_format';
  v_hash:=encode(sha256(convert_to(v_body,'UTF8')),'hex');
  -- Complete/partial must carry actual extracted text; blocked/failed carry none.
  -- ECMAScript trim whitespace is explicit so a whitespace-only body cannot pass.
  if v_hash<>p_result->>'body_hash'
    or (v_outcome in ('complete','partial') and btrim(v_body,E' \t\n\r\f'||chr(11)||U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')='')
    or (v_outcome in ('blocked','failed') and v_body<>'')
  then raise exception 'INVALID_EXTRACTION_RESULT' using errcode='22023'; end if;
  select * into strict v_item from public.content_item where user_id=v_job.user_id and id=v_job.item_id;
  if v_item.url_norm is null then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  v_meta:=(p_result->'source_metadata')||jsonb_build_object(
    'content_kind',case when v_outcome in ('complete','partial') then 'original' else 'none' end,
    'original_title',v_title,'capture_method','public-web-extractor','reason_code',v_reason,
    'extract_job_id',v_job.id,'receipt_id',v_job.payload->'receipt_id',
    'candidate_revision_id',v_job.payload->'candidate_revision_id','capture_epoch',v_job.payload->'capture_epoch',
    'requested_url',v_item.url_norm)
    ||case when v_article_format is null then '{}'::jsonb else jsonb_build_object('article_format',v_article_format) end;
  -- Same-item immutable duplicate: identical bytes, representation, state,
  -- extractor, provenance labels and outcome are one revision, never two.
  select r.* into v_revision from public.knowledge_content_revision r
    where r.user_id=v_job.user_id and r.item_id=v_job.item_id and r.body_hash=v_hash and r.body_text=v_body
      and r.format=v_format and r.extraction_state=v_outcome and r.extractor_version='public-web-extractor-v1'
      and r.language is not distinct from v_language and r.domain is not distinct from v_domain
      and r.source_metadata->'content_kind'=v_meta->'content_kind'
      and r.source_metadata->'article_format' is not distinct from v_meta->'article_format'
      and r.source_metadata->'reason_code' is not distinct from v_meta->'reason_code'
      and r.source_metadata->'original_title' is not distinct from v_meta->'original_title'
    order by r.created_at,r.id limit 1;
  v_reused:=found;
  if not v_reused then
    insert into public.knowledge_content_revision(user_id,item_id,body_text,body_hash,format,language,domain,
      extraction_state,extractor_version,source_metadata)
      values(v_job.user_id,v_job.item_id,v_body,v_hash,v_format,v_language,v_domain,v_outcome,'public-web-extractor-v1',v_meta)
      returning * into v_revision;
  end if;
  -- The item row is locked by knowledge_extract_job_lock. Timestamps do not
  -- order concurrent commits; compare the claim-time row version instead.
  -- This also protects a newer UNVERIFIED candidate, or a link-only update.
  v_stale:=v_job.extract_input_row_version is null
    or v_item.row_version is distinct from v_job.extract_input_row_version;
  if not v_stale and v_item.current_revision_id is distinct from v_revision.id then
    if v_outcome='complete' then
      v_update_current:=true;
    else
      v_update_current:=v_item.current_revision_id is null;
    end if;
  end if;
  if v_update_current then
    update public.content_item set current_revision_id=v_revision.id,
      content_hash=case when v_outcome in ('complete','partial') then v_hash else content_hash end,
      row_version=row_version+1 where user_id=v_job.user_id and id=v_job.item_id returning * into v_item;
  end if;
  if v_outcome='complete' then
    insert into public.knowledge_job(user_id,item_id,revision_id,kind,dedupe_key,payload)
      values(v_job.user_id,v_job.item_id,v_revision.id,'score',
        'score:'||v_revision.id::text||':'||v_engine_hash||':'||v_config_hash||':'||v_normalization,
        jsonb_build_object('receipt_id',v_job.payload->'receipt_id','capture_epoch',v_job.payload->'capture_epoch',
          'extract_job_id',v_job.id,'engine_version','2.0.0-osborn.1','engine_hash',v_engine_hash,
          'config_version','2.0.0-osborn.1','config_hash',v_config_hash,'adapter_version','pa-article-quality-2',
          'normalization_version',v_normalization))
      on conflict(user_id,dedupe_key) do nothing returning id into v_score_job;
    if v_score_job is null then
      select id into strict v_score_job from public.knowledge_job where user_id=v_job.user_id
        and dedupe_key='score:'||v_revision.id::text||':'||v_engine_hash||':'||v_config_hash||':'||v_normalization;
    end if;
  end if;
  -- A stale fetch of an unfinished item must not strand the user. Existing
  -- pending/leased recapture work already provides recovery; otherwise schedule
  -- one new fetch for this epoch/item version. Never retry an already-complete
  -- current original, and never revive a removed item (fenced above).
  if v_stale and not exists(select 1 from public.knowledge_content_revision r
      where r.user_id=v_job.user_id and r.item_id=v_job.item_id and r.id=v_item.current_revision_id
        and r.extraction_state='complete' and r.extractor_version<>'capture-unverified-v1')
    and not exists(select 1 from public.knowledge_job j where j.user_id=v_job.user_id and j.item_id=v_job.item_id
      and j.kind='extract' and j.id<>v_job.id and j.state in ('ready','retry_wait','leased')) then
    insert into public.knowledge_job(user_id,item_id,revision_id,kind,dedupe_key,payload)
      values(v_job.user_id,v_job.item_id,v_item.current_revision_id,'extract',
        'extract-refresh:'||v_job.item_id::text||':'||(v_job.payload->>'capture_epoch')||':'||v_item.row_version::text,
        jsonb_build_object('capture_epoch',v_job.payload->'capture_epoch','receipt_id',v_job.payload->'receipt_id',
          'candidate_revision_id',v_item.current_revision_id,'revision_id',v_item.current_revision_id))
      on conflict(user_id,dedupe_key) do nothing;
  end if;
  v_result:=jsonb_build_object('ok',true,'revision_id',v_revision.id,'extraction_state',v_outcome,'reason_code',v_reason,
    'reused_revision',v_reused,'current_revision_id',v_item.current_revision_id,'current_updated',v_update_current,
    'stale',v_stale,'score_job_id',v_score_job,'item_row_version',v_item.row_version,'extractor_version','public-web-extractor-v1');
  update public.knowledge_job set state='succeeded',extract_completed_token=lease_token,extract_completed_until=lease_until,
    extract_published_revision_id=v_revision.id,extract_result=v_result,lease_token=null,lease_until=null,error_code=null
    where id=v_job.id and lease_token=p_lease_token and lease_until>clock_timestamp();
  if not found then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  -- A trigger or constraint can delay the final write after its WHERE check.
  -- Raising here rolls back the revision, pointer, score job and completion.
  if v_job.lease_until<=clock_timestamp() then raise exception 'EXTRACT_LEASE_LOST' using errcode='P0002'; end if;
  return v_result;
end $$;

-- Function ACLs, not spoofable JWT/session variables, enforce worker access.
revoke all on function public.knowledge_extract_jobs_claim(integer,integer),
  public.knowledge_extract_job_lock(uuid,uuid,boolean,boolean), public.knowledge_extract_job_input(uuid,uuid),
  public.knowledge_extract_job_renew(uuid,uuid,integer), public.knowledge_extract_job_fail(uuid,uuid,text),
  public.knowledge_extract_job_complete(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.knowledge_extract_jobs_claim(integer,integer),
  public.knowledge_extract_job_lock(uuid,uuid,boolean,boolean), public.knowledge_extract_job_input(uuid,uuid),
  public.knowledge_extract_job_renew(uuid,uuid,integer), public.knowledge_extract_job_fail(uuid,uuid,text),
  public.knowledge_extract_job_complete(uuid,uuid,jsonb) to service_role;
commit;
