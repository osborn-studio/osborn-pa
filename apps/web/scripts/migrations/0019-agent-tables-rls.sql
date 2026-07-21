-- 0019 — agent_files / agent_history: enable RLS, service-role-only access.
--
-- WHY (verified 2026-07-19, read-only probe against production): agent_files
-- is READABLE with the anon key — agent configuration content (soul.md,
-- identity.md, …) is effectively public because the anon key ships in the
-- client bundle. agent_history returned 0 rows to anon (empty or protected —
-- catalog state unverified over REST), so it is included defensively.
--
-- These tables are owner-global infrastructure (no user_id column). All
-- legitimate access goes through server routes:
--   - portal-agents / portal-save / portal-history use getSupabase() which
--     prefers SUPABASE_SERVICE_ROLE_KEY (bypasses RLS — unaffected).
--   - voice-diary/route.js is the ONE anon-key writer (agent_history insert);
--     it MUST be switched to the service client in the same deploy
--     (see paired code change), otherwise its Supabase branch starts failing
--     soft (it already has a fallback path).
--
-- Design: RLS enabled with NO policies for anon/authenticated = deny-all for
-- key-bearing clients; service role bypasses RLS entirely. No owner-UUID
-- policy is added because no client-side (RLS-subject) path needs these
-- tables — least privilege is deny-all.
--
-- PAIRED WITH: 0019-agent-tables-rls.rollback.sql
-- Lock impact: ALTER TABLE … ENABLE ROW LEVEL SECURITY takes a brief
-- ACCESS EXCLUSIVE lock; both tables are tiny.

begin;

alter table public.agent_files   enable row level security;
alter table public.agent_history enable row level security;

-- Belt and suspenders: also revoke direct grants from the API roles so a
-- future accidentally-added permissive policy still has no grant to ride on.
revoke all on table public.agent_files   from anon, authenticated;
revoke all on table public.agent_history from anon, authenticated;

commit;

-- Verify (after commit):
--   select relname, relrowsecurity from pg_class
--    where relname in ('agent_files','agent_history');  -- both true
--   -- anon probe must now return HTTP 401/403 or empty with no grant:
--   GET /rest/v1/agent_files?select=id&limit=1  (anon key) → denied
