-- 20260802094000_workspaces.sql - OSBORN Knowledge Layer M4 (workspace + permissions).
-- Mirror of apps/web/scripts/migrations/0024-workspaces.sql for the
-- `supabase db push` ledger. Additive: workspace + workspace_member tables,
-- nullable workspace_id on content_item/grain, SECURITY DEFINER membership
-- helpers, and PERMISSIVE workspace-scoped RLS OR-ed with the own-row policies.

begin;

create table if not exists workspace (
  id         uuid        primary key default gen_random_uuid(),
  kind       text        not null default 'personal' check (kind in ('personal', 'org')),
  name       text        not null,
  owner_id   uuid        not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists idx_workspace_owner on workspace(owner_id);
-- At most one personal workspace per user (get-or-create relies on this).
create unique index if not exists uq_workspace_personal_owner on workspace(owner_id) where kind = 'personal';

create table if not exists workspace_member (
  workspace_id uuid        not null references workspace(id) on delete cascade,
  user_id      uuid        not null references auth.users(id) on delete cascade,
  role         text        not null default 'reader' check (role in ('reader', 'writer', 'admin')),
  created_at   timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index if not exists idx_workspace_member_user on workspace_member(user_id);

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

revoke all on function public.my_workspace_ids() from public;
revoke all on function public.my_writable_workspace_ids() from public;
grant execute on function public.my_workspace_ids() to authenticated;
grant execute on function public.my_writable_workspace_ids() to authenticated;

alter table workspace enable row level security;
drop policy if exists "read member workspaces" on workspace;
create policy "read member workspaces" on workspace for select
  using (owner_id = auth.uid() or id in (select public.my_workspace_ids()));
drop policy if exists "owner writes workspace" on workspace;
create policy "owner writes workspace" on workspace for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

alter table workspace_member enable row level security;
drop policy if exists "read own memberships" on workspace_member;
create policy "read own memberships" on workspace_member for select
  using (user_id = auth.uid() or workspace_id in (select public.my_workspace_ids()));
drop policy if exists "owner manages membership" on workspace_member;
create policy "owner manages membership" on workspace_member for all
  using (workspace_id in (select id from workspace where owner_id = auth.uid()))
  with check (workspace_id in (select id from workspace where owner_id = auth.uid()));

alter table content_item add column if not exists workspace_id uuid references workspace(id) on delete set null;
alter table grain        add column if not exists workspace_id uuid references workspace(id) on delete set null;
create index if not exists idx_content_item_workspace on content_item(workspace_id);
create index if not exists idx_grain_workspace on grain(workspace_id);

drop policy if exists "workspace read content_item" on content_item;
create policy "workspace read content_item" on content_item for select
  using (workspace_id is not null and workspace_id in (select public.my_workspace_ids()));
drop policy if exists "workspace write content_item" on content_item;
create policy "workspace write content_item" on content_item for update
  using (workspace_id is not null and workspace_id in (select public.my_writable_workspace_ids()));

drop policy if exists "workspace read grain" on grain;
create policy "workspace read grain" on grain for select
  using (workspace_id is not null and workspace_id in (select public.my_workspace_ids()));
drop policy if exists "workspace write grain" on grain;
create policy "workspace write grain" on grain for update
  using (workspace_id is not null and workspace_id in (select public.my_writable_workspace_ids()));

commit;
