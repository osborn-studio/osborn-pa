begin;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text check (display_name is null or char_length(display_name) <= 80),
  locale text not null default 'zh-CN' check (locale in ('zh-CN', 'en')),
  timezone text not null default 'America/Los_Angeles',
  plan text not null default 'free' check (plan in ('free', 'pro')),
  role text not null default 'user' check (role in ('user', 'admin')),
  usage jsonb not null default '{}'::jsonb check (jsonb_typeof(usage) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "profiles self read" on public.profiles;
create policy "profiles self read" on public.profiles
  for select using (auth.uid() = id);

revoke all on public.profiles from anon;
revoke insert, update, delete on public.profiles from authenticated;
grant select on public.profiles to authenticated;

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

revoke all on function public.update_own_profile(text, text, text) from public, anon, authenticated;
grant execute on function public.update_own_profile(text, text, text) to authenticated;

create or replace function public.handle_new_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    new.email,
    left(nullif(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), ''), 80)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_profile() from public, anon, authenticated;

drop trigger if exists on_auth_user_profile_created on auth.users;
create trigger on_auth_user_profile_created
  after insert on auth.users
  for each row execute function public.handle_new_profile();

create or replace function public.sync_profile_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
  set email = new.email, updated_at = now()
  where id = new.id;
  return new;
end;
$$;

revoke all on function public.sync_profile_email() from public, anon, authenticated;

drop trigger if exists on_auth_user_profile_email_changed on auth.users;
create trigger on_auth_user_profile_email_changed
  after update of email on auth.users
  for each row
  when (old.email is distinct from new.email)
  execute function public.sync_profile_email();

insert into public.profiles (id, email, display_name)
select
  users.id,
  users.email,
  left(nullif(btrim(coalesce(users.raw_user_meta_data ->> 'display_name', '')), ''), 80)
from auth.users users
on conflict (id) do nothing;

commit;
