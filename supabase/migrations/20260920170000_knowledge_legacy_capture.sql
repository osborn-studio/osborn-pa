-- Legacy request compatibility. JS still owns parseCapture/normalization/hash;
-- this wrapper holds the SAME account lock as knowledge_capture while deciding
-- duplicate strategies. It is a service-only adapter, not a new authority.
-- Rollout remains OFF until direct writers and materialization are coordinated.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

do $$
begin
  if exists(select 1 from unnest(array['archived_at','external_id','source_path','source_name','imported_at','corpus_state','action_state']) required(name)
    where not exists(select 1 from pg_attribute a where a.attrelid='public.saved_urls'::regclass and a.attname=required.name and not a.attisdropped))
    or to_regprocedure('public.knowledge_capture(uuid,jsonb,text)') is null
    or not exists(select 1 from pg_index i where i.indrelid='public.saved_urls'::regclass and i.indisunique and i.indisvalid
      and (i.indpred is null or pg_get_expr(i.indpred,i.indrelid) in ('(external_id IS NOT NULL)','external_id IS NOT NULL'))
      and (select array_agg(a.attname::text order by k.ordinality) from unnest(i.indkey::smallint[]) with ordinality k(attnum,ordinality)
        join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.attnum)=array['user_id','channel','external_id']) then
    raise exception 'KNOWLEDGE_LEGACY_SCHEMA_REQUIRED';
  end if;
end $$;

