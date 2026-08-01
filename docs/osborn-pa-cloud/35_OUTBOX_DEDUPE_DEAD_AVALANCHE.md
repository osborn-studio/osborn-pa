# 35 — Outbox Dead-Entry Dedupe + Single-Flight Replay Lock

**Version:** 0.1.0
**Date:** 2026-05-18
**Status:** Approved (Osborn triaged 2026-05-18, evidence: browser console screenshot)
**Touches:**
- `apps/web/lib/local/outbox.js` (edit)
- `apps/web/__tests__/outbox.test.js` (edit — +5 assertions)

---

## 0. TL;DR

User reported an avalanche of `net::ERR_INSUFFICIENT_RESOURCES` in the
browser console plus one `notion-goals 500`. Two compounding bugs:

1. **`outbox.enqueue` only deduped `pending` entries**, never `dead`
   ones. On flaky networks, the same record edited N times
   accumulated N dead rows.
2. **`outbox.replay` had no concurrency guard.** When the user (or our
   recovery script) bulk-retried, the heartbeat + focus event + retry
   burst could each spawn parallel replay loops. Each loop processes
   serially, but multiple concurrent loops together open dozens of
   sockets → Chrome trips `ERR_INSUFFICIENT_RESOURCES`.

This PR fixes both. No API change, no UI change, fully backward
compatible.

---

## 1. Root cause — the avalanche

### How dozens of dead entries piled up for one record

Old `enqueue`:
```js
const existing = await db.table('outbox')
  .filter((row) => row.status === OUTBOX_STATUS.pending && row.dedupe_key === key)
  .first();
```

So:
1. User edits goal X over flaky wifi → enqueue creates row A (pending)
2. 3 retry attempts all fail → row A moves to `status='dead'`
3. User edits goal X again → enqueue queries pending-only → finds nothing → **inserts row B**
4. Same fail loop → row B goes dead too
5. Repeat 30 times → 30 dead rows for goal X

The recovery snippet I gave Osborn in the previous turn called
`out.retry(seq)` on all 30 entries in a tight loop, which moved them
all to `pending` simultaneously. Some background trigger fired
`outbox.replay()` and the heartbeat fired too — multiple concurrent
replays each iterated the pending list and opened parallel fetches.
Chrome's per-domain socket pool is small (~6 in practice). 30+
concurrent attempts → `ERR_INSUFFICIENT_RESOURCES` and the one or two
that did get a socket overwhelmed Supabase's connection pool → 500.

### What the user saw

Browser Console:
```
Failed to load resource: the server responded with a status of 500 ()  notion-goals:1
PATCH https://osbornpa.com/api/notion-schedule?id=a020164a-... net::ERR_INSUFFICIENT_RESOURCES
PATCH https://osbornpa.com/api/notion-goals?id=aba3cabc-...    net::ERR_INSUFFICIENT_RESOURCES
PATCH https://osbornpa.com/api/notion-goals?id=aba3cabc-...    net::ERR_INSUFFICIENT_RESOURCES  ← same id 25× more
...
```

Verified post-deploy: probing the same IDs with `curl PATCH` returned
clean `200`s (records exist, server healthy). The error was 100%
client-side socket exhaustion triggered by the duplicate dead-entry
storm.

## 2. Fix #1 — coalesce DEAD entries on enqueue

```js
const existing = await db.table('outbox')
  .filter((row) =>
    (row.status === OUTBOX_STATUS.pending || row.status === OUTBOX_STATUS.dead)
    && row.dedupe_key === dedupeKey,
  )
  .first();

if (existing) {
  const wasDead = existing.status === OUTBOX_STATUS.dead;
  const merged = {
    ...existing,
    request: shallowMergePayload(existing.request, request),
    status: OUTBOX_STATUS.pending,
    attempts: wasDead ? 0 : existing.attempts,  // fresh 3-attempt budget
    last_attempt_at: null,
    last_error: null,
    updated_at: now,
  };
  await db.table('outbox').put(merged);
  resultSeq = existing.seq;
  return;
}
```

Rationale for resetting `attempts` to 0 when reviving a dead entry:
the user is, by definition, signalling intent to retry by re-editing
the same record. The previous failure budget is moot — the body has
changed.

## 3. Fix #2 — single-flight replay lock

```js
let _replayInFlight = null;

export async function replay(opts = {}) {
  if (_replayInFlight) return _replayInFlight;
  _replayInFlight = _replayImpl(opts).finally(() => { _replayInFlight = null; });
  return _replayInFlight;
}
```

Concurrent callers (heartbeat, focus event, user-triggered burst,
console snippet) now share the same in-flight promise. Each entry is
fetched exactly once per replay cycle, no matter how many callers ask.

Trade-off: a caller that wanted "force fresh replay now even if one is
running" no longer gets a separate run. In practice this is fine —
the running replay will pick up any newly-enqueued entries via the
fresh `listPending()` it does internally.

## 4. Tests

| Test | Guards |
|---|---|
| `coalesces DEAD entries — same ref_id merges` | Fix #1 happy path |
| `avalanche guard: 30 edits over flaky network → 1 row, not 30` | Fix #1 — the exact bug from the screenshot |
| `concurrent replay() calls share one in-flight promise` | Fix #2 — same returned object, fetcher called N times not N×M |
| `after replay finishes, next replay runs fresh` | Fix #2 — no permanent lock |

Plus the existing 16 tests still pass — the changes are
strictly-additive on the public API.

Full suite: **684 / 684 passing** (was 679 before this PR).

## 5. Why this is NOT a Notion / Supabase / Vercel issue

User raised the question whether to "abandon Notion and migrate to
Supabase". Important fact: the system is **already on Supabase
canonical mode** (`LOCAL_FIRST_CANONICAL=enabled` in prod env). The
route names `/api/notion-schedule` and `/api/notion-goals` are
compatibility shims that internally hit Supabase, with Notion only
written-through as a best-effort mirror. The errors were entirely
client-side socket exhaustion; the server returned `200`s when
probed directly.

The Notion mirror's residual presence is itself a follow-up audit item
("can we safely turn off the Notion mirror writes?") — but it has no
bearing on this avalanche bug.

## 6. Rollback

Single-file revert of `lib/local/outbox.js`. The two test cases would
fail but no production behaviour change.

## 7. Operator action after deploy

If a user's IndexedDB still contains the historical pile of dead-
letter duplicates (this fix only prevents new ones), they should run
the deduped-cleanup snippet (which the previous turn shipped to
Osborn) once. The snippet:

1. Groups dead-letter by `entity:op:ref_id`
2. Keeps the newest entry per group
3. Discards the rest
4. Retries the keepers serially with 1s spacing

Going forward, the fixes in this PR mean the duplicate accumulation
can't recur.
