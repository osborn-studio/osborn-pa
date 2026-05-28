# Recurring Agenda Delete and Never-End Rules

Date: 2026-05-28

## Context

Calendar Agenda supports daily and weekly recurring creation. The current
implementation is an expanded-event MVP: each occurrence is stored as an
ordinary schedule event, rather than as one parent RRULE event with virtual
instances.

This keeps the Notion/Supabase compatibility path simple, but recurring delete
must still behave like users expect from Google Calendar.

## Product Rules

### Creation

When recurrence is enabled, the create modal offers:

- `结束日期`
- `永不结束`

`永不结束` does not create infinite rows. It expands to the next 12 months, with
the existing `RECURRENCE_LIMIT` cap of 120 occurrences.

Each generated occurrence stores an additive metadata marker in `notes`:

```md
<!-- osborn:schedule-recurrence {...} -->
```

The marker includes:

- `id`: recurrence group id
- `frequency`: `daily` or `weekly`
- `endMode`: `date` or `never`
- `startDate`
- `endDate` when a real end date exists
- `generatedUntil`
- stable matching fields: title, start/end time, category
- `occurrenceDate`

This avoids schema churn while preserving a migration path to first-class
`recurrence_rule` later.

### Delete

For recurring events, delete follows the Google Calendar model:

- `仅此日程`
- `此日程及后续`
- `整个重复系列`

Matching order:

1. Prefer `recurrenceId` from the notes marker.
2. Fall back to `title + timeStart + timeEnd + category` for older expanded
   duplicate events.

`此日程及后续` deletes events in the same group whose date is greater than or
equal to the selected occurrence date.

`整个重复系列` deletes events in the same group across the generated range.

## Current Boundary

Deletion is still implemented by deleting expanded child events one by one via
`DELETE /api/notion-schedule?id=...`. There is no parent recurrence row yet.

Future upgrade path:

- Add first-class `recurrence_rule`, `recurrence_id`, and exception handling.
- Treat occurrence edits as exceptions rather than independent events.
- Support Google-style edit scopes: only this, this and following, all events.
