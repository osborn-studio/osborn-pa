-- canonical-markdown-v2 (knowledge loop item 3, 2026-10-07). Additive frontmatter for llm-wiki / curator
-- readers (type, source_ref, source_url, source_type, saved_url_id, saved_at, created, controlled tags),
-- rendered deterministically from the item row, its current revision and that revision's metadata.
-- Already-acknowledged v1 documents migrate in place: snapshot exposes the v1 hash of the same
-- revision (replaces_document_hash), ACK upgrades a v1 projection under an exact fence permit, and the
-- receipt records the renderer version so the per-device pending scan re-lists v1 items once.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.knowledge_materialization_list_pending(uuid,bigint,uuid,uuid,integer)') IS NULL
    OR to_regprocedure('public.knowledge_materialization_eligible(uuid,public.content_item,public.knowledge_content_revision)') IS NULL THEN
    RAISE EXCEPTION 'MATERIALIZATION_SCHEMA_REQUIRED';
  END IF;
END $$;

ALTER TABLE public.knowledge_materialization_receipt
  ADD COLUMN IF NOT EXISTS materializer_version text NOT NULL DEFAULT 'canonical-markdown-v1'
  CHECK (materializer_version IN ('canonical-markdown-v1','canonical-markdown-v2'));

-- Deterministic renderers: the document is a pure function of the item row (bounded by row_version),
-- its current revision and that revision's immutable source_metadata. saved_urls is never read
-- (its lifecycle columns change without a row_version bump).
create or replace function public.knowledge_materialization_render(p_user uuid,i public.content_item,r public.knowledge_content_revision,p_version text)
returns text language plpgsql stable security definer set search_path='' set timezone='UTC' as $f$
declare title text; v_type text; v_source_type text; v_saved_url_id text;
begin
  title:=coalesce(nullif(r.source_metadata->>'original_title',''),i.title_norm,'Untitled');
  if p_version='canonical-markdown-v1' then
    return E'---\nmaterializer_version: "canonical-markdown-v1"\ncanonical_id: '||to_json(i.canonical_id::text)::text||
    E'\ncontent_item_id: '||to_json(i.id::text)::text||E'\nrevision_id: '||to_json(r.id::text)::text||
    E'\nbody_hash: '||to_json(r.body_hash)::text||E'\ncanonical_path: '||to_json(i.canonical_path)::text||
    E'\ntitle: '||to_json(title)::text||E'\nsource: '||coalesce(to_json(i.url_norm)::text,'null')||
    E'\nchannel: '||coalesce(to_json(i.channel)::text,'null')||E'\nsaved: '||to_json(to_char(i.first_seen_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text||
    E'\nextraction_state: '||to_json(r.extraction_state)::text||E'\nextractor_version: '||to_json(r.extractor_version)::text||
    E'\ncorpus_state: "pending"\n---\n\n'||
    case when r.extractor_version='capture-unverified-v1' then E'> 正文来自导入或剪藏，尚未经 PA 核实；以 PA 为准。\n\n'
      when r.extraction_state='partial' then E'> 正文尚不完整（partial）；此本地副本不代表全文验收。\n\n' else '' end||r.body_text;
  elsif p_version='canonical-markdown-v2' then
    v_source_type:=nullif(r.source_metadata->>'legacy_source_type','');
    v_type:=case when v_source_type='note_clip' or i.url_norm is null then 'note-clip' else 'knowledge-item' end;
    v_saved_url_id:=case when (r.source_metadata->>'legacy_saved_url_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then r.source_metadata->>'legacy_saved_url_id' end;
    return E'---\nmaterializer_version: "canonical-markdown-v2"\ntype: '||to_json(v_type)::text||
    E'\ntitle: '||to_json(title)::text||E'\ncanonical_id: '||to_json(i.canonical_id::text)::text||
    E'\ncontent_item_id: '||to_json(i.id::text)::text||E'\nrevision_id: '||to_json(r.id::text)::text||
    E'\nbody_hash: '||to_json(r.body_hash)::text||E'\ncanonical_path: '||to_json(i.canonical_path)::text||
    E'\nsource_ref: '||to_json(i.canonical_id::text||'@'||r.id::text)::text||
    E'\nsource: '||coalesce(to_json(i.url_norm)::text,'null')||
    case when i.url_norm ~ '^https?://' then E'\nsource_url: '||to_json(i.url_norm)::text else '' end||
    E'\nchannel: '||coalesce(to_json(i.channel)::text,'null')||
    case when v_source_type is not null then E'\nsource_type: '||to_json(v_source_type)::text else '' end||
    case when v_saved_url_id is not null then E'\nsaved_url_id: '||to_json(v_saved_url_id)::text else '' end||
    E'\nsaved: '||to_json(to_char(i.first_seen_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text||
    E'\nsaved_at: '||to_json(to_char(date_trunc('milliseconds',i.first_seen_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text||
    E'\ncreated: '||to_json(to_char(i.first_seen_at at time zone 'Asia/Shanghai','YYYY-MM-DD'))::text||
    E'\ntags: '||(case when i.channel is null or i.channel='' then '[]'::jsonb else jsonb_build_array('source/'||i.channel) end)::text||
    E'\nextraction_state: '||to_json(r.extraction_state)::text||E'\nextractor_version: '||to_json(r.extractor_version)::text||
    E'\ncorpus_state: "pending"\n---\n\n'||
    case when r.extractor_version='capture-unverified-v1' then E'> 正文来自导入或剪藏，尚未经 PA 核实；以 PA 为准。\n\n'
      when r.extraction_state='partial' then E'> 正文尚不完整（partial）；此本地副本不代表全文验收。\n\n' else '' end||r.body_text;
  end if;
  raise exception 'MATERIALIZATION_RENDERER_UNKNOWN';
end $f$;

create or replace function public.knowledge_materialization_snapshot(p_user uuid,p_epoch bigint,p_item uuid)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare i public.content_item; r public.knowledge_content_revision; epoch bigint; doc text; result jsonb;
begin
  select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for share;
  if epoch is null or p_epoch is distinct from epoch then raise exception 'MATERIALIZATION_EPOCH_CHANGED' using errcode='P0002'; end if;
  select * into i from public.content_item where user_id=p_user and id=p_item and removed_at is null for share;
  if not found or i.identity_state<>'resolved' or i.canonical_path is null or i.canonical_id is null or i.first_seen_at is null then
    raise exception 'MATERIALIZATION_UNAVAILABLE' using errcode='P0002'; end if;
  select * into r from public.knowledge_content_revision where user_id=p_user and item_id=p_item and id=i.current_revision_id;
  if not found or r.body_hash is null or r.body_text is null or r.format is null
    or not public.knowledge_materialization_eligible(p_user,i,r)
    or r.format not in ('markdown','text') or octet_length(r.body_text)>2097152 or btrim(r.body_text)=''
    or r.body_hash<>encode(sha256(convert_to(r.body_text,'UTF8')),'hex') then
    raise exception 'MATERIALIZATION_UNAVAILABLE' using errcode='P0002'; end if;
  -- Match conservative local filesystem rules; never silently change a path.
  if i.canonical_path<>normalize(i.canonical_path,NFC) or octet_length(i.canonical_path)>1024
    or i.canonical_path !~ '\.md$' or i.canonical_path ~ '(^/|//|(^|/)\.|[[:cntrl:]:\\])'
    or i.canonical_path ~ '(^|/)[^/]*[ .](/|$)'
    or exists(select 1 from unnest(string_to_array(i.canonical_path,'/')) part where octet_length(part)>240)
    or exists(select 1 from public.content_item other where other.user_id=p_user and other.id<>p_item
      and lower(normalize(other.canonical_path,NFC))=lower(i.canonical_path)) then
    raise exception 'MATERIALIZATION_PATH_CONFLICT' using errcode='P0002'; end if;
  if exists(select 1 from public.articles_queue q where q.user_id=p_user
      and (q.canonical_item_id=p_item or (case when q.folder='.' then q.filename else q.folder||'/'||q.filename end)=i.canonical_path)
      and (q.status is null or q.status not in ('waiting_for_body','synced'))) then
    raise exception 'MATERIALIZATION_LEGACY_WRITER_ACTIVE' using errcode='P0002'; end if;
  doc:=public.knowledge_materialization_render(p_user,i,r,'canonical-markdown-v2');
  -- replaces_document_hash: the deterministic v1 document of this same item/revision, the only bytes a
  -- consumer may replace with this document (format migration; never a body change).
  result:=jsonb_build_object('version','canonical-markdown-v2','user_id',p_user,'capture_epoch',epoch,
    'item_id',i.id,'canonical_id',i.canonical_id,'revision_id',r.id,'row_version',i.row_version,
    'canonical_path',i.canonical_path,'document_hash',encode(sha256(convert_to(doc,'UTF8')),'hex'),
    'replaces_document_hash',encode(sha256(convert_to(public.knowledge_materialization_render(p_user,i,r,'canonical-markdown-v1'),'UTF8')),'hex'),
    'markdown',doc,'extraction_state',r.extraction_state);
  return result||jsonb_build_object('snapshot_token',encode(sha256(convert_to((result-'markdown')::text,'UTF8')),'hex'));
end $$;

create or replace function public.knowledge_materialization_list_pending(p_user uuid,p_epoch bigint,p_device uuid,p_after uuid default null,p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path='' as $$
declare epoch bigint; result jsonb;
begin
  if p_device is null then raise exception 'MATERIALIZATION_DEVICE_REQUIRED' using errcode='22023'; end if;
  select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for share;
  if epoch is null or p_epoch is distinct from epoch then raise exception 'MATERIALIZATION_EPOCH_CHANGED' using errcode='P0002'; end if;
  select coalesce(jsonb_agg(id order by id),'[]') into result from (
    select i.id from public.content_item i join public.knowledge_content_revision r
      on r.user_id=i.user_id and r.item_id=i.id and r.id=i.current_revision_id
    where i.user_id=p_user and i.removed_at is null and i.identity_state='resolved' and i.canonical_path is not null
      and (p_after is null or i.id>p_after) and public.knowledge_materialization_eligible(p_user,i,r)
      and r.format in ('markdown','text')
      -- Not yet acknowledged by this device at the current revision/version/path/epoch.
      and not exists(select 1 from public.knowledge_materialization_receipt m where m.user_id=p_user and m.device_id=p_device
        and m.item_id=i.id and m.revision_id=i.current_revision_id and m.row_version=i.row_version
        and m.canonical_path=i.canonical_path and m.capture_epoch=p_epoch
        and m.materializer_version='canonical-markdown-v2')
    order by i.id limit least(100,greatest(1,coalesce(p_limit,25)))
  ) candidates;
  return result;
end $$;


create or replace function public.knowledge_materialization_ack(p_user uuid,p_epoch bigint,p_device uuid,p_item uuid,p_snapshot_token text,p_document_hash text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  v_fence_permit uuid; v_fence_row uuid; s jsonb; i public.content_item; r public.knowledge_content_revision; queue_id uuid; q public.articles_queue;
begin
  if p_device is null then raise exception 'MATERIALIZATION_DEVICE_REQUIRED' using errcode='22023'; end if;
  s:=public.knowledge_materialization_snapshot(p_user,p_epoch,p_item);
  if p_snapshot_token is distinct from s->>'snapshot_token' or p_document_hash is distinct from s->>'document_hash' then
    raise exception 'MATERIALIZATION_SNAPSHOT_CHANGED' using errcode='P0002'; end if;
  select * into strict i from public.content_item where user_id=p_user and id=p_item;
  -- New synced rows cannot be consumed by the legacy pending-only writer.
  -- Existing unverified queue history and all capture receipts remain intact.
  v_fence_permit:=knowledge_fence_private.permit(p_user,'articles_queue','INSERT',null,jsonb_build_object('user_id',p_user,'title',coalesce(i.title_norm,'Untitled'),'content',s->>'markdown','folder',case when strpos(i.canonical_path,'/')=0 then '.' else regexp_replace(i.canonical_path,'/[^/]+$','') end,'filename',regexp_replace(i.canonical_path,'^.*/',''),'source_url',i.url_norm,'status','synced','tags','[]'::jsonb,'input_type','article','channel',coalesce(i.channel,'web'),'canonical_item_id',i.id,'canonical_revision_id',i.current_revision_id,'canonical_row_version',i.row_version,'available_after',now(),'synced_at',now()));
    insert into public.articles_queue(user_id,title,content,folder,filename,source_url,status,tags,input_type,channel,
    canonical_item_id,canonical_revision_id,canonical_row_version,available_after,synced_at)
    values(p_user,coalesce(i.title_norm,'Untitled'),s->>'markdown',
      case when strpos(i.canonical_path,'/')=0 then '.' else regexp_replace(i.canonical_path,'/[^/]+$','') end,
      regexp_replace(i.canonical_path,'^.*/',''),i.url_norm,'synced','{}','article',coalesce(i.channel,'web'),
      i.id,i.current_revision_id,i.row_version,now(),now())
    on conflict(user_id,canonical_item_id,canonical_row_version) where canonical_item_id is not null do nothing
    returning id into queue_id;
    perform knowledge_fence_private.finish(v_fence_permit);
  if queue_id is null then
    select * into q from public.articles_queue where user_id=p_user and canonical_item_id=p_item and canonical_row_version=i.row_version for update;
    if q.canonical_revision_id is distinct from i.current_revision_id or q.status is distinct from 'synced' then
      raise exception 'MATERIALIZATION_QUEUE_CONFLICT' using errcode='P0002'; end if;
    if q.content is distinct from s->>'markdown' then
      -- Format migration only: the projection must be exactly the v1 rendering of this item/revision.
      select * into strict r from public.knowledge_content_revision where user_id=p_user and item_id=p_item and id=i.current_revision_id;
      if q.content is distinct from public.knowledge_materialization_render(p_user,i,r,'canonical-markdown-v1') then
        raise exception 'MATERIALIZATION_QUEUE_CONFLICT' using errcode='P0002'; end if;
      v_fence_row:=knowledge_fence_private.permit(p_user,'articles_queue','UPDATE',q.id,jsonb_build_object('content',s->>'markdown','synced_at',now()));
      update public.articles_queue set content=s->>'markdown',synced_at=now() where id=q.id;
      perform knowledge_fence_private.finish(v_fence_row);
    end if;
    queue_id:=q.id;
  end if;
  insert into public.knowledge_materialization_receipt(user_id,device_id,item_id,revision_id,capture_epoch,row_version,canonical_path,snapshot_token,document_hash,materializer_version)
    values(p_user,p_device,p_item,i.current_revision_id,p_epoch,i.row_version,i.canonical_path,p_snapshot_token,p_document_hash,s->>'version')
    on conflict(user_id,device_id,item_id) do update set revision_id=excluded.revision_id,capture_epoch=excluded.capture_epoch,
      row_version=excluded.row_version,canonical_path=excluded.canonical_path,snapshot_token=excluded.snapshot_token,
      document_hash=excluded.document_hash,materializer_version=excluded.materializer_version,verified_at=now();
  return jsonb_build_object('status','verified_at_ack','queue_id',queue_id,'device_id',p_device,'revision_id',i.current_revision_id);
end $$;
REVOKE ALL ON FUNCTION public.knowledge_materialization_render(uuid,public.content_item,public.knowledge_content_revision,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.knowledge_materialization_snapshot(uuid,bigint,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.knowledge_materialization_list_pending(uuid,bigint,uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.knowledge_materialization_ack(uuid,bigint,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_materialization_snapshot(uuid,bigint,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_materialization_list_pending(uuid,bigint,uuid,uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_materialization_ack(uuid,bigint,uuid,uuid,text,text) TO service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA knowledge_fence_private FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
