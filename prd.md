# PRD: OSBORN PA Canonical Knowledge Pipeline

**Version:** 0.1.0  
**Date:** 2026-04-20  
**Status:** Active

## Background
`osborn-pa` already supports saving knowledge from bots and clippers into a local Obsidian vault, with cloud queue fallback when the vault is offline. The next step is not a rewrite. It is a consolidation:

- PA Cloud should become the canonical ingest and memory layer.
- Local Obsidian should remain the durable PKM surface.
- llm-wiki v2.0 compatibility should be designed in, not bolted on later.

## Goals
1. Unify all capture surfaces behind one canonical save contract.
2. Return richer canonical metadata from `/api/knowledge-save` without breaking existing clients.
3. Standardize note metadata so saved knowledge can later flow into llm-wiki style layered PKM.
4. Keep the Safari/Chrome/bot clients thin and backend-driven.

## Non-Goals
- No large schema migration in this phase.
- No replacement of Obsidian with a cloud-only UI.
- No browser-local file system ownership model for Safari.
- No immediate removal of existing `saved/queued/duplicate` response semantics.

## User Stories
1. As a clipper client, I want a durable canonical id and canonical path so later local materialization is idempotent.
2. As a user, I want duplicate saves to point me back to the existing item instead of only saying “already saved”.
3. As a local PKM workflow, I want saved notes to stay Obsidian-readable and llm-wiki-compatible.
4. As an operator, I want cloud save status and local materialization status to be distinguishable.

## Functional Requirements
- `/api/knowledge-save` must continue to accept the existing request body.
- `/api/knowledge-save` must add canonical response metadata:
  - stable id
  - canonical source URL
  - canonical path / obsidian path
  - deep-link candidates
  - materialization status
  - queue id when pending sync
- Duplicate responses must include reusable existing-item metadata.
- Save, queue sync, and import flows should converge on one additive frontmatter contract.
- Clients may continue to use legacy top-level fields while gradually adopting canonical metadata.

## Non-Functional Requirements
- Backward compatible for current web, bot, and clipper callers.
- No DB migration required for the first phase.
- Local vault writes remain path-safe and idempotent.
- Markdown remains human-readable and Obsidian-friendly.

## Next Milestones
1. Phase 1: additive canonical metadata in `knowledge-save`
2. Phase 2: standardized frontmatter across save/sync/import
3. Phase 3: local materializer state and deep-link support
4. Phase 4: llm-wiki-aligned derived notes and indexes

## Local-First 离线优先

Adopted 2026-05-10 per `docs/osborn-pa-cloud/16_LOCAL_FIRST_ARCHITECTURE.md` v0.2.0.
The product evolves from "Cloud as truth, Local as projection" to a three-layer
ownership model: **Local as Operational Truth, Cloud as Canonical Authority,
Obsidian as Durable Surface.**

### Goals
- osbornpa.com must render Knowledge / Goal Board / Schedule **immediately on
  open**, even when the network is offline or signal is weak.
- All UI mutations (drag, check, mark-read) must feel instant: optimistic local
  write first, background sync second.
- Mac Pro / iPad / iPhone Obsidian apps must read the same Knowledge / Goals /
  Schedule via Markdown mirrors, no osbornpa.com browser required.

### Approved Decisions
1. **Sync engine — A → C 渐进**: Phase A/B build a custom IndexedDB +
   Service Worker + outbox queue; Phase C upgrades to PowerSync once
   Goal/Schedule have migrated off Notion. Not CRDT.
2. **Notion downgrade — read-only mirror**: Notion stays as a permanent one-way
   output mirror (Supabase → Notion worker). The web frontend stops writing to
   Notion. Phone Notion app remains a fallback read surface.
3. **Vault sync — Obsidian Sync paid + git cold backup**: vault root moves to
   `~/Documents/osborn-vault/`; Obsidian official Sync handles multi-device.
   Subscription provisioned 2026-05-10 (annual, **100 GB / 10 vault slots**).
   Daily git push to a private repo provides cold backup and an AI retrieval
   corpus.
4. **Capacitor — deferred**: PWA + Add-to-Home-Screen + Obsidian Sync covers
   80% of mobile cases. Capacitor is a Phase G project, only triggered by
   explicit signals (iOS background sync delays, push notifications, biometric
   auth, App Store distribution, native sensors).
5. **Phase A — three boards in parallel**: Knowledge, Goal, Schedule local-read
   cache ships together, not sequentially.

### Roadmap Anchor
Phases A → G are tracked in
`docs/osborn-pa-cloud/09_IMPLEMENTATION_PLAN.md`. Phase A is the current
milestone and ships read-side IndexedDB caching across the three boards.

### Non-Goals (this round)
- No CRDT runtime.
- No Capacitor mobile shell unless trigger signals appear.
- No removal of Notion routes during Phase A; Phase C handles the migration.
- No new write paths (outbox + Background Sync are Phase B).
