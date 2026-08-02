-- 0025-life-os-ownership.rollback.sql
begin;

drop policy if exists "own tasks" on public.tasks;
drop policy if exists "own goal event links" on public.goal_event_links;
drop policy if exists "own goal task links" on public.goal_task_links;

alter table public.tasks disable row level security;
alter table public.goal_event_links disable row level security;
alter table public.goal_task_links disable row level security;

drop index if exists public.idx_tasks_user_id;
drop index if exists public.idx_goal_event_links_user_id;
drop index if exists public.idx_goal_task_links_user_id;

alter table public.tasks drop column if exists user_id;
alter table public.goal_event_links drop column if exists user_id;
alter table public.goal_task_links drop column if exists user_id;

commit;