create or replace function public.knowledge_capture_legacy(p_user uuid,p_capture jsonb,p_options jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  c jsonb:=p_capture; opts jsonb:=p_options; strategy text; ext jsonb; supplied_title text;
  epoch bigint; enabled boolean; item public.content_item; saved public.saved_urls;
  queue public.articles_queue; v_result jsonb; duplicate_status text; behavior text;
  alias_kind text; alias_version text; v_alias_hash text; external_hit boolean:=false;
  existed boolean:=false; refresh_job uuid; receipt_id uuid; candidate_id uuid;
begin
  if p_user is null or jsonb_typeof(c) is distinct from 'object' or jsonb_typeof(opts) is distinct from 'object'
    or octet_length(opts::text)>16384 or coalesce(c->>'type','') not in ('url','text')
    or jsonb_typeof(c->'content') is distinct from 'string' or btrim(c->>'content')=''
    or jsonb_typeof(c->'capture_epoch') is distinct from 'number'
    or coalesce(c->>'capture_epoch','') !~ '^(0|[1-9][0-9]{0,15})$'
    or c->>'intent' is distinct from 'import' or c->>'processing_mode' is distinct from 'async'
    or coalesce(c->>'client_event_uuid','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'INVALID_LEGACY_CAPTURE' using errcode='22023';
  end if;
  strategy:=opts->>'strategy'; ext:=opts->'external'; supplied_title:=opts->>'title';
  if strategy is null or strategy not in ('auto','skip','ask','overwrite')
    or (opts->'title' is not null and opts->'title'<>'null' and jsonb_typeof(opts->'title')<>'string')
    or length(supplied_title)>1024
    or (ext is not null and ext<>'null' and (jsonb_typeof(ext)<>'object'
      or jsonb_typeof(ext->'id') is distinct from 'string' or length(ext->>'id') not between 1 and 1024)) then
    raise exception 'INVALID_LEGACY_OPTIONS' using errcode='22023';
  end if;
  insert into public.knowledge_capture_account(user_id,capture_epoch) values(p_user,1) on conflict do nothing;
  select capture_epoch,legacy_capture_enabled into epoch,enabled from public.knowledge_capture_account where user_id=p_user for update;
  if not enabled then return jsonb_build_object('ok',false,'status',409,'code','LEGACY_CAPTURE_DISABLED'); end if;
  if epoch<>(c->>'capture_epoch')::bigint then return jsonb_build_object('ok',false,'status',409,'code','CAPTURE_EPOCH_CHANGED'); end if;

  -- External identity has always taken precedence over URL/strategy in the old
  -- service. Keep that behavior, under the same owner lock as capture.
  if ext->>'id' is not null then
    select * into saved from public.saved_urls where user_id=p_user and channel=c->>'channel' and external_id=ext->>'id' for update;
    external_hit:=found;
    if external_hit then
      if (select count(*) from public.content_item where user_id=p_user and saved_url_id=saved.id)>1 then
        return jsonb_build_object('ok',false,'status',409,'code','IDENTITY_REVIEW_REQUIRED');
      end if;
      select * into item from public.content_item where user_id=p_user and saved_url_id=saved.id for update;
      if not found then return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED'); end if;
      if item.canonical_path is null or not exists(select 1 from public.knowledge_identity_alias where user_id=p_user and item_id=item.id) then
        return jsonb_build_object('ok',false,'status',409,'code','LEGACY_IDENTITY_BACKFILL_REQUIRED');
      end if;
    end if;
  end if;
  if not external_hit then
    alias_kind:=case when c->>'type'='url' then 'url' else 'body' end;
    alias_version:=case when alias_kind='url' then 'url-conservative-v1' else 'body-exact-v1' end;
    v_alias_hash:=encode(sha256(convert_to(case when alias_kind='url' then c->>'url_norm' else c->>'content' end,'UTF8')),'hex');
    select i.* into item from public.knowledge_identity_alias a join public.content_item i on i.user_id=a.user_id and i.id=a.item_id
      where a.user_id=p_user and a.kind=alias_kind and a.normalization_version=alias_version and a.alias_hash=v_alias_hash for update of i;
    if item.id is not null then
      select * into saved from public.saved_urls where user_id=p_user and id=item.saved_url_id for update;
      if not found then return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED'); end if;
    elsif c->>'type'='url' and exists(select 1 from public.saved_urls where user_id=p_user and (url=c->>'content' or url=c->>'url_norm')) then
      return jsonb_build_object('ok',false,'status',409,'code','LEGACY_PROJECTION_BACKFILL_REQUIRED');
    end if;
  end if;
  existed:=item.id is not null;
  if existed then
    if item.identity_state='conflict' then return jsonb_build_object('ok',false,'status',409,'code','IDENTITY_REVIEW_REQUIRED'); end if;
    if item.removed_at is not null then return jsonb_build_object('ok',false,'status',409,'code','ITEM_REMOVED'); end if;
  end if;

  if existed and (external_hit or strategy<>'overwrite' or c->>'type'='text') then
    duplicate_status:=case when not external_hit and c->>'type'='url' and strategy='skip' then 'duplicate_skipped'
      when not external_hit and c->>'type'='url' and strategy='ask' then 'duplicate_needs_decision' else 'duplicate' end;
    behavior:=case duplicate_status when 'duplicate_skipped' then 'skipped' when 'duplicate_needs_decision' then 'needs_decision' else 'reuse_existing' end;
    -- Restoring legacy archive visibility does not remove or recreate identity.
    -- Skip and ask do not mutate an existing article, revision, queue or event.
    if duplicate_status='duplicate' and not external_hit and saved.archived_at is not null then
      update public.saved_urls set archived_at=null where user_id=p_user and id=saved.id;
    end if;
    select * into queue from public.articles_queue where user_id=p_user and canonical_item_id=item.id order by canonical_row_version desc limit 1;
    return jsonb_build_object('ok',true,'status',duplicate_status,'title',saved.title,'folder','',
      'tags',coalesce(to_jsonb(saved.tags),'[]'),'obsidian_path',item.canonical_path,
      'canonical',jsonb_build_object('id',saved.id,'content_item_id',item.id,'canonical_id',item.canonical_id,
        'canonical_key',null,'identity_signal',item.identity_signal,'source_asset_id',null,'source_url',saved.url,
        'canonical_path',item.canonical_path,'obsidian_path',item.canonical_path,'saved_at',saved.created_at,'external_id',saved.external_id,
        'deep_link_candidates',jsonb_build_object('web_reader','/knowledge/reader?item='||item.id::text,'source_url',item.url_norm,'obsidian_path',item.canonical_path)),
      'materialization',jsonb_build_object('status',duplicate_status,'queue_id',queue.id,'queue_state',queue.status,
        'sync_status',case when queue.status='synced' then 'already_exists' when queue.status in ('pending','processing','waiting_for_body') then 'pending_sync'
          when queue.status='failed' then 'failed' else 'unknown' end),
      'lifecycle',jsonb_build_object('corpus_state',coalesce(saved.corpus_state,'pending'),'action_state',coalesce(saved.action_state,'pending'),'review_status','pending'),
      'duplicate',jsonb_build_object('behavior',behavior,'existing_id',saved.id,'existing_obsidian_path',item.canonical_path,'saved_at',saved.created_at)
        || case when duplicate_status='duplicate_needs_decision' then jsonb_build_object('existing_title',saved.title,'existing_url',saved.url,'suggested_actions',jsonb_build_array('overwrite','skip')) else '{}'::jsonb end,
      'reader_link','/knowledge/reader?item='||item.id::text);
  end if;

  -- One authority: delegate hash, identity, receipt, unverified body and queue
  -- creation to the existing normalized capture transaction. No old writer.
  v_result:=public.knowledge_capture(p_user,c,'legacy_unknown');
  if v_result->>'ok' is distinct from 'true' then return v_result; end if;
  select * into item from public.content_item where user_id=p_user and id=(v_result#>>'{canonical,content_item_id}')::uuid;
  select * into saved from public.saved_urls where user_id=p_user and id=item.saved_url_id;
  receipt_id:=(v_result#>>'{capture,receipt_id}')::uuid;
  candidate_id:=(v_result#>>'{canonical,candidate_revision_id}')::uuid;
  if not existed then
    -- Preserve client title as a display hint only. It does not upgrade body trust.
    update public.saved_urls set title=coalesce(nullif(supplied_title,''),title),external_id=ext->>'id',
      source_path=ext->>'source_path',source_name=ext->>'source_name',imported_at=(ext->>'imported_at')::timestamptz
      where user_id=p_user and id=saved.id returning * into saved;
    update public.content_item set title_norm=saved.title where user_id=p_user and id=item.id;
    update public.articles_queue set title=saved.title where user_id=p_user and canonical_item_id=item.id and status='waiting_for_body';
    insert into public.source_asset(user_id,content_item_id,kind,uri,byte_hash,metadata)
      values(p_user,item.id,case when c->>'type'='url' then 'url' else 'text' end,item.url_norm,c->>'body_hash',
        jsonb_build_object('origin_kind','legacy_unknown','capture_method','legacy-adapter','client_title',supplied_title,'external',ext)) on conflict do nothing;
  end if;
  if existed and strategy='overwrite' then
    update public.saved_urls set archived_at=null where user_id=p_user and id=saved.id;
    -- Even bodyless refresh invalidates fetches claimed before this request.
    -- Otherwise a stale leased fetch could satisfy a newly requested refresh.
    update public.content_item set row_version=row_version+1 where user_id=p_user and id=item.id returning * into item;
    -- Explicit overwrite requests refresh; immutable original and canonical ID
    -- remain intact. Reuse active work; never reopen a terminal job or lease.
    select id into refresh_job from public.knowledge_job where user_id=p_user and item_id=item.id and kind='extract'
      and state in ('ready','retry_wait') and payload->>'capture_epoch'=epoch::text order by created_at,id limit 1;
    if refresh_job is null then
      insert into public.knowledge_job(user_id,item_id,revision_id,kind,dedupe_key,payload)
        values(p_user,item.id,coalesce(candidate_id,item.current_revision_id),'extract','legacy-refresh:'||receipt_id::text,
          jsonb_build_object('receipt_id',receipt_id,'capture_epoch',epoch,'revision_id',item.current_revision_id,'candidate_revision_id',candidate_id)) returning id into refresh_job;
    end if;
    v_result:=v_result||jsonb_build_object('status','queued','overwrite',jsonb_build_object('applied',false,'state','refresh_queued',
      'next_attempt_at',(select next_run_at from public.knowledge_job where user_id=p_user and id=refresh_job)));
  end if;
  v_result:=v_result||jsonb_build_object('title',saved.title,'duplicate',null,
    'lifecycle',jsonb_build_object('corpus_state',coalesce(saved.corpus_state,'pending'),'action_state',coalesce(saved.action_state,'pending'),'review_status','pending'));
  v_result:=jsonb_set(v_result,'{canonical}',((v_result->'canonical')-'revision_id'-'candidate_revision_id')||jsonb_build_object(
    'canonical_key',null,'identity_signal',item.identity_signal,'source_asset_id',null,'saved_at',saved.created_at,'external_id',saved.external_id));
  v_result:=jsonb_set(v_result,'{materialization,status}',v_result->'status');
  -- Preserve the core receipt verbatim. Compatibility display fields are a
  -- response projection, not a rewrite of canonical capture/replay evidence.
  return v_result;
end $$;
revoke all on function public.knowledge_capture_legacy(uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.knowledge_capture_legacy(uuid,jsonb,jsonb) to service_role;
commit;
