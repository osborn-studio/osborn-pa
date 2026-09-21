-- Legacy status is opening/visibility, never canonical completion or collection.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
-- Require the existing timeline contract; never create a substitute or fail soft.
do $$ begin
  if to_regclass('public.activity_events') is null then
    raise exception 'READER_ACTIVITY_SCHEMA_REQUIRED';
  end if;
  perform user_id,event_type,entity_type,entity_id,source_channel,occurred_at,metadata
    from public.activity_events limit 0;
end $$;

alter table public.knowledge_reader_state
  add column if not exists read_at timestamptz,
  add column if not exists starred_at timestamptz,
  add column if not exists archived_at timestamptz,
  add column if not exists legacy_status_initialized_at timestamptz,
  add column if not exists legacy_status_saved_id uuid,
  add column if not exists legacy_status_baseline_hash text,
  add column if not exists legacy_status_projection_hash text;
-- Baseline = full legacy row at initialization; projection = last accepted row.
-- Both are historical evidence, separate from knowledge_legacy_import.source_hash.
-- Drift gating checks only this command's owned status tuple: digest/title/body
-- enrichment is not a status conflict and must never be overwritten by it.
-- knowledge_reader_command's explicit UPDATE column list preserves these fields
-- and shares the item lock. Status-only changes preserve canonical row_version
-- so a legacy auto-open cannot invalidate explicit progress/completion CAS.
create table if not exists public.knowledge_legacy_reader_receipt (
  user_id uuid not null, event_uuid uuid not null, saved_url_id uuid not null,
  item_id uuid not null, status text not null check(status in ('read','unread','archive','unarchive','star','unstar')),
  result jsonb not null, created_at timestamptz not null default now(),
  primary key(user_id,event_uuid),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete cascade
);
create index if not exists knowledge_legacy_reader_receipt_item on public.knowledge_legacy_reader_receipt(user_id,item_id);
alter table public.knowledge_legacy_reader_receipt enable row level security;
revoke all on public.knowledge_legacy_reader_receipt from public,anon,authenticated,service_role;

