-- Restores 20260921000000/20260924230000 materialization behaviour. Fails (and changes nothing) if a
-- grant longer than 24 hours exists: revoke/delete it first.
BEGIN;
create or replace function public.knowledge_materialization_snapshot(p_user uuid,p_epoch bigint,p_item uuid)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare i public.content_item; r public.knowledge_content_revision; epoch bigint; doc text; result jsonb; title text;
begin
  select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for share;
  if epoch is null or p_epoch is distinct from epoch then raise exception 'MATERIALIZATION_EPOCH_CHANGED' using errcode='P0002'; end if;
  select * into i from public.content_item where user_id=p_user and id=p_item and removed_at is null for share;
  if not found or i.identity_state<>'resolved' or i.canonical_path is null or i.canonical_id is null or i.first_seen_at is null then
    raise exception 'MATERIALIZATION_UNAVAILABLE' using errcode='P0002'; end if;
  select * into r from public.knowledge_content_revision where user_id=p_user and item_id=p_item and id=i.current_revision_id;
  if not found or r.body_hash is null or r.body_text is null or r.format is null or r.extractor_version<>'public-web-extractor-v1' or r.extraction_state<>'complete'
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
  title:=coalesce(nullif(r.source_metadata->>'original_title',''),i.title_norm,'Untitled');
  -- JSON string scalars are also valid YAML; quote every external value. Raw
  -- Markdown bytes stay unchanged below the frontmatter, including final LF.
  doc:=E'---\nmaterializer_version: "canonical-markdown-v1"\ncanonical_id: '||to_json(i.canonical_id::text)::text||
    E'\ncontent_item_id: '||to_json(i.id::text)::text||E'\nrevision_id: '||to_json(r.id::text)::text||
    E'\nbody_hash: '||to_json(r.body_hash)::text||E'\ncanonical_path: '||to_json(i.canonical_path)::text||
    E'\ntitle: '||to_json(title)::text||E'\nsource: '||coalesce(to_json(i.url_norm)::text,'null')||
    E'\nchannel: '||coalesce(to_json(i.channel)::text,'null')||E'\nsaved: '||to_json(to_char(i.first_seen_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text||
    E'\nextraction_state: '||to_json(r.extraction_state)::text||E'\nextractor_version: '||to_json(r.extractor_version)::text||
    E'\ncorpus_state: "pending"\n---\n\n'||
    case when r.extraction_state='partial' then E'> 正文尚不完整（partial）；此本地副本不代表全文验收。\n\n' else '' end||r.body_text;
  result:=jsonb_build_object('version','canonical-markdown-v1','user_id',p_user,'capture_epoch',epoch,
    'item_id',i.id,'canonical_id',i.canonical_id,'revision_id',r.id,'row_version',i.row_version,
    'canonical_path',i.canonical_path,'document_hash',encode(sha256(convert_to(doc,'UTF8')),'hex'),
    'markdown',doc,'extraction_state',r.extraction_state);
  return result||jsonb_build_object('snapshot_token',encode(sha256(convert_to((result-'markdown')::text,'UTF8')),'hex'));
end $$;

create or replace function public.knowledge_materialization_list(p_user uuid,p_epoch bigint,p_after uuid default null,p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path='' as $$
declare epoch bigint; result jsonb;
begin
  select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for share;
  if epoch is null or p_epoch is distinct from epoch then raise exception 'MATERIALIZATION_EPOCH_CHANGED' using errcode='P0002'; end if;
  select coalesce(jsonb_agg(id order by id),'[]') into result from (
    select i.id from public.content_item i join public.knowledge_content_revision r
      on r.user_id=i.user_id and r.item_id=i.id and r.id=i.current_revision_id
    where i.user_id=p_user and i.removed_at is null and i.identity_state='resolved' and i.canonical_path is not null
      and (p_after is null or i.id>p_after) and r.extractor_version='public-web-extractor-v1'
      and r.extraction_state='complete' and r.format in ('markdown','text')
    order by i.id limit least(100,greatest(1,coalesce(p_limit,25)))
  ) candidates;
  return result;
end $$;

create or replace function public.knowledge_materialization_device_access(p_token_hash text,p_operation text,p_params jsonb)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare g pa_materializer_private.device_grant; keys text[]; expected text[];
begin
 select * into g from pa_materializer_private.device_grant where token_hash=p_token_hash for share;
 if not found or g.revoked_at is not null or g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp() then
  raise exception 'MATERIALIZATION_GRANT_INACTIVE' using errcode='42501';
 end if;
 if jsonb_typeof(p_params) is distinct from 'object' then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
 select array_agg(k order by k) into keys from jsonb_object_keys(p_params) k;
 case p_operation
 when 'list' then expected:=array['p_after','p_epoch','p_limit','p_user'];
 when 'snapshot' then expected:=array['p_epoch','p_item','p_user'];
 when 'ack' then expected:=array['p_device','p_document_hash','p_epoch','p_item','p_snapshot_token','p_user'];
 else raise exception 'MATERIALIZATION_INPUT_INVALID'; end case;
 if keys is distinct from expected then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
 if (p_params->>'p_user')::uuid is distinct from g.user_id or (p_params->>'p_epoch')::bigint is distinct from g.capture_epoch
   or (p_operation='ack' and (p_params->>'p_device')::uuid is distinct from g.device_id) then
  raise exception 'MATERIALIZATION_SCOPE_MISMATCH' using errcode='42501';
 end if;
 case p_operation
 when 'list' then
  if jsonb_typeof(p_params->'p_limit') is distinct from 'number' or (p_params->>'p_limit')::integer not between 1 and 25 then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
  return public.knowledge_materialization_list(g.user_id,g.capture_epoch,(p_params->>'p_after')::uuid,(p_params->>'p_limit')::integer);
 when 'snapshot' then
  return public.knowledge_materialization_snapshot(g.user_id,g.capture_epoch,(p_params->>'p_item')::uuid);
 when 'ack' then
  return public.knowledge_materialization_ack(g.user_id,g.capture_epoch,g.device_id,(p_params->>'p_item')::uuid,p_params->>'p_snapshot_token',p_params->>'p_document_hash');
 end case;
end $$;

DROP FUNCTION IF EXISTS public.knowledge_materialization_list_pending(uuid,bigint,uuid,uuid,integer);
DROP FUNCTION IF EXISTS public.knowledge_materialization_eligible(uuid,public.content_item,public.knowledge_content_revision);
ALTER TABLE pa_materializer_private.device_grant DROP CONSTRAINT IF EXISTS device_grant_window_check;
ALTER TABLE pa_materializer_private.device_grant ADD CONSTRAINT device_grant_check
  CHECK (expires_at>not_before AND expires_at<=not_before+interval '24 hours');
REVOKE ALL ON FUNCTION public.knowledge_materialization_device_access(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_materialization_device_access(text,text,jsonb) TO service_role;
COMMIT;
