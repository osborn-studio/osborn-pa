# TDD: OSBORN PA Canonical Knowledge Pipeline

**Version:** 0.2.0
**Date:** 2026-05-10
**Status:** Active (Local-First v0.2.0 adopted)

## Architecture

OSBORN PA owns three data layers. Reads/writes happen at L1 first; L2 is the
canonical authority; L3 is the durable surface humans read in Obsidian. See
`docs/osborn-pa-cloud/16_LOCAL_FIRST_ARCHITECTURE.md` for the full rationale.

```text
┌──────────────────────────────────────────────────────────────────┐
│  L3  Obsidian Vault Markdown                                     │
│      ~/Documents/osborn-vault                                    │
│      Multi-device via Obsidian Sync + daily git cold backup      │
│      Folders: 02-goals, 03-schedule, 05-knowledge                │
└─────────────────────────▲────────────────────────────────────────┘
                          │ scripts/sync-queue.mjs (extended)
                          │ Markdown materializer + frontmatter
┌─────────────────────────┴────────────────────────────────────────┐
│  L2  PA Cloud — Supabase Postgres + Storage                      │
│      Canonical authority: stable IDs, dedupe, schema, history    │
│      Notion = downstream read-only mirror only (Phase C+)        │
└─────────────▲──────────────────────────────▲─────────────────────┘
              │ PowerSync (Phase E+)         │ REST + Background Sync
              │                              │ Phase A/B custom outbox
┌─────────────┴──────────────────────────────┴─────────────────────┐
│  L1  Local Operational Store                                     │
│      Web : IndexedDB (Dexie) + Service Worker cache              │
│      Desktop : SQLite (Tauri / osborn-brain)                     │
│      Mobile : SQLite (Capacitor) — Phase G, deferred             │
│      All UI reads/writes hit here first → 0ms responsiveness     │
└──────────────────────────────────────────────────────────────────┘
```

```text
Capture clients
  Safari / Chrome / Telegram / WeChat / Manual clip
        |
        v
PA Cloud canonical ingest
  /api/knowledge-save
  - auth
  - normalize
  - dedupe
  - classify
  - persist
  - queue if needed
        |
        +--> canonical metadata response to clients
        |
        +--> local Obsidian write or queued sync
        |
        +--> future llm-wiki-compatible materialization
```

### Layer Ownership Cheatsheet

| Concern | L1 (Local IDB) | L2 (Supabase) | L3 (Obsidian) |
|---|---|---|---|
| Canonical truth | ❌ | ✅ | ❌ |
| First read in browser | ✅ | ❌ (background revalidate) | ❌ |
| Optimistic write | ✅ (Phase B+) | confirms | ❌ |
| Multi-device durability | ❌ (per-device) | ✅ | ✅ via Obsidian Sync |
| Human-readable archive | ❌ | partial | ✅ |
| Conflict authority | last-writer-wins → outbox | server timestamp wins | passive read |

## Current Base
- `apps/web/app/api/lib/services/knowledge-save.js` owns save orchestration.
- `apps/web/app/api/lib/knowledge/supabase.js` owns duplicate lookup, queue writes, and saved-url persistence.
- `apps/web/scripts/sync-queue.mjs` already materializes queued knowledge into Obsidian.
- `apps/web/app/api/obsidian-write/route.js` already supports safe file and section writes.

## Phase 1 Design
Keep request compatibility. Add response metadata.

Recommended additive response shape:

```json
{
  "ok": true,
  "title": "Article title",
  "folder": "05-knowledge",
  "tags": ["AI"],
  "status": "saved",
  "obsidian_path": "05-knowledge/article-20260420.md",
  "canonical": {
    "id": "uuid",
    "source_url": "https://example.com/article",
    "obsidian_path": "05-knowledge/article-20260420.md",
    "canonical_path": "05-knowledge/article-20260420.md",
    "deep_link_candidates": {
      "web_reader": "/knowledge?open=uuid",
      "source_url": "https://example.com/article"
    }
  },
  "materialization": {
    "status": "saved",
    "sync_status": "materialized",
    "queue_id": null
  },
  "duplicate": null
}
```

For duplicate responses:

```json
{
  "ok": true,
  "status": "duplicate",
  "duplicate": {
    "behavior": "reuse_existing",
    "existing_id": "uuid",
    "existing_obsidian_path": "05-knowledge/article-20260420.md",
    "saved_at": "2026-04-20T10:00:00Z"
  }
}
```

## Standardized Note Metadata
Use additive frontmatter. Do not break current notes.

Recommended baseline:

```yaml
---
id: uuid
type: knowledge-item
source: https://example.com/article
source_path:
source_name:
saved: 2026-04-20
tags: [AI, research]
status: unread
category: knowledge
channel: safari_clipper
canonical_path: 05-knowledge/article-20260420.md
---
```

## Test Strategy
- Service tests:
  - duplicate response includes canonical + duplicate metadata
  - online save returns materialized state
  - offline save returns queue id and pending sync state
- Route tests:
  - response remains backward compatible
  - new metadata appears on both save and duplicate flows
- Follow-up phase:
  - sync queue preserves metadata contract
  - import flow uses same frontmatter shape

## Guardrails
- No DB migration in phase 1.
- No request-contract breakage.
- No fabricated `obsidian://` links until vault-specific inputs exist.
- No client-side assumption that `status` has already changed to `created`.
