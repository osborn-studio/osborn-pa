-- Derived artifacts only: never project into saved_urls, imports, or sync queues.
begin;
set local lock_timeout='5s';
create schema if not exists knowledge_digest_private;
revoke all on schema knowledge_digest_private from public,anon,authenticated,service_role;
create table if not exists public.knowledge_digest_artifact (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 item_id uuid not null, revision_id uuid not null, body_hash text not null check(body_hash ~ '^[a-f0-9]{64}$'),
 capture_epoch bigint not null check(capture_epoch>=0), recipe jsonb not null,
 digest jsonb not null check(octet_length(digest::text)<=65536),
 coverage text not null default 'canonical_body' check(coverage='canonical_body'), created_at timestamptz not null default now(),
 unique(user_id,item_id,revision_id,body_hash,capture_epoch,recipe),
 foreign key(user_id,item_id,revision_id) references public.knowledge_content_revision(user_id,item_id,id) on delete cascade
);
create table if not exists knowledge_digest_private.claim (
 user_id uuid not null, item_id uuid not null, revision_id uuid not null, body_hash text not null,
 capture_epoch bigint not null, recipe jsonb not null, token uuid not null, expires_at timestamptz not null,
 primary key(user_id,item_id,revision_id,body_hash,capture_epoch,recipe),
 foreign key(user_id,item_id,revision_id) references public.knowledge_content_revision(user_id,item_id,id) on delete cascade
);
alter table public.knowledge_digest_artifact enable row level security;
alter table knowledge_digest_private.claim enable row level security;
revoke all on public.knowledge_digest_artifact,knowledge_digest_private.claim from public,anon,authenticated,service_role;
create or replace function knowledge_digest_private.immutable() returns trigger language plpgsql set search_path=pg_catalog as $$
begin raise exception 'DIGEST_ARTIFACT_IMMUTABLE'; end $$;
create or replace trigger knowledge_digest_immutable before update on public.knowledge_digest_artifact for each row execute function knowledge_digest_private.immutable();
create or replace trigger knowledge_digest_no_truncate before truncate on public.knowledge_digest_artifact for each statement execute function knowledge_digest_private.immutable();
alter table public.knowledge_digest_artifact enable always trigger knowledge_digest_immutable;
alter table public.knowledge_digest_artifact enable always trigger knowledge_digest_no_truncate;

-- Match ECMAScript whitespace exactly, independent of database locale.
create or replace function knowledge_digest_private.compact(value text) returns text
language sql immutable set search_path=pg_catalog as $$
 select regexp_replace(value collate "C",U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]','','g')
$$;

-- PR37 mapping: a new capture needs no import row; any optional mapping must agree.
-- Every path uses account -> saved row -> live item locks. Status/title are not pins.
create or replace function knowledge_digest_private.source(p_user uuid,p_saved uuid)
returns jsonb language plpgsql set search_path=pg_catalog set timezone='UTC' as $$
declare epoch bigint; s public.saved_urls; i public.content_item; r public.knowledge_content_revision;
 mapped uuid; imported uuid; n bigint;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'DIGEST_READ_COMMITTED_REQUIRED'; end if;
 select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for update;
 select * into s from public.saved_urls where user_id=p_user and id=p_saved for update;
 if not found then return jsonb_build_object('ok',false,'code','DIGEST_NOT_FOUND'); end if;
 if epoch is null then return jsonb_build_object('ok',false,'code','CANONICAL_IMPORT_REQUIRED'); end if;
 select count(*),min(id::text)::uuid into n,mapped from public.content_item where user_id=p_user and saved_url_id=p_saved and removed_at is null;
 if n=0 then return jsonb_build_object('ok',false,'code','CANONICAL_IMPORT_REQUIRED'); end if;
 if n<>1 then return jsonb_build_object('ok',false,'code','DIGEST_MAPPING_CONFLICT'); end if;
 select item_id into imported from public.knowledge_legacy_import where user_id=p_user and saved_url_id=p_saved;
 if found and imported is distinct from mapped then return jsonb_build_object('ok',false,'code','DIGEST_MAPPING_CONFLICT'); end if;
 select * into i from public.content_item where user_id=p_user and id=mapped and saved_url_id=p_saved and removed_at is null for update;
 if not found then return jsonb_build_object('ok',false,'code','DIGEST_SOURCE_CONFLICT'); end if;
 if imported is not null and (s.content is null or knowledge_digest_private.compact(s.content)='') then return jsonb_build_object('ok',false,'code','DIGEST_NO_BODY'); end if;
 select * into r from public.knowledge_content_revision where user_id=p_user and item_id=i.id and id=i.current_revision_id;
 if not found then return jsonb_build_object('ok',false,'code','DIGEST_NO_BODY'); end if;
 -- Imported originals retain a legacy evidence check. New captures deliberately
 -- project a placeholder to saved_urls; canonical revision remains authoritative.
 if (imported is not null and r.body_text is distinct from s.content) or r.body_hash is distinct from encode(sha256(convert_to(r.body_text,'UTF8')),'hex') then
  return jsonb_build_object('ok',false,'code','DIGEST_SOURCE_CONFLICT'); end if;
 if r.body_text is null or knowledge_digest_private.compact(r.body_text)='' then return jsonb_build_object('ok',false,'code','DIGEST_NO_BODY'); end if;
 if octet_length(r.body_text)>65536 then return jsonb_build_object('ok',false,'code','DIGEST_SOURCE_TOO_LARGE'); end if;
 return jsonb_build_object('ok',true,'body',r.body_text,'pins',jsonb_build_object('item_id',i.id,'revision_id',r.id,'body_hash',r.body_hash,'capture_epoch',epoch));
