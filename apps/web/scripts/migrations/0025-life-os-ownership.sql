-- 0025-life-os-ownership.sql
-- Owner-scopes tasks and canonical Goal/Event link tables before the Life OS
-- command and completion-sync services are enabled.
begin;

alter table public.tasks
  add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.goal_event_links
  add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.goal_task_links
  add column if not exists user_id uuid references auth.users(id) on delete cascade;

update public.goal_event_links link
set user_id = goal.user_id
from public.goals goal
where link.goal_id = goal.id and link.user_id is null;

update public.goal_task_links link
set user_id = goal.user_id
from public.goals goal
where link.goal_id = goal.id and link.user_id is null;

update public.tasks task
set user_id = link.user_id
from public.goal_task_links link
where task.id = link.task_id and task.user_id is null and link.user_id is not null;

do $$
declare orphan_count bigint;
begin
  select
    (select count(*) from public.tasks where user_id is null)
    + (select count(*) from public.goal_event_links where user_id is null)
    + (select count(*) from public.goal_task_links where user_id is null)
  into orphan_count;
  if orphan_count > 0 then
    raise exception 'Life OS ownership backfill blocked: % orphan task/link rows require an explicit owner', orphan_count;
  end if;
end $$;

alter table public.tasks alter column user_id set not null;
alter table public.goal_event_links alter column user_id set not null;
alter table public.goal_task_links alter column user_id set not null;

create index if not exists idx_tasks_user_id on public.tasks(user_id);
create index if not exists idx_goal_event_links_user_id on public.goal_event_links(user_id);
create index if not exists idx_goal_task_links_user_id on public.goal_task_links(user_id);

alter table public.tasks enable row level security;
alter table public.goal_event_links enable row level security;
alter table public.goal_task_links enable row level security;

drop policy if exists "own tasks" on public.tasks;
drop policy if exists "own goal event links" on public.goal_event_links;
drop policy if exists "own goal task links" on public.goal_task_links;

create policy "own tasks" on public.tasks
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own goal event links" on public.goal_event_links
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own goal task links" on public.goal_task_links
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;

