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
