# 34 — Outbox heartbeat: 30 s → 5 min

**Version:** 0.1.0
**Date:** 2026-05-18
**Status:** Approved (Osborn 2026-05-18, selected option A)
**Touches:** `apps/web/components/OutboxReplay.jsx`,
`apps/web/__tests__/outbox-heartbeat.test.js` (NEW)

---

## TL;DR

Bump the foreground outbox-replay heartbeat interval from **30 seconds**
to **5 minutes**. Every other replay trigger (immediate-on-save, plus
the four event-driven triggers — `online`, `pageshow`,
`visibilitychange`, `focus`) is unchanged.

## Why

Osborn was actively editing the calendar (changing the "回家" agenda
from `category: "work"` to `category: "event"`) when 2 PATCH requests
ended up in the outbox dead-letter with `Failed to fetch`. While
investigating, he framed the root cause as "the system is auto-syncing
every few seconds and that's stepping on my edits."

The investigation found:

- The endpoint is healthy (CORS preflight 204; PATCH responds; both
  failing IDs exist; ~1.1 s round-trip)
- There is **no read-side polling** at all — schedule views only
  refetch on mount, focus, and after user-driven mutations
- The only thing close to "constant sync" is the
  `OutboxReplay.HEARTBEAT_MS = 30_000` heartbeat that retries
  pending outbox entries every 30 seconds

`Failed to fetch` is a browser-level network error (fetch couldn't
complete the request at all — typically a brief network drop, a
backgrounded tab, or a service worker race). Heartbeat frequency
does **not** cause this class of error. But the user's UX perception
is still real: a 30-second heartbeat means an edit-and-retry cycle
during a flaky network could fire 4-6 times per minute, which feels
like "constant sync" even when each individual fire short-circuits.

Bumping to 5 min:

- Invisible during interactive editing (one fire per 5 min, almost
  always after the user has paused)
- Still short enough that a failed edit doesn't sit unsent if `online`
  / `focus` events both fail to fire (the residual case the heartbeat
  exists for)
- Saves ~580 short-circuit syscalls per browser tab per day

## What's NOT changing

| Trigger | Status | Why |
|---|---|---|
| Immediate flush after every save / add / delete | ✅ unchanged | Without it, the user wouldn't see their edit go through within seconds — bad UX |
| `online` event (network came back) | ✅ unchanged | The primary "natural" retry trigger |
| `pageshow` (iOS PWA restored from app switcher) | ✅ unchanged | iOS Safari's only reliable focus signal |
| `visibilitychange` (tab refocused) | ✅ unchanged | Desktop's natural retry trigger |
| `focus` (window got focus) | ✅ unchanged | Safari iOS PWA fallback |
| `setInterval` heartbeat | **30 s → 5 min** | This PR |
| Background Sync (Chromium SW tag) | ✅ unchanged | Browser-controlled, fires when the tab is closed |

## Why not 30 minutes (Osborn's original proposal)?

30 min would mean a failed edit sits unsent for 30 min in the rare
case where:
- The user makes an edit
- Network is briefly down
- All event-driven triggers (`online`, `focus`, `visibilitychange`)
  fail to fire for some reason (iOS Safari edge cases do exist)

5 min keeps that worst-case bounded while still being a 10× quieter
heartbeat than before. If 5 min turns out to still feel too aggressive
during marathon editing sessions, bumping to 15 min is a one-line
revisit.

## Rollback

Single-line revert of `HEARTBEAT_MS` constant in `OutboxReplay.jsx`.
The structural test in `outbox-heartbeat.test.js` will fail on revert
to the old 30s value, which is intentional — forces a deliberate
conversation rather than a silent regression.

## Test plan

`__tests__/outbox-heartbeat.test.js` — 4 structural assertions:

| Assertion | Why |
|---|---|
| `HEARTBEAT_MS` equals `5 * 60 * 1000` (literal source match) | Pins the new value |
| `HEARTBEAT_MS` is NOT `30_000` | Regression guard against the old value |
| `setInterval` is still wired to `HEARTBEAT_MS` (not a hardcoded literal) | Prevents drift between the constant and its use |
| The 4 event-driven triggers are all still present | Heartbeat stays a fallback, not the primary |

Full suite: **680 / 680 passing**.
