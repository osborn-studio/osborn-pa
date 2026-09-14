-- P09 persistence FOUNDATION ONLY. Requires 0020, foundation, activity and 0018.
-- No enabled route/worker. Parent must unify legacy writers and upgrade the
-- materializer before any flag rollout. No network/filesystem effects in SQL.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
set local search_path = pg_catalog, public;
-- Fence the audited status shape through this transaction, including reapply.
lock table public.articles_queue in access exclusive mode;

-- 0018 confirms per-user arbitration. R14.01's 164500 prerequisite expands
-- ONLY the audited production status CHECK; capture never drops a status guard.
-- Unconstrained old synthetic/development fixtures require explicit opt-in.
do $$
declare
  status_att smallint;
  guard record;
  guard_count integer := 0;
  guard_definition text;
begin
  if not exists (select 1 from pg_catalog.pg_index x
      where x.indrelid='public.saved_urls'::regclass and x.indisunique and x.indisvalid
        and x.indpred is null and x.indexprs is null and x.indnkeyatts=2
        and (select array_agg(a.attname order by a.attname) from unnest(x.indkey::smallint[]) k
          join pg_catalog.pg_attribute a on a.attrelid=x.indrelid and a.attnum=k) = array['url','user_id']::name[])
    or exists (select 1 from pg_catalog.pg_index x
      where x.indrelid='public.saved_urls'::regclass and x.indisunique and not x.indisprimary
        and not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid=x.indrelid
          and a.attname='user_id' and a.attnum=any(x.indkey::smallint[]))) then
    raise exception 'CAPTURE_SCHEMA_PREFLIGHT: require audited 0018 per-user URL arbitration; inspect all global/expression unique indexes';
  end if;
  -- Ordinary, non-inherited table only: never cascade a guessed change to children.
  if not exists (select 1 from pg_catalog.pg_class where oid='public.articles_queue'::regclass and relkind='r')
      or exists (select 1 from pg_catalog.pg_inherits where inhrelid='public.articles_queue'::regclass
        or inhparent='public.articles_queue'::regclass) then
    raise exception 'CAPTURE_SCHEMA_PREFLIGHT: require standalone articles_queue table';
  end if;
  select attnum into status_att from pg_catalog.pg_attribute
    where attrelid='public.articles_queue'::regclass and attname='status'
      and atttypid='pg_catalog.text'::regtype and atttypmod=-1 and not attisdropped;
  if status_att is null then
    raise exception 'CAPTURE_SCHEMA_PREFLIGHT: articles_queue.status must be exact text (not varchar, enum or domain)';
  end if;
  -- Inspect ALL status CHECKs before any ALTER. Include whole-row dependencies
  -- and a conflicting use of the audited name on another column/constraint type.
  for guard in select c.* from pg_catalog.pg_constraint c
    where c.conrelid='public.articles_queue'::regclass
      and ((c.contype='c' and (status_att=any(c.conkey) or 0=any(c.conkey)))
        or c.conname='articles_queue_status_check')
  loop
    guard_count := guard_count + 1;
    guard_definition := pg_catalog.pg_get_constraintdef(guard.oid,false);
    if guard_count>1 or guard.conname<>'articles_queue_status_check'
        or guard.contype<>'c' or guard.conkey is distinct from array[status_att]::smallint[]
        or not guard.convalidated or not guard.conislocal or guard.coninhcount<>0
        or guard.connoinherit or guard.condeferrable or guard.condeferred
        or guard_definition not in ('CHECK ((status = ANY (ARRAY[''pending''::text, ''processing''::text, ''synced''::text, ''failed''::text, ''waiting_for_body''::text])))') then
      raise exception 'CAPTURE_SCHEMA_PREFLIGHT: unknown/different or additional status constraint; manual audit required';
    end if;
  end loop;
  if guard_count=0 and pg_catalog.current_setting('osborn.capture_allow_unconstrained_status',true) is distinct from 'on' then
    raise exception 'CAPTURE_SCHEMA_PREFLIGHT: unconstrained text is supported only for explicitly opted-in synthetic/development schemas (osborn.capture_allow_unconstrained_status=on)';
  end if;
end $$;

alter table public.content_item add column if not exists canonical_path text;
alter table public.articles_queue add column if not exists canonical_item_id uuid;
alter table public.articles_queue add column if not exists canonical_revision_id uuid;
alter table public.articles_queue add column if not exists canonical_row_version bigint;
alter table public.articles_queue add column if not exists available_after timestamptz;
create unique index if not exists uq_capture_queue_item_version
  on public.articles_queue(user_id,canonical_item_id,canonical_row_version) where canonical_item_id is not null;
