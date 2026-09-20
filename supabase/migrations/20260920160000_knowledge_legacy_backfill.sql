-- Bounded saved_urls -> canonical import. No legacy row rewrite or invented
-- manual collection history. Requires knowledge foundation and capture.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

create table if not exists public.knowledge_legacy_import (
  user_id uuid not null references auth.users(id) on delete cascade,
  saved_url_id uuid not null,
  item_id uuid not null,
  source_hash text not null check(source_hash ~ '^[0-9a-f]{64}$'),
  capture_epoch bigint not null,
  imported_at timestamptz not null default now(),
  primary key(user_id,saved_url_id),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete no action deferrable initially deferred
);
alter table public.knowledge_legacy_import enable row level security;
revoke all on public.knowledge_legacy_import from public,anon,authenticated,service_role;

-- Metadata only; originals never travel through the plan/apply RPCs. The hash
-- covers the whole PostgreSQL row, including unknown additive legacy fields.
create or replace function public.knowledge_legacy_import_plan(p_user uuid,p_after uuid default null,p_limit integer default 100)
returns jsonb language sql stable security definer set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('capture_epoch',coalesce((select capture_epoch from public.knowledge_capture_account where user_id=p_user),1),
    'rows',coalesce((select jsonb_agg(x order by x.id) from (
      select s.id,s.url,s.source_type,
        case when s.source_type='note_clip' and s.url like 'note:%' and btrim(coalesce(s.content,''))<>''
          then encode(sha256(convert_to(s.content,'UTF8')),'hex') end as body_hash,
        encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') as source_hash,
        exists(select 1 from public.knowledge_legacy_import m where m.user_id=p_user and m.saved_url_id=s.id) as imported
      from public.saved_urls s where s.user_id=p_user and (p_after is null or s.id>p_after)
      order by s.id limit least(100,greatest(1,coalesce(p_limit,100)))
    ) x),'[]'::jsonb));
$$;

