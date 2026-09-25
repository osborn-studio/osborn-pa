begin;
set local lock_timeout='5s';
create schema if not exists article_personal_private;
revoke all on schema article_personal_private from public,anon,authenticated,service_role;
create table article_personal_private.note (
 user_id uuid not null references auth.users(id) on delete cascade,
 saved_id uuid not null references public.saved_urls(id) on delete cascade,
 keywords text[] not null default '{}',
 note text not null default '' check(char_length(note)<=4000),
 judgment text not null default 'unrated' check(judgment in ('unrated','useful','not_useful','verify')),
 revision bigint not null default 1,
 event_id uuid not null,
 request jsonb not null,
 updated_at timestamptz not null default now(),
 primary key(user_id,saved_id)
);
alter table article_personal_private.note enable row level security;
revoke all on all tables in schema article_personal_private from public,anon,authenticated,service_role;
-- Private article metadata, never included in machine payloads/workspace sharing.
-- Only the latest command is retained; clearing fields also clears its payload.
create function public.article_personal_access(p_user uuid,p_saved uuid,p_command jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public set lock_timeout='3s' as $$
declare r article_personal_private.note; expected bigint; event uuid; words text[];
begin
 if p_user is null or p_saved is null then raise exception 'NOT_FOUND'; end if;
 if p_command is null then
  -- A single MVCC snapshot checks ownership and reads notes without a row lock.
  select n.* into r from public.saved_urls s left join article_personal_private.note n
   on n.saved_id=s.id and n.user_id=s.user_id where s.id=p_saved and s.user_id=p_user;
  if not found then raise exception 'NOT_FOUND'; end if;
 else
  perform 1 from public.saved_urls where id=p_saved and user_id=p_user for no key update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into r from article_personal_private.note where user_id=p_user and saved_id=p_saved;
 end if;
 if p_command is not null then
  if jsonb_typeof(p_command)<>'object' or not p_command ?& array['event_id','expected_revision','keywords','note','judgment']
   or p_command - array['event_id','expected_revision','keywords','note','judgment'] <> '{}'::jsonb
   or jsonb_typeof(p_command->'expected_revision') is distinct from 'number'
   or (p_command->>'expected_revision')!~'^[0-9]{1,15}$'
   or jsonb_typeof(p_command->'event_id') is distinct from 'string'
   or (p_command->>'event_id')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
   or jsonb_typeof(p_command->'keywords') is distinct from 'array'
   or jsonb_typeof(p_command->'note') is distinct from 'string'
   or char_length(p_command->>'note')>4000
   or coalesce(p_command->>'judgment','') not in ('unrated','useful','not_useful','verify') then raise exception 'INVALID_COMMAND'; end if;
  if jsonb_array_length(p_command->'keywords')>12 or exists(select 1 from jsonb_array_elements(p_command->'keywords') w where jsonb_typeof(w)<>'string' or char_length(w#>>'{}') not between 1 and 40 or btrim(w#>>'{}')<>(w#>>'{}')) then raise exception 'INVALID_COMMAND'; end if;
  select coalesce(array_agg(w#>>'{}'),'{}') into words from jsonb_array_elements(p_command->'keywords') w;
  if cardinality(words)<>(select count(distinct w) from unnest(words) w) then raise exception 'INVALID_COMMAND'; end if;
  event:=(p_command->>'event_id')::uuid; expected:=(p_command->>'expected_revision')::bigint;
  if r.event_id=event then
   if r.request<>p_command then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
  else
   if coalesce(r.revision,0)<>expected then raise exception 'VERSION_CONFLICT'; end if;
   insert into article_personal_private.note(user_id,saved_id,keywords,note,judgment,revision,event_id,request)
    values(p_user,p_saved,words,p_command->>'note',p_command->>'judgment',expected+1,event,p_command)
    on conflict(user_id,saved_id) do update set keywords=excluded.keywords,note=excluded.note,judgment=excluded.judgment,
     revision=excluded.revision,event_id=excluded.event_id,request=excluded.request,updated_at=now()
    returning * into r;
  end if;
 end if;
 return jsonb_build_object('ok',true,'saved_id',p_saved,'revision',coalesce(r.revision,0),
  'keywords',coalesce(r.keywords,'{}'),'note',coalesce(r.note,''),'judgment',coalesce(r.judgment,'unrated'),'updated_at',r.updated_at);
end $$;
revoke all on function public.article_personal_access(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.article_personal_access(uuid,uuid,jsonb) to service_role;
-- Ownership reassignment must not transfer or leave an invisible personal note.
create function article_personal_private.owner_change() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.user_id is distinct from old.user_id then
  delete from article_personal_private.note where saved_id=old.id;
 end if;
 return new;
end $$;
revoke all on function article_personal_private.owner_change() from public,anon,authenticated,service_role;
create trigger article_personal_owner_change before update of user_id on public.saved_urls
 for each row execute function article_personal_private.owner_change();
commit;
