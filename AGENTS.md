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

# [Osborn-PA/task_e2138552-f3e429b6] recent context, 2026-09-18 5:34am PDT

Legend: 🎯session 🔴bugfix 🟣feature 🔄refactor ✅change 🔵discovery ⚖️decision
Format: ID TIME TYPE TITLE
Fetch details: get_observations([IDs]) | Search: mem-search skill

Stats: 7 obs (3,145t read) | 265,167t work | 99% savings

### Jul 17, 2026
3664 2:54a 🔵 osborn-pa Local Directory Is Not a Git Repo — Remote Has Full Monorepo
3665 2:56a ✅ osborn-pa Local Directory Initialized as Git Repo and Synced to GitHub Remote
### Sep 4, 2026
7867 6:25p 🟣 Osborn-PA Account System — Full Auth Overhaul on codex/account-system Branch
7868 " 🔴 Shared-Password Gate Retired — Legacy /api/auth Endpoint Deleted
7869 6:28p 🔵 Account System Test Suite — All 38 Tests Pass in 96ms
7870 " ⚖️ Supabase Migration Architecture — public.profiles with SECURITY DEFINER RPC Allowlist
7871 " ⚖️ Auth Utility Library Architecture — Four Shared Modules in apps/web/lib/auth/

Access 265k tokens of past work via get_observations([IDs]) or mem-search skill.
</claude-mem-context>