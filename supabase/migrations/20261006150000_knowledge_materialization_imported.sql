-- Canonical materialization of imported bodies + long-lived device grants (knowledge loop item 2,
-- phase 1, 2026-10-06). Owner decision: unverified import/capture bodies are materialized too (labelled
-- in the document), into a fresh dedicated folder, by a scheduled local consumer.
-- * snapshot/list accept 'capture-unverified-v1'/partial bodies (see knowledge_materialization_eligible);
--   public-web documents render byte-for-byte as before; ack is unchanged.
-- * knowledge_materialization_list_pending: eligible items this device has not acknowledged at the current
--   revision/row version/path/epoch (the hourly incremental scan; list stays the full audit).
-- * device grants may last up to 90 days (operator-enrolled, revocable); list/list_pending return <=100.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.knowledge_materialization_ack(uuid,bigint,uuid,uuid,text,text)') IS NULL
    OR to_regprocedure('public.knowledge_materialization_device_access(text,text,jsonb)') IS NULL
    OR to_regclass('pa_materializer_private.device_grant') IS NULL THEN
    RAISE EXCEPTION 'MATERIALIZATION_SCHEMA_REQUIRED';
  END IF;
END $$;

-- One eligibility rule for list, list_pending and snapshot (and therefore ack):
-- * a complete public-web extraction (unchanged), or
-- * an unverified import/capture body ('capture-unverified-v1', partial), provided the item has no
--   articles_queue row at its current row version other than this revision's own synced projection.
--   A same-version waiting_for_body row is never promoted (ACK would refuse it), so such items wait
--   for queue reconciliation instead of leaving an unacknowledged local file.
create or replace function public.knowledge_materialization_eligible(p_user uuid,i public.content_item,r public.knowledge_content_revision)
returns boolean language sql stable security definer set search_path='' as $f$
  select (r.extractor_version='public-web-extractor-v1' and r.extraction_state='complete')
    or (r.extractor_version='capture-unverified-v1' and r.extraction_state='partial'
      and not exists(select 1 from public.articles_queue q where q.user_id=p_user and q.canonical_item_id=i.id
        and q.canonical_row_version=i.row_version
        and (q.status is distinct from 'synced' or q.canonical_revision_id is distinct from i.current_revision_id)))
$f$;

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
    case when r.extractor_version='capture-unverified-v1' then E'> 正文来自导入或剪藏，尚未经 PA 核实；以 PA 为准。\n\n'
      when r.extraction_state='partial' then E'> 正文尚不完整（partial）；此本地副本不代表全文验收。\n\n' else '' end||r.body_text;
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
      and (p_after is null or i.id>p_after) and public.knowledge_materialization_eligible(p_user,i,r)
      and r.format in ('markdown','text')
    order by i.id limit least(100,greatest(1,coalesce(p_limit,25)))
  ) candidates;
  return result;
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
        and m.canonical_path=i.canonical_path and m.capture_epoch=p_epoch)
    order by i.id limit least(100,greatest(1,coalesce(p_limit,25)))
  ) candidates;
  return result;
end $$;

-- Operator-enrolled grants may now last up to 90 days (still revocable at any time).
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='pa_materializer_private.device_grant'::regclass AND contype='c'
    AND pg_get_constraintdef(oid) LIKE '%expires_at%not_before%' LOOP
    EXECUTE format('ALTER TABLE pa_materializer_private.device_grant DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE pa_materializer_private.device_grant ADD CONSTRAINT device_grant_window_check
  CHECK (expires_at>not_before AND expires_at<=not_before+interval '90 days');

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
 when 'list_pending' then expected:=array['p_after','p_device','p_epoch','p_limit','p_user'];
 when 'snapshot' then expected:=array['p_epoch','p_item','p_user'];
 when 'ack' then expected:=array['p_device','p_document_hash','p_epoch','p_item','p_snapshot_token','p_user'];
 else raise exception 'MATERIALIZATION_INPUT_INVALID'; end case;
 if keys is distinct from expected then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
 if (p_params->>'p_user')::uuid is distinct from g.user_id or (p_params->>'p_epoch')::bigint is distinct from g.capture_epoch
   or (p_operation in ('ack','list_pending') and (p_params->>'p_device')::uuid is distinct from g.device_id) then
  raise exception 'MATERIALIZATION_SCOPE_MISMATCH' using errcode='42501';
 end if;
 case p_operation
 when 'list' then
  if jsonb_typeof(p_params->'p_limit') is distinct from 'number' or (p_params->>'p_limit')::integer not between 1 and 100 then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
  return public.knowledge_materialization_list(g.user_id,g.capture_epoch,(p_params->>'p_after')::uuid,(p_params->>'p_limit')::integer);
 when 'list_pending' then
  if jsonb_typeof(p_params->'p_limit') is distinct from 'number' or (p_params->>'p_limit')::integer not between 1 and 100 then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
  return public.knowledge_materialization_list_pending(g.user_id,g.capture_epoch,g.device_id,(p_params->>'p_after')::uuid,(p_params->>'p_limit')::integer);
 when 'snapshot' then
  return public.knowledge_materialization_snapshot(g.user_id,g.capture_epoch,(p_params->>'p_item')::uuid);
 when 'ack' then
  return public.knowledge_materialization_ack(g.user_id,g.capture_epoch,g.device_id,(p_params->>'p_item')::uuid,p_params->>'p_snapshot_token',p_params->>'p_document_hash');
 end case;
end $$;

REVOKE ALL ON FUNCTION public.knowledge_materialization_eligible(uuid,public.content_item,public.knowledge_content_revision) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.knowledge_materialization_snapshot(uuid,bigint,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.knowledge_materialization_list(uuid,bigint,uuid,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.knowledge_materialization_list_pending(uuid,bigint,uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.knowledge_materialization_device_access(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_materialization_snapshot(uuid,bigint,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_materialization_list(uuid,bigint,uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_materialization_list_pending(uuid,bigint,uuid,uuid,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_materialization_device_access(text,text,jsonb) TO service_role;
COMMIT;
