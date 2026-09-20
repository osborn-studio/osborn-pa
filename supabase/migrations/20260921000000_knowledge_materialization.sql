-- Dedicated canonical materializer contract. Does not expose rows as pending
-- to legacy consumers, enable a worker, rewrite saved_urls, or touch vault files.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $$ begin
  if to_regprocedure('public.knowledge_extract_job_complete(uuid,uuid,jsonb)') is null
    or not exists(select 1 from pg_catalog.pg_index x where x.indrelid='public.articles_queue'::regclass
      and x.indisunique and x.indisvalid and x.indexprs is null and x.indnkeyatts=3
      and pg_catalog.pg_get_expr(x.indpred,x.indrelid)='(canonical_item_id IS NOT NULL)'
      and (select array_agg(a.attname order by a.attname) from unnest(x.indkey::smallint[]) k
        join pg_catalog.pg_attribute a on a.attrelid=x.indrelid and a.attnum=k)=array['canonical_item_id','canonical_row_version','user_id']::name[])
    or not exists(select 1 from pg_catalog.pg_attribute where attrelid='public.articles_queue'::regclass
      and attname='synced_at' and atttypid='timestamptz'::regtype and not attisdropped)
  then raise exception 'MATERIALIZATION_SCHEMA_REQUIRED'; end if;
end $$;
create table if not exists public.knowledge_materialization_receipt (
  user_id uuid not null, device_id uuid not null, item_id uuid not null,
  revision_id uuid not null, capture_epoch bigint not null, row_version bigint not null,
  canonical_path text not null, snapshot_token text not null, document_hash text not null,
  verified_at timestamptz not null default now(),
  primary key(user_id,device_id,item_id),
  foreign key(user_id,item_id,revision_id) references public.knowledge_content_revision(user_id,item_id,id) on delete cascade
);
alter table public.knowledge_materialization_receipt enable row level security;
revoke all on public.knowledge_materialization_receipt from public,anon,authenticated,service_role;

-- Serializes with account revocation and current-pointer/path changes. Returning
-- a snapshot is NOT a claim that the filesystem still has it or that it is full.
create or replace function public.knowledge_materialization_snapshot(p_user uuid,p_epoch bigint,p_item uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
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

-- Bounded keyset scan includes previously acknowledged items so the local
-- consumer can detect deletions/edits instead of trusting an old receipt.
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

create or replace function public.knowledge_materialization_ack(p_user uuid,p_epoch bigint,p_device uuid,p_item uuid,p_snapshot_token text,p_document_hash text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s jsonb; i public.content_item; queue_id uuid; q public.articles_queue;
begin
  if p_device is null then raise exception 'MATERIALIZATION_DEVICE_REQUIRED' using errcode='22023'; end if;
  s:=public.knowledge_materialization_snapshot(p_user,p_epoch,p_item);
  if p_snapshot_token is distinct from s->>'snapshot_token' or p_document_hash is distinct from s->>'document_hash' then
    raise exception 'MATERIALIZATION_SNAPSHOT_CHANGED' using errcode='P0002'; end if;
  select * into strict i from public.content_item where user_id=p_user and id=p_item;
  -- New synced rows cannot be consumed by the legacy pending-only writer.
  -- Existing unverified queue history and all capture receipts remain intact.
  insert into public.articles_queue(user_id,title,content,folder,filename,source_url,status,tags,input_type,channel,
    canonical_item_id,canonical_revision_id,canonical_row_version,available_after,synced_at)
    values(p_user,coalesce(i.title_norm,'Untitled'),s->>'markdown',
      case when strpos(i.canonical_path,'/')=0 then '.' else regexp_replace(i.canonical_path,'/[^/]+$','') end,
      regexp_replace(i.canonical_path,'^.*/',''),i.url_norm,'synced','{}','article',coalesce(i.channel,'web'),
      i.id,i.current_revision_id,i.row_version,now(),now())
    on conflict(user_id,canonical_item_id,canonical_row_version) where canonical_item_id is not null do nothing
    returning id into queue_id;
  if queue_id is null then
    select * into q from public.articles_queue where user_id=p_user and canonical_item_id=p_item and canonical_row_version=i.row_version for update;
    if q.canonical_revision_id is distinct from i.current_revision_id or q.status<>'synced' or q.content is distinct from s->>'markdown' then
      raise exception 'MATERIALIZATION_QUEUE_CONFLICT' using errcode='P0002'; end if;
    queue_id:=q.id;
  end if;
  insert into public.knowledge_materialization_receipt(user_id,device_id,item_id,revision_id,capture_epoch,row_version,canonical_path,snapshot_token,document_hash)
    values(p_user,p_device,p_item,i.current_revision_id,p_epoch,i.row_version,i.canonical_path,p_snapshot_token,p_document_hash)
    on conflict(user_id,device_id,item_id) do update set revision_id=excluded.revision_id,capture_epoch=excluded.capture_epoch,
      row_version=excluded.row_version,canonical_path=excluded.canonical_path,snapshot_token=excluded.snapshot_token,
      document_hash=excluded.document_hash,verified_at=now();
  return jsonb_build_object('status','verified_at_ack','queue_id',queue_id,'device_id',p_device,'revision_id',i.current_revision_id);
end $$;

revoke all on function public.knowledge_materialization_snapshot(uuid,bigint,uuid),
 public.knowledge_materialization_list(uuid,bigint,uuid,integer),
 public.knowledge_materialization_ack(uuid,bigint,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.knowledge_materialization_snapshot(uuid,bigint,uuid),
 public.knowledge_materialization_list(uuid,bigint,uuid,integer),
 public.knowledge_materialization_ack(uuid,bigint,uuid,uuid,text,text) to service_role;
commit;