end $$;

-- Validate again at the database boundary. Metadata is derived from the pinned body.
create or replace function knowledge_digest_private.valid_digest(d jsonb,body text) returns boolean
language plpgsql immutable set search_path=pg_catalog as $$
declare chars integer:=length(knowledge_digest_private.compact(body)); zh boolean;
 k text; suffix text; v jsonb; lim integer; cnt integer; expected integer;
begin
 zh:=length(regexp_replace(body collate "C",U&'[^\4E00-\9FFF]','','g'))::numeric/greatest(chars,1)>.3;
 expected:=case when zh then 8 else 13 end;
 if jsonb_typeof(d) is distinct from 'object' or octet_length(d::text)>65536 then return false; end if;
 if (select count(*) from jsonb_object_keys(d))<>expected then return false; end if;
 if d->>'lang' is distinct from (case when zh then 'zh' else 'en' end)
  or d->'charCount' is distinct from to_jsonb(chars)
  or d->'readMinutes' is distinct from to_jsonb(greatest(1,round(chars::numeric/case when zh then 400 else 1000 end)::integer)) then return false; end if;
 foreach suffix in array (case when zh then array[''] else array['','Cn'] end) loop
  foreach k in array array['oneLiner','summary','takeaway','keyPoints','outline'] loop
   v:=d->(k||suffix);
   if k in ('keyPoints','outline') then
    if jsonb_typeof(v) is distinct from 'array' then return false; end if;
    cnt:=jsonb_array_length(v); lim:=case when k='keyPoints' then 600 else 300 end;
    if cnt<(case when k='keyPoints' then 3 else 1 end) or cnt>(case when k='keyPoints' then 5 else 8 end) then return false; end if;
    if exists(select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) is distinct from 'string' or knowledge_digest_private.compact(e#>>'{}')='' or length(e#>>'{}')>lim) then return false; end if;
    if suffix='Cn' and cnt<>jsonb_array_length(d->k) then return false; end if;
   else
    lim:=case k when 'oneLiner' then 400 when 'summary' then 6000 else 600 end;
    if jsonb_typeof(v) is distinct from 'string' or knowledge_digest_private.compact(v#>>'{}')='' or length(v#>>'{}')>lim then return false; end if;
   end if;
  end loop;
 end loop;
 return true;
end $$;

create or replace function public.knowledge_digest_access(p_user uuid,p_saved uuid,p_action text,p_recipe jsonb,p_pins jsonb default null,p_token uuid default null,p_digest jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog set timezone='UTC' set lock_timeout='2s' as $$
declare s jsonb; pins jsonb; a public.knowledge_digest_artifact; c knowledge_digest_private.claim; t uuid;
begin
 if p_user is null or p_saved is null or p_action is null or p_action not in ('load','claim','publish')
  or jsonb_typeof(p_recipe) is distinct from 'object' then raise exception 'DIGEST_INVALID_INPUT'; end if;
 if exists(select 1 from jsonb_each(p_recipe) e where jsonb_typeof(e.value)<>'string')
  or (select count(*) from jsonb_object_keys(p_recipe))<>4
  or coalesce(length(p_recipe->>'recipe_version'),0) not between 1 and 100
  or coalesce(length(p_recipe->>'provider'),0) not between 1 and 100
  or coalesce(length(p_recipe->>'model'),0) not between 1 and 100
  or coalesce(p_recipe->>'prompt_hash','') !~ '^[a-f0-9]{64}$' then raise exception 'DIGEST_INVALID_RECIPE'; end if;
 s:=knowledge_digest_private.source(p_user,p_saved);
 if not (s->>'ok')::boolean then return s; end if;
 pins:=s->'pins';
 if p_action<>'load' and p_pins is distinct from pins then return jsonb_build_object('ok',false,'code','DIGEST_SOURCE_CONFLICT'); end if;
 select * into a from public.knowledge_digest_artifact where user_id=p_user and item_id=(pins->>'item_id')::uuid
  and revision_id=(pins->>'revision_id')::uuid and body_hash=pins->>'body_hash' and capture_epoch=(pins->>'capture_epoch')::bigint and recipe=p_recipe;
 -- Revalidate source before returning a cache hit. A lost publish response is recoverable
 -- even after the lease expired; immutable existing publication wins without new work.
 if found then return jsonb_build_object('ok',true,'artifact',to_jsonb(a),'pins',pins); end if;
 if p_action='load' then return s||jsonb_build_object('artifact',null); end if;
 select * into c from knowledge_digest_private.claim where user_id=p_user and item_id=(pins->>'item_id')::uuid
  and revision_id=(pins->>'revision_id')::uuid and body_hash=pins->>'body_hash' and capture_epoch=(pins->>'capture_epoch')::bigint and recipe=p_recipe for update;
 if p_action='claim' then
  if found and c.expires_at>clock_timestamp() then return jsonb_build_object('ok',false,'code','DIGEST_BUSY'); end if;
  t:=gen_random_uuid();
  insert into knowledge_digest_private.claim(user_id,item_id,revision_id,body_hash,capture_epoch,recipe,token,expires_at)
   values(p_user,(pins->>'item_id')::uuid,(pins->>'revision_id')::uuid,pins->>'body_hash',(pins->>'capture_epoch')::bigint,p_recipe,t,clock_timestamp()+interval '90 seconds')
   on conflict(user_id,item_id,revision_id,body_hash,capture_epoch,recipe) do update set token=excluded.token,expires_at=excluded.expires_at;
  return jsonb_build_object('ok',true,'token',t,'pins',pins);
 end if;
 if c.token is null or c.token is distinct from p_token or c.expires_at<=clock_timestamp() then return jsonb_build_object('ok',false,'code','DIGEST_LEASE_LOST'); end if;
 if not knowledge_digest_private.valid_digest(p_digest,s->>'body') then return jsonb_build_object('ok',false,'code','DIGEST_INVALID_OUTPUT'); end if;
 insert into public.knowledge_digest_artifact(user_id,item_id,revision_id,body_hash,capture_epoch,recipe,digest)
  values(p_user,(pins->>'item_id')::uuid,(pins->>'revision_id')::uuid,pins->>'body_hash',(pins->>'capture_epoch')::bigint,p_recipe,p_digest) returning * into a;
 delete from knowledge_digest_private.claim where user_id=p_user and item_id=a.item_id and revision_id=a.revision_id and recipe=p_recipe and token=p_token;
 return jsonb_build_object('ok',true,'artifact',to_jsonb(a),'pins',pins);
end $$;
revoke all on all functions in schema knowledge_digest_private from public,anon,authenticated,service_role;
revoke all on function public.knowledge_digest_access(uuid,uuid,text,jsonb,jsonb,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.knowledge_digest_access(uuid,uuid,text,jsonb,jsonb,uuid,jsonb) to service_role;
commit;
