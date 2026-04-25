# 00 Terminology Consistency

## Canonical Names

| Term | Use | Avoid |
| --- | --- | --- |
| OSBORN PA Cloud | The canonical cloud memory and command layer | tidecalendar-web as product name |
| humaner.me | Public deployed web surface and API host | humaner as the whole system |
| Life OS | Goals, tasks, schedule, reviews, action items | calendar-only app |
| Knowledge Reader | The current reader UI inside PA Cloud | Obsidian reader |
| Brain Adapter | Boundary layer between PA Cloud and future OSBORN Brain / Osbone | browser-owned brain |
| Local Materializer | Mac mini worker that writes canonical records into Obsidian | clipper writes vault |
| Canonical Record | Cloud-owned saved knowledge row, usually `saved_urls` | local file as source of truth |
| Canonical Path | Cloud-owned desired materialized path | client-side folder guess |
| Materialization | Writing cloud state into local Markdown and attachments | save status |

## Status Vocabulary

| Status | Meaning |
| --- | --- |
| `saved` | Cloud accepted the record and local write succeeded immediately. |
| `queued` | Cloud accepted the record and local materialization is pending. |
| `duplicate` | Cloud found an existing non-archived canonical record. |
| `materialized` | Local durable representation is up to date. |
| `pending_sync` | Local materialization is waiting for the Mac mini worker or sync endpoint. |
| `already_exists` | Duplicate flow reuses an existing canonical record. |

## Product Boundary Rule

PA Cloud owns identity, dedupe, classification, canonical paths, history, and
sync contracts. Obsidian owns the local human-readable surface. Capture clients
only capture content and show status.
