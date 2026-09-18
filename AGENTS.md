# OSBORN PA Monorepo Coding Guide

## Product Direction
OSBORN PA is no longer just a set of disconnected bots and capture tools. The monorepo should evolve toward a three-layer knowledge system:

1. Capture clients
   Safari clipper, Chrome clipper, Telegram bot, WeChat agent, manual web clipper.
2. PA Cloud canonical layer
   Owns ingest, canonical IDs, dedupe, summaries, tags, history, and sync contracts.
3. Local PKM materialization layer
   Writes durable Markdown into the local Obsidian vault and keeps it compatible with llm-wiki style layered memory workflows.

The design rule is:

**PA Cloud is the canonical memory authority. Obsidian is the durable local knowledge surface.**

Do not collapse the architecture into “browser owns the vault” or “each client invents its own storage semantics”.

## What Goes Where

### Capture clients
- Capture faithfully and quickly.
- Show save status, duplicate status, diagnostics, and deep links.
- Stay thin.
- Do not own dedupe, vault path policy, or LLM provider configuration.

### PA Cloud
- Own canonical clip identity, canonical URL normalization, and duplicate behavior.
- Own history, enrichment orchestration, and canonical path policy.
- Return stable metadata to all clients:
  - canonical id
  - canonical source URL
  - canonical path
  - deep-link candidates
  - materialization state
  - saved timestamp

### Local materializer
- Consume canonical records from PA Cloud.
- Write idempotent Markdown + frontmatter into Obsidian.
- Preserve canonical IDs across renames or path changes.
- Prepare notes so llm-wiki v2.0 can archive and index them later.

## llm-wiki Compatibility
- Prefer additive frontmatter over disruptive schema rewrites.
- Keep note content human-readable.
- Support later routing into `memory/`, `deep/`, MOCs, or equivalent layered structures.
- Preserve provenance fields such as source URL, channel, saved time, and canonical path.

## Current Implementation Priorities
1. Keep `/api/knowledge-save` as the canonical ingest entrypoint.
2. Make its response richer without breaking existing clients.
3. Standardize Markdown/frontmatter across save, queue sync, and import flows.
4. Make public clipper bundle publishing reliable.
5. Only after that, expand deep links, local materialization, and llm-wiki integration further.

## Guardrails
- Do not put vault-specific path logic into Safari or Chrome clippers.
- Do not let duplicate detection depend on local vault state alone.
- Do not ship placeholder Safari fallback bundles.
- Do not introduce schema churn when additive metadata will do.
- Do not break existing `saved/queued/duplicate` semantics unless all clients are updated together.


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