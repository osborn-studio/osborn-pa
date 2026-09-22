# Archived rulebook session context

Moved verbatim from AGENTS.md during repository hygiene. Historical observations, not current instructions or release evidence. See [documentation index](../README.md).

<claude-mem-context>
# Memory Context

# [osborn-pa/pr72] recent context, 2026-07-25 12:47pm PDT

Legend: 🎯session 🔴bugfix 🟣feature 🔄refactor ✅change 🔵discovery ⚖️decision
Format: ID TIME TYPE TITLE
Fetch details: get_observations([IDs]) | Search: mem-search skill

Stats: 12 obs (6,051t read) | 513,152t work | 99% savings

### Jul 21, 2026
4435 12:09a ⚖️ osstack Post-Hoc Data-Security Review — Commit c402cfb (PR #73, Production)
4436 12:13a 🔵 Complete agent_files/agent_history Access Path Inventory — 6 Paths Found, 2 Problematic
4437 " 🔵 saved_urls user_id NOT NULL — 0018 NULL-User Uniqueness Gap Is Moot in Production
4438 " 🔵 voice-diary Pre-c402cfb State Confirmed — SUPABASE_ANON_KEY Writing to agent_history Was Active in Production
4439 " 🔵 0019 Rollback Over-Grants — Restores Full DML to anon/authenticated with No Pre-Migration Inventory
4440 12:16a 🔵 db-export.mjs Uses Anon Key via Raw fetch() Against saved_urls — Broken by RLS Migration 0013
4441 " 🔵 No Automated Test Coverage for Migrations 0018 or 0019
4442 " 🔵 portal-translate Route Confirmed Safe Post-0019 — Uses privilegedAuth and getSupabase()
4449 12:20a 🔵 osborn-pa Migrations 0018/0019 Post-Deploy Security Audit — Known Gaps Catalogued
4450 " ⚖️ 0019 RLS Strategy — Deny-All With Zero Policies, Not Owner-Filtered Rows
4451 " 🔴 voice-diary Route Silent-Failure — Supabase Insert Errors Return HTTP 200
4452 " 🔴 sync-agents-up.mjs Broken After 0019 — Still Uses Revoked SUPABASE_ANON_KEY, Exits 0

Access 513k tokens of past work via get_observations([IDs]) or mem-search skill.
</claude-mem-context>