-- Reapply also upgrades the earlier foundation's NO ACTION ownership FKs.
alter table public.articles_queue drop constraint if exists capture_queue_revision_fk,
  drop constraint if exists capture_queue_item_fk;
alter table public.articles_queue add constraint capture_queue_item_fk foreign key(user_id,canonical_item_id)
  references public.content_item(user_id,id) on delete cascade;
alter table public.articles_queue add constraint capture_queue_revision_fk foreign key(user_id,canonical_item_id,canonical_revision_id)
  references public.knowledge_content_revision(user_id,item_id,id) on delete cascade;
do $$ begin
  if not exists(select 1 from pg_catalog.pg_constraint where conrelid='public.articles_queue'::regclass and conname='capture_queue_metadata_check') then
    alter table public.articles_queue add constraint capture_queue_metadata_check check (
      (canonical_item_id is null and canonical_revision_id is null and canonical_row_version is null and available_after is null)
      or (canonical_item_id is not null and canonical_row_version is not null and canonical_row_version>0 and available_after is not null));
  end if;
end $$;

create or replace function public.knowledge_capture(p_user uuid,p_capture jsonb,p_origin_kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  c jsonb := p_capture;
  account_epoch bigint;
  legacy_enabled boolean;
  old_receipt public.knowledge_capture_receipt%rowtype;
  item public.content_item%rowtype;
  event_id uuid;
  receipt_id uuid := gen_random_uuid();
  saved_id uuid;
  queue_id uuid;
  queue_status text;
  revision_id uuid;
  current_revision public.knowledge_content_revision%rowtype;
  candidate_revision_id uuid;
  candidate_metadata jsonb;
  body_format text;
  preserve_current boolean := false;
  extraction_state text := 'link_only';
  raw_body text;
  actual_body_hash text;
  actual_request_hash text;
  semantic text;
  supplied_semantic text := 'null';
  alias_kind text;
  v_alias_hash text;
  alias_version text;
  source_url text;
  title text;
  placeholder text;
  first_collection boolean := false;
  duplicate_collection boolean := false;
  body_changed boolean := false;
  v_result jsonb;
  k text;
  effective_time timestamptz;
  frozen_date date;
begin
  if p_user is null or jsonb_typeof(c) is distinct from 'object' or p_origin_kind is null
      or p_origin_kind not in ('manual','discovery_adoption','import','legacy_unknown','automatic') then
    raise exception 'INVALID_CAPTURE' using errcode='22023';
  end if;
  -- Bound the envelope before expensive hashes/casts. parseCapture applies the
  -- stricter original-request 2 MiB limit; normalized JSON has small overhead.
  if octet_length(c::text)>2*1024*1024+16384 then
    raise exception 'CAPTURE_TOO_LARGE' using errcode='22023';
  end if;
  foreach k in array array['version','type','content','channel','captured_at','intent','processing_mode',
      'request_hash','hash_version','client_event_uuid','effective_captured_at','effective_timezone',
      'timezone_source','local_date','normalization_version','identity_state','extraction_state'] loop
    if jsonb_typeof(c->k) is distinct from 'string' then raise exception 'INVALID_CAPTURE: required string' using errcode='22023'; end if;
  end loop;
  if c->>'version'<>'capture-json-v2.1' or c->>'hash_version'<>'capture-json-v2.1'
      or c->>'normalization_version'<>'url-conservative-v1' or c->>'type' not in ('url','text')
      or c->>'intent' not in ('manual','discovery_adoption','import') or c->>'processing_mode' not in ('async','sync')
      or c->>'identity_state' not in ('resolved','pending_resolution')
      or c->>'extraction_state' not in ('pending','link_only')
      or c->>'timezone_source' not in ('client','account_fallback')
      or jsonb_typeof(c->'time_corrected') is distinct from 'boolean'
      or jsonb_typeof(c->'capture_epoch') is distinct from 'number'
      or (c->>'capture_epoch') !~ '^(0|[1-9][0-9]{0,15})$'
      or (c->>'capture_epoch')::numeric>9007199254740991
      or c->>'client_event_uuid' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or c->>'request_hash' !~ '^[0-9a-f]{64}$'
      or char_length(c->>'channel')>64 or char_length(c->>'effective_timezone')>100
      or char_length(coalesce(c->>'capture_timezone',''))>100
      or (c->'capture_timezone' is distinct from 'null'::jsonb and jsonb_typeof(c->'capture_timezone') is distinct from 'string')
      or btrim(c->>'content')='' or octet_length(c->>'content')>2*1024*1024
      or (p_origin_kind in ('manual','discovery_adoption','import') and p_origin_kind<>c->>'intent')
      or (p_origin_kind='automatic' and c->>'intent'<>'import') then
    raise exception 'INVALID_CAPTURE: shape or provenance' using errcode='22023';
  end if;
  if c->>'captured_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$'
      or c->>'effective_captured_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$'
      or c->>'local_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or not exists(select 1 from pg_catalog.pg_timezone_names where name=c->>'effective_timezone') then
    raise exception 'INVALID_CAPTURE: time' using errcode='22023';
  end if;
  begin
    effective_time := (c->>'effective_captured_at')::timestamptz;
    frozen_date := (c->>'local_date')::date;
    if extract(year from (c->>'captured_at')::timestamptz)<1970
        or frozen_date<>(effective_time at time zone (c->>'effective_timezone'))::date then
      raise exception 'INVALID_CAPTURE: date';
    end if;
  exception when others then raise exception 'INVALID_CAPTURE: date' using errcode='22023'; end;

  if c->'supplied_body' is distinct from 'null'::jsonb then
    if jsonb_typeof(c->'supplied_body') is distinct from 'object'
        or jsonb_typeof(c#>'{supplied_body,text}') is distinct from 'string'
        or coalesce(c#>>'{supplied_body,format}','') not in ('markdown','text','html')
        or coalesce(c#>>'{supplied_body,coverage}','') not in ('full_page','selection','unknown')
        or btrim(c#>>'{supplied_body,text}')='' then
      raise exception 'INVALID_CAPTURE: supplied body' using errcode='22023';
    end if;
    raw_body := c#>>'{supplied_body,text}';
  elsif c->>'type'='text' then raw_body := c->>'content';
  end if;
  if raw_body is not null then
    if octet_length(raw_body)>2*1024*1024 then raise exception 'CAPTURE_TOO_LARGE' using errcode='22023'; end if;
    actual_body_hash := encode(sha256(convert_to(raw_body,'UTF8')),'hex');
  end if;
  if (c->>'body_hash') is distinct from actual_body_hash
      or c->>'extraction_state'<>(case when raw_body is null then 'link_only' else 'pending' end) then
    raise exception 'INVALID_CAPTURE: body hash/state' using errcode='22023';
  end if;
  -- Match JSON.stringify's fixed semantic key order, including exact UTF8 raw
  -- body hashes. jsonb::text is NOT the request hash serialization.
  if c->'supplied_body'<>'null'::jsonb then
    supplied_semantic := '{"format":'||to_json(c#>>'{supplied_body,format}')::text||',"coverage":'||
      to_json(c#>>'{supplied_body,coverage}')::text||',"body_hash":'||to_json(actual_body_hash)::text||'}';
  end if;
  semantic := '{"version":"capture-json-v2.1","type":'||to_json(c->>'type')::text||
    ',"content":'||to_json(c->>'content')::text||',"channel":'||to_json(c->>'channel')::text||
    ',"capture_epoch":'||(c->>'capture_epoch')||',"captured_at":'||to_json(c->>'captured_at')::text||
    ',"capture_timezone":'||coalesce(to_json(c->>'capture_timezone')::text,'null')||
    ',"intent":'||to_json(c->>'intent')::text||',"processing_mode":'||to_json(c->>'processing_mode')::text||
    ',"supplied_body":'||supplied_semantic||'}';
  actual_request_hash := encode(sha256(convert_to(semantic,'UTF8')),'hex');
  if actual_request_hash is distinct from c->>'request_hash' then raise exception 'INVALID_CAPTURE: request hash' using errcode='22023'; end if;

  if c->>'type'='url' then
    -- URL normalization is performed by the server's WHATWG-based parser.
    -- No fetching/redirect resolution here. Reject unsupported normalized shape.
    if jsonb_typeof(c->'url_norm') is distinct from 'string' or char_length(c->>'url_norm')>8192
        or char_length(c->>'content')>8192 or c->>'url_norm' !~ '^https?://[^/@[:space:]?#]+(/[^#[:space:]]*)?$'
        or c->>'content' !~* '^https?://' then
      raise exception 'INVALID_CAPTURE: URL' using errcode='22023';
    end if;
    if (c->>'identity_state'='pending_resolution') is distinct from
        (c->>'url_norm' ~ '^https?://(xhslink\.com|www\.xhslink\.com|xhslink\.cn|t\.cn|url\.cn)(:[0-9]+)?/') then
      raise exception 'INVALID_CAPTURE: identity state' using errcode='22023';
    end if;
    alias_kind := 'url'; alias_version := 'url-conservative-v1';
    v_alias_hash := encode(sha256(convert_to(c->>'url_norm','UTF8')),'hex');
  else
    if c->'url_norm' is distinct from 'null'::jsonb or c->>'identity_state'<>'resolved' then
      raise exception 'INVALID_CAPTURE: text identity' using errcode='22023';
    end if;
    -- Exact UTF8 raw-body identity; titles never arbitrate identity.
    alias_kind := 'body'; alias_version := 'body-exact-v1';
    v_alias_hash := actual_body_hash;
  end if;

  insert into public.knowledge_capture_account(user_id,capture_epoch) values(p_user,1) on conflict(user_id) do nothing;
  select capture_epoch,legacy_capture_enabled into account_epoch,legacy_enabled from public.knowledge_capture_account where user_id=p_user for update;
  -- Held until COMMIT, including replay and every compatibility write. Erase
  -- must acquire this SAME row lock before deleting data/incrementing epoch.
  if p_origin_kind='legacy_unknown' and not legacy_enabled then
    return jsonb_build_object('ok',false,'status',409,'code','LEGACY_CAPTURE_DISABLED');
  end if;
  if account_epoch<>(c->>'capture_epoch')::bigint then
    return jsonb_build_object('ok',false,'status',409,'code','CAPTURE_EPOCH_CHANGED');
  end if;
  select * into old_receipt from public.knowledge_capture_receipt
    where user_id=p_user and client_event_uuid=(c->>'client_event_uuid')::uuid;
  if found then
    if old_receipt.request_hash=actual_request_hash and old_receipt.hash_version=c->>'hash_version' and old_receipt.origin_kind=p_origin_kind then
      return old_receipt.result;
    end if;
    return jsonb_build_object('ok',false,'status',409,'code','IDEMPOTENCY_CONFLICT','receipt_id',old_receipt.id);
  end if;

  select i.* into item from public.knowledge_identity_alias a join public.content_item i on i.user_id=a.user_id and i.id=a.item_id
    where a.user_id=p_user and a.kind=alias_kind and a.alias_hash=v_alias_hash and a.normalization_version=alias_version for update of i;
  duplicate_collection := found;
  -- Preflight both new and aliased identities BEFORE any post-lookup writes.
  -- The account lock above still fences epoch and receipt replay. Never attach
  -- an arbitrary legacy row, and never reveal which user's pointer was invalid.
  source_url := coalesce(item.url_norm,c->>'url_norm','/knowledge/reader?item='||item.id::text);
  saved_id := item.saved_url_id;
  if saved_id is not null then
    perform 1 from public.saved_urls where user_id=p_user and id=saved_id for key share;
    if not found then
      return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED');
    end if;
  elsif exists(select 1 from public.saved_urls where user_id=p_user
      and (url=source_url or url=c->>'url_norm')) then
    return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED');
  end if;
  if duplicate_collection then
    if item.identity_state='conflict' then
      return jsonb_build_object('ok',false,'status',409,'code','IDENTITY_REVIEW_REQUIRED');
    end if;
    if item.removed_at is not null and p_origin_kind not in ('manual','discovery_adoption') then
      return jsonb_build_object('ok',false,'status',409,'code','ITEM_REMOVED');
    end if;
  else
    if c->>'type'='url' and exists(select 1 from public.content_item where user_id=p_user and url_norm=c->>'url_norm') then
      return jsonb_build_object('ok',false,'status',409,'code','LEGACY_IDENTITY_BACKFILL_REQUIRED');
    end if;
    insert into public.content_item(user_id,canonical_id,title_norm,url_norm,channel,identity_signal,identity_version,identity_state)
      values(p_user,gen_random_uuid(),left(case when c->>'type'='url' then c->>'url_norm' else c->>'content' end,80),
        c->>'url_norm',c->>'channel',alias_kind,'capture-v1',c->>'identity_state') returning * into item;
    insert into public.knowledge_identity_alias(user_id,item_id,kind,alias_hash,normalization_version)
      values(p_user,item.id,alias_kind,v_alias_hash,alias_version);
  end if;
  title := item.title_norm;
  item.canonical_path := coalesce(item.canonical_path,'00-inbox/'||item.canonical_id::text||'.md');
  source_url := coalesce(item.url_norm,'/knowledge/reader?item='||item.id::text);
  revision_id := item.current_revision_id;
  if revision_id is not null then
    select * into current_revision from public.knowledge_content_revision where user_id=p_user and item_id=item.id and id=revision_id;
    extraction_state := current_revision.extraction_state;
    -- A client full_page claim cannot displace a trusted complete original.
    -- Preserve all published extractor output, including partial/failed states.
    -- Only raw capture-unverified candidates may directly replace each other.
    preserve_current := extraction_state='complete' or current_revision.extractor_version<>'capture-unverified-v1';
  end if;
  -- A complete cloud revision does not prove that a local projection exists.
  -- Missing legacy mappings require audited backfill, never a fabricated sync
  -- success or a new unverified queue entry that overwrites the complete body.
  if preserve_current and (saved_id is null or not exists(
      select 1 from public.articles_queue where user_id=p_user and canonical_item_id=item.id)) then
    return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED');
  end if;
  body_format := coalesce(c#>>'{supplied_body,format}','text');
  if raw_body is not null and not (preserve_current
      and current_revision.body_hash=actual_body_hash and current_revision.body_text=raw_body
      and current_revision.format=body_format) then
    candidate_metadata := jsonb_build_object('claimed_coverage',coalesce(c#>>'{supplied_body,coverage}','unknown'),
      'capture_method',c->>'channel','original_title',title,'content_kind','unverified');
    -- A -> B -> A reuses the original immutable candidate only when bytes,
    -- representation, provenance AND trust state match. Never relabel a prior
    -- unknown/selection capture or reuse trusted output as unverified input.
    select r.id into candidate_revision_id from public.knowledge_content_revision r
      where r.user_id=p_user and r.item_id=item.id and r.body_hash=actual_body_hash
        and r.body_text=raw_body and r.format=body_format and r.extraction_state='partial'
        and r.extractor_version='capture-unverified-v1' and r.source_metadata=candidate_metadata
      order by r.created_at,r.id limit 1;
    if candidate_revision_id is null then
      insert into public.knowledge_content_revision(user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version,source_metadata)
        values(p_user,item.id,raw_body,actual_body_hash,body_format,'partial','capture-unverified-v1',candidate_metadata)
        returning id into candidate_revision_id;
    end if;
    if not preserve_current then
      body_changed := candidate_revision_id is distinct from revision_id;
      revision_id := candidate_revision_id;
      extraction_state := 'partial';
    end if;
  end if;
  update public.content_item set canonical_path=item.canonical_path,current_revision_id=revision_id,
    content_hash=case when body_changed then actual_body_hash else content_hash end,
    row_version=row_version+case when duplicate_collection and body_changed then 1 else 0 end,
    removed_at=null,last_seen_at=now() where user_id=p_user and id=item.id returning * into item;

  insert into public.knowledge_capture_receipt(id,user_id,item_id,client_event_uuid,request_hash,hash_version,
    captured_at,capture_timezone,local_date,origin_kind,result)
    values(receipt_id,p_user,item.id,(c->>'client_event_uuid')::uuid,actual_request_hash,c->>'hash_version',
      effective_time,c->>'effective_timezone',frozen_date,p_origin_kind,'{}');
  if item.identity_state='pending_resolution' then first_collection := null;
  elsif p_origin_kind in ('manual','discovery_adoption') then
    insert into public.knowledge_collection_event(user_id,item_id,receipt_id,local_date)
      values(p_user,item.id,receipt_id,frozen_date) on conflict(user_id,item_id) do nothing returning id into event_id;
    first_collection := event_id is not null;
  end if;

  -- Real compatibility projection. Never rewrite an existing saved_urls body or
  -- a synced queue row. Only a changed CURRENT raw revision appends a waiting
  -- version; candidates behind a complete current revision never project.
  if saved_id is null then
    insert into public.saved_urls(user_id,url,title,obsidian_path,content,source_type,channel,tags)
      values(p_user,source_url,title,item.canonical_path,'Unverified capture; extraction pending.',c->>'type',c->>'channel','{}') returning id into saved_id;
    update public.content_item set saved_url_id=saved_id where user_id=p_user and id=item.id;
  end if;
  placeholder := E'---\nid: '||to_json(saved_id::text)::text||E'\ncanonical_id: '||to_json(item.canonical_id::text)::text||
    E'\nsource: '||to_json(source_url)::text||E'\ncanonical_path: '||to_json(item.canonical_path)::text||
    E'\ncontent_kind: "unverified"\n---\n\n[Source](<'||replace(replace(replace(source_url,'<','%3C'),'>','%3E'),E'\\','%5C')||
    E'>)\n\nUnverified capture. Full-page extraction has not been verified.\n';
  select id,status into queue_id,queue_status from public.articles_queue
    where user_id=p_user and canonical_item_id=item.id order by canonical_row_version desc limit 1;
  if not preserve_current and (not duplicate_collection or body_changed or queue_id is null) then
    insert into public.articles_queue(user_id,title,content,folder,filename,source_url,status,tags,input_type,channel,
      canonical_item_id,canonical_revision_id,canonical_row_version,available_after)
      values(p_user,title,placeholder,'00-inbox',item.canonical_id::text||'.md',source_url,'waiting_for_body','{}',
        case when c->>'type'='url' then 'article' else 'note_clip' end,c->>'channel',item.id,revision_id,item.row_version,now()+interval '30 seconds')
      returning id,status into queue_id,queue_status;
  end if;
  if item.identity_state='pending_resolution' then
    insert into public.knowledge_job(user_id,item_id,kind,dedupe_key,payload)
      values(p_user,item.id,'resolve_identity','resolve_identity:'||item.id::text,
        jsonb_build_object('receipt_id',receipt_id,'capture_epoch',account_epoch,
          'revision_id',revision_id,'candidate_revision_id',candidate_revision_id)) on conflict(user_id,dedupe_key) do nothing;
  end if;
  if not preserve_current or candidate_revision_id is not null then
    insert into public.knowledge_job(user_id,item_id,revision_id,kind,dedupe_key,payload)
      values(p_user,item.id,coalesce(candidate_revision_id,revision_id),'extract',
        'extract:'||item.id::text||':'||coalesce(candidate_revision_id::text,revision_id::text,'link-only'),
        jsonb_build_object('receipt_id',receipt_id,'capture_epoch',account_epoch,
          'revision_id',revision_id,'candidate_revision_id',candidate_revision_id)) on conflict(user_id,dedupe_key) do nothing;
  end if;
  -- No score job: a trusted extractor must first create a verified revision.
  v_result := jsonb_build_object('ok',true,'status',case when duplicate_collection then 'duplicate' else 'queued' end,
    'title',title,'folder','00-inbox','tags','[]'::jsonb,'obsidian_path',item.canonical_path,
    'canonical',jsonb_build_object('content_item_id',item.id,'canonical_id',item.canonical_id,'id',saved_id,
      'revision_id',revision_id,'candidate_revision_id',candidate_revision_id,
      'source_url',source_url,'canonical_path',item.canonical_path,'obsidian_path',item.canonical_path,
      'deep_link_candidates',jsonb_build_object('web_reader','/knowledge/reader?item='||item.id::text,'source_url',item.url_norm,'obsidian_path',item.canonical_path)),
    'materialization',jsonb_build_object('status',case when duplicate_collection then 'duplicate' else 'queued' end,
      'sync_status',case when queue_status='synced' then 'already_exists'
        when queue_status in ('pending','processing','waiting_for_body') then 'pending_sync'
        when queue_status='failed' then 'failed' else 'blocked' end,
      'queue_state',queue_status,'queue_id',queue_id,'pending_queue_id',queue_id),
    'capture',jsonb_build_object('receipt_id',receipt_id,'durable',true,'first_manual_collection',first_collection,
      'local_date',frozen_date,'timezone_source',c->>'timezone_source','time_corrected',c->'time_corrected'),
    'processing',jsonb_build_object('identity_state',item.identity_state,'extraction_state',extraction_state,
      'candidate_extraction_state',case when candidate_revision_id is not null then 'partial' else null end,'scoring','not_requested'), 'reader_link','/knowledge/reader?item='||item.id::text);
  update public.knowledge_capture_receipt set result=v_result where user_id=p_user and id=receipt_id;
  return v_result;
end $$;
revoke all on function public.knowledge_capture(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.knowledge_capture(uuid,jsonb,text) to service_role;
commit;
