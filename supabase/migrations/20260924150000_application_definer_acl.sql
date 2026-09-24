-- Restore reviewed user-scoped implementations and explicit client privileges.
-- Trigger dispatch does not require caller EXECUTE on trigger functions.
begin;
create or replace function public.my_workspace_ids()
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select workspace_id from public.workspace_member where user_id = auth.uid();
$$;

create or replace function public.my_writable_workspace_ids()
returns setof uuid
language sql stable security definer set search_path = '' as $$
  select workspace_id from public.workspace_member
  where user_id = auth.uid() and role in ('writer', 'admin');
$$;

create or replace function public.update_own_profile(
  p_display_name text default null,
  p_locale text default null,
  p_timezone text default null
)
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_profile public.profiles;
begin
  if v_user_id is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;

  if p_display_name is not null and char_length(btrim(p_display_name)) > 80 then
    raise exception 'display name is too long' using errcode = '22023';
  end if;

  if p_locale is not null and p_locale not in ('zh-CN', 'en') then
    raise exception 'unsupported locale' using errcode = '22023';
  end if;

  if p_timezone is not null and not exists (
    select 1 from pg_catalog.pg_timezone_names tz where tz.name = p_timezone
  ) then
    raise exception 'unsupported timezone' using errcode = '22023';
  end if;

  update public.profiles
  set
    display_name = case
      when p_display_name is null then display_name
      else nullif(btrim(p_display_name), '')
    end,
    locale = coalesce(p_locale, locale),
    timezone = coalesce(p_timezone, timezone),
    updated_at = now()
  where id = v_user_id
  returning * into v_profile;

  if v_profile.id is null then
    raise exception 'profile not found' using errcode = 'P0002';
  end if;

  return v_profile;
end;
$$;

revoke all on function public.my_workspace_ids(), public.my_writable_workspace_ids(), public.update_own_profile(text,text,text) from public, anon, authenticated;
grant execute on function public.my_workspace_ids(), public.my_writable_workspace_ids(), public.update_own_profile(text,text,text) to authenticated;
revoke all on function public.knowledge_validate_collection_event() from public, anon, authenticated;
-- These membership policies are for signed-in users. Anonymous callers must
-- not reach the now authenticated-only membership helpers through RLS.
alter policy "read member workspaces" on public.workspace to authenticated;
alter policy "read own memberships" on public.workspace_member to authenticated;
alter policy "workspace read content_item" on public.content_item to authenticated;
alter policy "workspace write content_item" on public.content_item to authenticated;
alter policy "workspace read grain" on public.grain to authenticated;
alter policy "workspace write grain" on public.grain to authenticated;
commit;