create or replace function public.knowledge_legacy_import_apply(
  p_user uuid,p_saved_id uuid,p_source_hash text,p_url_norm text,p_capture_epoch bigint
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  s public.saved_urls; item public.content_item; prior public.knowledge_legacy_import;
  epoch bigint; source jsonb; actual_hash text; v_alias_hash text; revision_id uuid;
  raw_body text; body_hash text; v_alias_kind text; v_alias_version text; path text; identity_state text; canonical uuid:=gen_random_uuid();
begin
  if p_user is null or p_saved_id is null or p_source_hash is null or p_source_hash !~ '^[0-9a-f]{64}$'
    or p_capture_epoch is null or p_capture_epoch<0
    or (p_url_norm is not null and (length(p_url_norm)>8192
      or p_url_norm !~ '^https?://[^/@[:space:]?#]+(/[^#[:space:]]*)?$')) then
    raise exception 'INVALID_LEGACY_IMPORT' using errcode='22023';
  end if;
  insert into public.knowledge_capture_account(user_id) values(p_user) on conflict do nothing;
  select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for update;
  if epoch<>p_capture_epoch then return jsonb_build_object('ok',false,'code','CAPTURE_EPOCH_CHANGED'); end if;
  -- Lock the original against old writers before comparing the frozen plan.
  select * into s from public.saved_urls where user_id=p_user and id=p_saved_id for update;
  if not found then return jsonb_build_object('ok',false,'code','LEGACY_ROW_MISSING'); end if;
  source:=to_jsonb(s);
  actual_hash:=encode(sha256(convert_to(source::text,'UTF8')),'hex');
  if actual_hash<>p_source_hash then return jsonb_build_object('ok',false,'code','LEGACY_ROW_CHANGED'); end if;
  select * into prior from public.knowledge_legacy_import where user_id=p_user and saved_url_id=p_saved_id;
  if found then
    if prior.source_hash<>actual_hash or prior.capture_epoch<>epoch then
      return jsonb_build_object('ok',false,'code','LEGACY_REIMPORT_REVIEW_REQUIRED');
    end if;
    return jsonb_build_object('ok',true,'status','already_imported','item_id',prior.item_id);
  end if;
  raw_body:=s.content;
  if octet_length(coalesce(raw_body,''))>2*1024*1024 then
    return jsonb_build_object('ok',false,'code','LEGACY_BODY_TOO_LARGE');
  end if;
  if p_url_norm is null then
    -- Only the audited note_clip / note: legacy representation gets exact
    -- body identity. Never infer notes from arbitrary unsupported URLs.
    if s.source_type is distinct from 'note_clip' or s.url not like 'note:%'
      or btrim(coalesce(raw_body,''))='' then
      return jsonb_build_object('ok',false,'code','LEGACY_NOTE_REVIEW_REQUIRED');
    end if;
    v_alias_kind:='body'; v_alias_version:='body-exact-v1';
    v_alias_hash:=encode(sha256(convert_to(raw_body,'UTF8')),'hex');
  else
    v_alias_kind:='url'; v_alias_version:='url-conservative-v1';
    v_alias_hash:=encode(sha256(convert_to(p_url_norm,'UTF8')),'hex');
  end if;
  -- Never merge two old notes by guessing from URLs, nor adopt somebody else's
  -- soft pointer. Ambiguities are review records, not overwrites.
  if exists(select 1 from public.content_item where saved_url_id=s.id)
    or exists(select 1 from public.content_item where user_id=p_user and url_norm=p_url_norm)
    or exists(select 1 from public.knowledge_identity_alias a where a.user_id=p_user and a.kind=v_alias_kind
      and a.alias_hash=v_alias_hash and a.normalization_version=v_alias_version) then
    return jsonb_build_object('ok',false,'code','LEGACY_IDENTITY_REVIEW_REQUIRED');
  end if;
  raw_body:=s.content;
  if octet_length(coalesce(raw_body,''))>2*1024*1024 then
    return jsonb_build_object('ok',false,'code','LEGACY_BODY_TOO_LARGE');
  end if;
  path:=s.obsidian_path;
  if path is null or path='' or length(path)>2048 or path ~ '(^/|\\|(^|/)\.\.(/|$)|[[:cntrl:]])'
    or path ~ '(^\./|/\./|//)' or path !~ '\.md$' then path:='00-inbox/'||canonical::text||'.md'; end if;
  if exists(select 1 from public.content_item i where i.user_id=p_user and lower(normalize(i.canonical_path,NFC))=lower(normalize(path,NFC))) then
    return jsonb_build_object('ok',false,'code','LEGACY_PATH_REVIEW_REQUIRED');
  end if;
  identity_state:=case when p_url_norm ~ '^https?://(xhslink\.com|www\.xhslink\.com|xhslink\.cn|t\.cn|url\.cn)(:[0-9]+)?/'
    then 'pending_resolution' else 'resolved' end;
  insert into public.content_item(user_id,canonical_id,title_norm,url_norm,channel,identity_signal,
    identity_version,identity_state,saved_url_id,canonical_path,first_seen_at,last_seen_at)
    values(p_user,canonical,coalesce(s.title,''),p_url_norm,s.channel,v_alias_kind,
      'capture-v1',identity_state,s.id,path,coalesce(s.created_at,now()),coalesce(s.created_at,now())) returning * into item;
  insert into public.knowledge_identity_alias(user_id,item_id,kind,alias_hash,normalization_version)
    values(p_user,item.id,v_alias_kind,v_alias_hash,v_alias_version);
  if raw_body is not null and btrim(raw_body)<>'' then
    body_hash:=encode(sha256(convert_to(raw_body,'UTF8')),'hex');
    insert into public.knowledge_content_revision(user_id,item_id,body_text,body_hash,format,extraction_state,extractor_version,source_metadata)
      values(p_user,item.id,raw_body,body_hash,'text','partial','capture-unverified-v1',
        jsonb_build_object('content_kind','unverified','claimed_coverage','unknown','capture_method','legacy-import',
          'original_title',s.title,'legacy_saved_url_id',s.id,'legacy_source_hash',actual_hash,
          'legacy_source_type',s.source_type,'legacy_obsidian_path',s.obsidian_path,
          'legacy_created_at',s.created_at)) returning id into revision_id;
    update public.content_item set current_revision_id=revision_id,content_hash=body_hash where id=item.id;
  end if;
  -- read_at indicates prior opening, not proof of full reading/completion.
  if s.read_at is not null then
    insert into public.knowledge_reader_state(user_id,item_id,opened_at) values(p_user,item.id,(s.read_at)::timestamptz);
  end if;
  insert into public.source_asset(content_item_id,user_id,kind,uri,byte_hash,metadata)
    values(item.id,p_user,case when v_alias_kind='body' then 'text' else 'url' end,s.url,body_hash,jsonb_build_object('origin_kind','legacy_unknown','saved_url_id',s.id,'source_hash',actual_hash,
      'legacy_obsidian_path',s.obsidian_path,'legacy_title',s.title,'legacy_source_type',s.source_type));
  insert into public.knowledge_legacy_import(user_id,saved_url_id,item_id,source_hash,capture_epoch)
    values(p_user,s.id,item.id,actual_hash,epoch);
  -- Import does not enqueue network, scoring or materialization. Activation
  -- is a separate bounded operation after writer/projection cutover. In
  -- particular it creates no receipt or manual collection/heatmap event.
  return jsonb_build_object('ok',true,'status','imported','item_id',item.id,'revision_id',revision_id);
end $$;

revoke all on function public.knowledge_legacy_import_plan(uuid,uuid,integer) from public,anon,authenticated;
revoke all on function public.knowledge_legacy_import_apply(uuid,uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.knowledge_legacy_import_plan(uuid,uuid,integer) to service_role;
grant execute on function public.knowledge_legacy_import_apply(uuid,uuid,text,text,bigint) to service_role;
commit;
