# 00 Terminology Consistency

## Canonical Names

| Term | Use | Avoid |
| --- | --- | --- |
| OSBORN PA Cloud | The canonical cloud memory and command layer | tidecalendar-web as product name |
| osbornpa.com | Public deployed web surface and API host | humaner as the whole system |
| Life OS | Goals, tasks, schedule, reviews, action items | calendar-only app |
| Calendar Skill | Independent Life OS scheduling module, reachable as `/calendar` | treating calendar as only a goal projection |
| Goal Skill | Independent Life OS goal and action board module, reachable as `/goal` | treating goals as calendar-only tasks |
| OSBORN PA Shell | Unified command surface that composes Calendar Skill, Goal Skill, Reader, and AI tools | mixing all module internals in one page |
| PlanWay-style Workspace | Integrated planning shell where goal cards and calendar time blocks link through contracts | copying Planyway/Trello storage semantics directly |
| Morning Focus | Morning priority surface that highlights the most important active goals across today, tomorrow, and this week | a static morning-only widget that only reads today's first card |
| Priority Resolver | Shared Life OS selector that ranks active goal candidates for Morning Focus, review, bots, and future AI planning | hard-coded UI sorting inside a page component |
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
| `scheduled` | A goal, task, or agenda item has an explicit time block or due date. |
| `done` | User has checked an item as complete, but it may still wait for archive/achievement. |
| `achieved` | User has promoted a completed goal to achievement/history. |
| `archived` | Item is removed from active planning but remains available for review/history. |

## Product Boundary Rule

PA Cloud owns identity, dedupe, classification, canonical paths, history, and
sync contracts. Obsidian owns the local human-readable surface. Capture clients
only capture content and show status.

## Life OS Skill Boundary Rule

Calendar Skill and Goal Skill are first-class Life OS modules. Each can be used
directly through its own route and can evolve independently. OSBORN PA Shell
combines them through explicit link contracts such as `goal_event_links`,
`goal_task_links`, shared status vocabulary, and drag/drop intent payloads.

Do not collapse Calendar into Goal, and do not collapse Goal into Calendar.
Their product experience should feel connected, but their engineering contracts
must remain separable.

## Morning Focus Rule

Morning Focus is part of the OSBORN PA Shell, not a separate source of truth. It
queries the current Goal Skill pool across `today`, `tomorrow`, and
`this_week`, excludes completed or archived records, and displays up to three
ranked priorities. If the current week has no active goal candidates, the
surface should hide instead of showing filler content.

The initial resolver can be deterministic: pick the strongest available
candidate per horizon in the order today, tomorrow, then this week. Later
versions may add explicit priority score, due date pressure, review history, or
AI ranking, but the UI should call a shared resolver rather than duplicating
priority logic.
