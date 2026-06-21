-- 0012-app-state.sql
-- Cloud-backed per-user key/value state (design: 2026-06-20 cloud-backed matrix).
--
-- WHY: some UI surfaces (要事矩阵 / ProjectPriorityMatrix items, milestones)
-- stored their data ONLY in browser localStorage. localStorage is scoped
-- per-origin, so after adding the osbornpa.com domain the two domains
-- diverged (osbornpa.com showed a fresh/empty set while humaner.me kept
-- the accumulated items). Moving this state into Supabase makes it shared
-- across every domain + device, like goals/schedule/knowledge already are.
--
-- Generic by design: one row per (user_id, key) holding a JSON blob. New
-- client keys (project-priority-v2, milestones, …) need no schema change.
--
-- Consistent with the rest of the canonical tables during the single-tenant
-- transition: user_id defaults to the owner, RLS stays OFF for now (flips
-- together with MULTI_TENANT_READS in the coordinated Phase 3 step).

create table if not exists app_state (
  user_id    uuid        not null references auth.users(id)
                          default '9f250d89-20be-47bc-9e69-2d8e64ee88e9',
  key        text        not null,
  value      jsonb       not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create index if not exists idx_app_state_user on app_state(user_id);
