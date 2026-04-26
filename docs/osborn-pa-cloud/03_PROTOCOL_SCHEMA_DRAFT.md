# 03 Protocol Schema Draft

This draft names the cross-boundary contracts that should survive refactors.

## Knowledge Save Request

```json
{
  "type": "url",
  "content": "https://example.com/article",
  "channel": "safari_clipper",
  "extracted": {
    "title": "Optional client title",
    "content": "Optional extracted content"
  }
}
```

## Knowledge Save Response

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
    "saved_at": "2026-04-20T10:00:00Z",
    "deep_link_candidates": {
      "web_reader": "/knowledge?open=uuid",
      "source_url": "https://example.com/article",
      "obsidian_path": "05-knowledge/article-20260420.md"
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

## Duplicate Response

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

## Materializer Queue Item

```json
{
  "id": "uuid",
  "status": "pending",
  "source_url": "https://example.com/article",
  "title": "Article title",
  "summary": "One line summary",
  "content": "Markdown content",
  "folder": "05-knowledge",
  "filename": "article-20260420.md",
  "tags": ["AI"],
  "input_type": "article",
  "channel": "telegram"
}
```

## Life OS Link Request

The first implemented Life OS link contract is used when OSBORN PA Shell links
a Goal Skill card to a Calendar Skill time block.

```json
{
  "source": "web",
  "operation": "link_goal_to_event",
  "goal_id": "goal_uuid",
  "event": {
    "date": "2026-04-27",
    "time_start": "14:00",
    "time_end": "15:00",
    "timezone": "Asia/Shanghai"
  },
  "sync_completion": true
}
```

Current implementation:

- SDK: `createLifeLinkPayload`.
- Route: `POST /api/life/links`.
- Service: `linkGoalToEvent`.
- Storage bridge: creates a Notion schedule item and stores initial link
  metadata in event notes until a dedicated link table is introduced.

## Life OS Goal Card State Flow

Goal card completion and archive are intentionally separate:

```text
todo -> done -> achieved/archived
```

- `done`: the card remains visible in its current Goal Skill column with a
  check mark and an archive/achievement affordance.
- `achieved` or `archived`: the card leaves active planning and becomes part of
  review/history.
- Completion sync to Calendar Skill should use link records and should not
  mutate unrelated calendar events.

## Life OS Priority Resolver Response

Morning Focus and future review surfaces should call a shared priority resolver
instead of reimplementing ranking in the UI.

Request shape:

```json
{
  "source": "web",
  "surface": "morning_focus",
  "horizons": ["today", "tomorrow", "this_week"],
  "timezone": "Asia/Shanghai",
  "limit": 3,
  "refresh": true
}
```

Response shape:

```json
{
  "ok": true,
  "generated_at": "2026-04-26T08:30:00+08:00",
  "priorities": [
    {
      "rank": 1,
      "goal_id": "goal_today_uuid",
      "horizon": "today",
      "title": "Finish Life OS PRD",
      "reason": "Today priority with active schedule pressure",
      "score": 0.92
    },
    {
      "rank": 2,
      "goal_id": "goal_tomorrow_uuid",
      "horizon": "tomorrow",
      "title": "Prepare Mac mini sync plan",
      "reason": "Next-day planning item",
      "score": 0.74
    }
  ]
}
```

An empty `priorities` array means Morning Focus should hide. The contract is
additive: current implementations can compute this from existing goal columns,
and future implementations can add explicit priority scores or AI explanations.

## Note Frontmatter Baseline

```yaml
---
id: uuid
type: knowledge-item
source: https://example.com/article
source_name: example.com
saved: 2026-04-20
tags: [AI, research]
status: unread
category: knowledge
channel: safari_clipper
source_type: webpage
canonical_path: 05-knowledge/article-20260420.md
root_label: 05-knowledge
---
```