create or replace function public.knowledge_legacy_reader_status(p_user uuid,p_saved uuid,p_event uuid,p_status text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='5s' as $$
declare
  s public.saved_urls; i public.content_item; r public.knowledge_reader_state;
  prior public.knowledge_legacy_reader_receipt; mapped uuid; imported uuid; mapping_count bigint; fingerprint text;
  changed boolean:=false; permit_id uuid; result jsonb; event_type text;
begin
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'READER_READ_COMMITTED_REQUIRED' using errcode='0A000'; end if;
  if p_user is null or p_saved is null or p_event is null or p_status is null
    or p_status not in ('read','unread','archive','unarchive','star','unstar') then
    raise exception 'INVALID_READER_STATUS' using errcode='22023'; end if;
  -- Import or capture must already have provisioned the account. Serialize even different
  -- items reusing the same request UUID before looking up a receipt.
  perform 1 from public.knowledge_capture_account where user_id=p_user for update;
  if not found then raise exception 'READER_NOT_FOUND' using errcode='P0002'; end if;
  select * into prior from public.knowledge_legacy_reader_receipt where user_id=p_user and event_uuid=p_event;
  if found and (prior.saved_url_id<>p_saved or prior.status<>p_status) then
    raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001'; end if;
  select * into s from public.saved_urls where user_id=p_user and id=p_saved for update;
  if not found then raise exception 'READER_NOT_FOUND' using errcode='P0002'; end if;
  -- Canonical capture creates content_item.saved_url_id without an import row.
  -- Resolve the canonical relation for both new captures and imported history.
  select count(*),min(id::text)::uuid into mapping_count,mapped from public.content_item
    where user_id=p_user and saved_url_id=p_saved and removed_at is null;
  if mapping_count=0 then raise exception 'CANONICAL_IMPORT_REQUIRED' using errcode='P0001'; end if;
  if mapping_count<>1 then raise exception 'READER_MAPPING_CONFLICT' using errcode='P0001'; end if;
  select item_id into imported from public.knowledge_legacy_import where user_id=p_user and saved_url_id=p_saved;
  if found and imported is distinct from mapped then raise exception 'READER_MAPPING_CONFLICT' using errcode='P0001'; end if;
  select * into i from public.content_item where user_id=p_user and id=mapped and saved_url_id=p_saved and removed_at is null for update;
  if not found then raise exception 'READER_NOT_FOUND' using errcode='P0002'; end if;
  if prior.event_uuid is not null then return prior.result; end if;

  perform a.user_id,a.event_type,a.entity_type,a.entity_id,a.source_channel,a.occurred_at,a.metadata from public.activity_events a limit 0;
  fingerprint:=encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex');
  select * into r from public.knowledge_reader_state where user_id=p_user and item_id=i.id;
  if r.legacy_status_initialized_at is null then
    insert into public.knowledge_reader_state(user_id,item_id,row_version,read_at,starred_at,archived_at,
      legacy_status_initialized_at,legacy_status_saved_id,legacy_status_baseline_hash,legacy_status_projection_hash)
    values(p_user,i.id,0,s.read_at,s.starred_at,s.archived_at,now(),s.id,fingerprint,fingerprint)
    on conflict(user_id,item_id) do update set
      read_at=excluded.read_at,starred_at=excluded.starred_at,archived_at=excluded.archived_at,
      legacy_status_initialized_at=excluded.legacy_status_initialized_at,legacy_status_saved_id=excluded.legacy_status_saved_id,
      legacy_status_baseline_hash=excluded.legacy_status_baseline_hash,legacy_status_projection_hash=excluded.legacy_status_projection_hash
    returning * into r;
  elsif r.legacy_status_saved_id is distinct from s.id
    or r.read_at is distinct from s.read_at or r.starred_at is distinct from s.starred_at or r.archived_at is distinct from s.archived_at then
    raise exception 'LEGACY_READER_DRIFT' using errcode='P0001';
  end if;

  case p_status
    when 'read' then changed:=r.read_at is null; if changed then r.read_at:=now(); end if; event_type:='knowledge.read';
    when 'unread' then changed:=r.read_at is not null; r.read_at:=null; event_type:='knowledge.unread';
    when 'star' then changed:=r.starred_at is null; if changed then r.starred_at:=now(); end if; event_type:='knowledge.starred';
    when 'unstar' then changed:=r.starred_at is not null; r.starred_at:=null; event_type:='knowledge.unstarred';
    when 'archive' then changed:=r.archived_at is null or r.read_at is null;
      if changed then r.archived_at:=coalesce(r.archived_at,now()); r.read_at:=coalesce(r.read_at,now()); end if; event_type:='knowledge.archived';
    when 'unarchive' then changed:=r.archived_at is not null; r.archived_at:=null; event_type:='knowledge.unarchived';
  end case;
  if changed then
    permit_id:=knowledge_fence_private.permit(p_user,'saved_urls','UPDATE',s.id,
      jsonb_build_object('read_at',r.read_at,'starred_at',r.starred_at,'archived_at',r.archived_at));
    update public.saved_urls set read_at=r.read_at,starred_at=r.starred_at,archived_at=r.archived_at
      where user_id=p_user and id=s.id returning * into s;
    perform knowledge_fence_private.finish(permit_id);
    update public.knowledge_reader_state set read_at=r.read_at,starred_at=r.starred_at,archived_at=r.archived_at,
      legacy_status_projection_hash=encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex')
      where user_id=p_user and item_id=i.id returning * into r;
    insert into public.activity_events(user_id,event_type,entity_type,entity_id,source_channel,metadata)
      values(p_user,event_type,'knowledge',s.id::text,s.channel,jsonb_build_object('event_uuid',p_event,'item_id',i.id));
  end if;
  result:=jsonb_build_object('ok',true,'id',s.id,'status',p_status,'event_uuid',p_event,'changed',changed,
    'canonical',jsonb_build_object('content_item_id',i.id,'canonical_id',i.canonical_id,'canonical_path',i.canonical_path),
    'reader_state',to_jsonb(r));
  insert into public.knowledge_legacy_reader_receipt(user_id,event_uuid,saved_url_id,item_id,status,result)
    values(p_user,p_event,s.id,i.id,p_status,result);
  return result;
end $$;
revoke all on function public.knowledge_legacy_reader_status(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.knowledge_legacy_reader_status(uuid,uuid,uuid,text) to service_role;
-- No fence activation, import fingerprint rewrite, queue or epoch changes.
commit;
