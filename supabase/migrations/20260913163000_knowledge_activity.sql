begin;
create or replace function public.knowledge_validate_collection_event()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then raise exception 'IMMUTABLE_COLLECTION_EVENT' using errcode='55000'; end if;
  if not exists(select 1 from public.knowledge_capture_receipt r join public.content_item c on c.user_id=r.user_id and c.id=r.item_id
    where r.user_id=new.user_id and r.item_id=new.item_id and r.id=new.receipt_id and r.local_date=new.local_date
      and r.origin_kind in ('manual','discovery_adoption') and c.identity_state='resolved') then
    raise exception 'INVALID_COLLECTION_EVENT' using errcode='22023'; end if;
  return new;
end $$;
drop trigger if exists knowledge_validate_collection_event on public.knowledge_collection_event;
create trigger knowledge_validate_collection_event before insert or update on public.knowledge_collection_event
  for each row execute function public.knowledge_validate_collection_event();
create or replace function public.knowledge_activity(p_user uuid,p_from date,p_to date)
returns table(local_date date,count bigint) language plpgsql security definer set search_path='' as $$
begin
  if p_user is null or p_from is null or p_to is null or p_to<p_from or p_to-p_from>365 then
    raise exception 'INVALID_DATE_RANGE' using errcode='22023'; end if;
  return query select e.local_date,pg_catalog.count(*) from public.knowledge_collection_event e
    where e.user_id=p_user and e.local_date between p_from and p_to group by e.local_date order by e.local_date;
end $$;
create or replace function public.knowledge_collected_on(p_user uuid,p_date date,p_limit integer default 30,p_after uuid default null)
returns setof public.content_item language plpgsql security definer set search_path='' as $$
begin
  if p_user is null or p_date is null or p_limit is null or p_limit<1 or p_limit>51 then
    raise exception 'INVALID_QUERY' using errcode='22023'; end if;
  return query select c.* from public.content_item c join public.knowledge_collection_event e on e.user_id=c.user_id and e.item_id=c.id
    where c.user_id=p_user and e.local_date=p_date and (p_after is null or c.id<p_after) order by c.id desc limit p_limit;
end $$;
revoke all on function public.knowledge_activity(uuid,date,date),public.knowledge_collected_on(uuid,date,integer,uuid) from public,anon,authenticated;
grant execute on function public.knowledge_activity(uuid,date,date),public.knowledge_collected_on(uuid,date,integer,uuid) to service_role;
commit;
