# 06 API and MCP Contracts

## Authentication

- Private pages: validated Supabase Auth user with refreshed SSR cookies.
- Knowledge and command APIs: `Authorization: Bearer <INBOX_TOKEN>`.
- Cron endpoints may also accept `CRON_SECRET` where implemented.

## Life OS APIs

- `/api/life/calendar/*` future canonical path family for Calendar Skill.
- `/api/life/goal/*` future canonical path family for Goal Skill.
- `/api/life/goals` future canonical path for goals.
- `/api/life/tasks` future canonical path for tasks.
- `/api/life/events` future canonical path for calendar events.
- `/api/life/reviews` future canonical path for daily/weekly reviews.
- `/api/life/action-items` future canonical path for action items.
- `/api/life/rollover` future canonical path for Beijing-time horizon rollover.
- `/api/life/priorities` future canonical path for Morning Focus and review
  priority resolution.
- `/api/life/commands` future canonical path for normalized web, mobile, bot,
  and voice commands.
- `/api/life/links` initial canonical path for goal-event relationships.
  `POST operation=link_goal_to_event` is implemented as the first contract.

Current code still uses older endpoints such as `/api/notion-goals`,
`/api/notion-schedule`, `/api/auto-gantt`, and `/api/auto-shift` for most
Life OS operations. New Life OS contracts should be introduced behind
`/api/life/*` without breaking the existing endpoints.

Direct routes:

- `/calendar`: full Calendar Skill UI.
- `/goal`: full Goal Skill UI.
- `/morning`: Morning Focus / 晨间曜市 UI.
- `/`: OSBORN PA Shell composition UI.

The direct routes should use stable Life OS APIs. The shell should not reach
into private component state to link Calendar and Goal.

## Life OS Command Contract Draft

```json
{
  "source": "telegram",
  "input_type": "text",
  "text": "今天完成写 PRD",
  "timezone": "Asia/Shanghai",
  "context": {
    "surface": "bot",
    "device": "mobile"
  }
}
```

Expected normalized action:

```json
{
  "ok": true,
  "action": "complete_goal",
  "entity_type": "goal",
  "entity_id": "goal_uuid",
  "reply": "已完成：写 PRD"
}
```

Telegram, Feishu, mobile voice, and web keyboard actions should converge on this
kind of canonical command contract.

## Goal-Schedule Link Contract

Create a link by dragging a goal into schedule:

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

Response:

```json
{
  "ok": true,
  "operation": "link_goal_to_event",
  "goal_id": "goal_uuid",
  "event_id": "event_uuid",
  "link_id": "goal_uuid:event_uuid",
  "sync_completion": true,
  "event": {
    "id": "event_uuid",
    "title": "Write PRD",
    "date": "2026-04-27"
  }
}
```

Implementation status:

- Shared SDK validator: `createLifeLinkPayload`.
- API route: `POST /api/life/links`.
- Service: `linkGoalToEvent` creates the schedule item and stores link metadata
  in event notes.
- Completion sync service exists as a backend primitive; UI wiring is a later
  phase.

## Morning Focus Priority Contract Draft

Morning Focus should query a shared resolver so web, mobile, Telegram, Feishu,
and future agents agree on the same priority answer.

Request:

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

Response:

```json
{
  "ok": true,
  "priorities": [
    {
      "rank": 1,
      "goal_id": "goal_uuid",
      "horizon": "today",
      "title": "Finish Life OS docs",
      "reason": "Highest active today goal",
      "score": 0.9
    }
  ],
  "hide_surface": false
}
```

When no active weekly candidates exist, return `priorities: []` and
`hide_surface: true`. This should be a read contract first; later it may accept
feedback signals such as "pin", "not now", or "promote".

## Calendar Skill Contract Draft

Create or update calendar objects through a future canonical Calendar Skill API:

```json
{
  "source": "web",
  "object_type": "task",
  "title": "Draft Life OS architecture",
  "start_at": "2026-04-27T14:00:00+08:00",
  "end_at": "2026-04-27T15:00:00+08:00",
  "timezone": "Asia/Shanghai",
  "side_panel": true
}
```

Calendar Skill must accept events, tasks, agendas, and time blocks without
requiring a goal link. Goal links are optional relationships.

## Goal Skill Contract Draft

Goal Skill should expose goal/action operations independently:

```json
{
  "source": "web",
  "operation": "complete_goal",
  "goal_id": "goal_uuid",
  "state": "done"
}
```

Archive/achievement is a separate operation:

```json
{
  "source": "web",
  "operation": "archive_goal",
  "goal_id": "goal_uuid",
  "archive_as": "achieved"
}
```

This preserves the two-step card flow: check completion first, archive or
achieve second.

## Agent APIs

- `/api/portal`
- `/api/agents`
- `/api/skills`
- `/api/providers`
- `/api/voice`

Current code includes `portal-agents`, `portal-history`, `portal-save`,
`portal-translate`, and voice command routes.

## Knowledge / Brain APIs

Current PA Cloud knowledge API surface:

- `POST /api/knowledge-save`
- `GET /api/knowledge-list`
- `GET /api/knowledge-content`
- `PATCH /api/knowledge-read`
- `POST /api/knowledge-digest-article`
- `POST /api/knowledge-translate`
- `POST /api/knowledge-tts`
- `POST /api/knowledge-sync`
- `GET /api/knowledge-digest`
- `GET /api/knowledge-stats`
- `POST /api/knowledge-extract`
- `POST /api/obsidian-write`
- `GET /api/obsidian-write/health`
- `GET /api/clipper-safari-health`

## Future MCP / Brain Boundary

The future OSBORN Brain module should receive stable contracts for:

- Brain API
- Reader
- Knowledge Store
- Memory / llm-wiki / LightRAG
- Review Queue

Do not expose raw `saved_urls` or vault file paths as the only integration API.

## Skill Interface Principle

Skills should wrap capability domains, not replace them.

Preferred layering:

```text
Product Capability
  -> Stable Contract
  -> Skill / Agent Interface
```

Examples:

- Life OS capability: `/api/life/*` contracts, with planner/review/schedule
  skills operating on those contracts.
- Knowledge Reader capability: `/api/knowledge-*` contracts, with reader,
  digest, translation, and review skills operating on those contracts.
- Capture Edge capability: `/api/knowledge-save` contract, with clipper
  diagnostics and capture-router skills operating on that contract.
- Local Materializer capability: `articles_queue` and materialization state,
  with materializer-debug and recovery skills operating on that contract.
