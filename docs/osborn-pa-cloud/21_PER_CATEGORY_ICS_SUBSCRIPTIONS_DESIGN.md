# 21 Per-Category iCalendar Subscriptions

**Version:** 0.1.0
**Date:** 2026-05-14
**Status:** Approved (Osborn requested 2026-05-14)
**Related:** `15_CHANGELOG.md`, `apps/web/app/api/calendar.ics/route.js`,
`apps/web/components/TideCalendar.jsx` (SettingsPanel)

---

## 0. TL;DR

`osbornpa.com` exposes one iCalendar endpoint today:

```
GET /api/calendar.ics?token=<INBOX_TOKEN>
```

When Osborn subscribes to it from Google Calendar / Apple Calendar /
Feishu / Lark / 钉钉, **every** category — Work, Event, Family — lands
under a single calendar tinted one colour. Google Calendar specifically
lets the user paint each subscription a different colour, so we can
unlock visual category-at-a-glance simply by exposing per-category ICS
endpoints.

Ship four URLs:

| URL | Calendar name | Suggested colour |
|---|---|---|
| `/api/calendar.ics?token=…` | OSBORN 日程 | — (existing, unchanged) |
| `/api/calendar.ics?token=…&category=work` | OSBORN · Work | 🟠 Orange |
| `/api/calendar.ics?token=…&category=family` | OSBORN · Family | 🟢 Green |
| `/api/calendar.ics?token=…&category=event` | OSBORN · Event | 🟡 Yellow |

Per-category caches are separate so each variant's Vercel KV miss is
independent. The combined URL still works exactly as before (no breaking
change to existing subscribers).

---

## 1. Why

Google Calendar gives each external subscription a single colour
selectable by the user. Apple Calendar / Feishu / 钉钉 behave similarly
— one colour per subscribed calendar. The single-URL design forces every
category to share that colour, defeating the visual "Work blue / Event
amber / Family teal" intent baked into the in-app UI.

Splitting into per-category endpoints lets Osborn subscribe **all four**
URLs (one combined + three filtered) and pick distinct colours per
calendar in his external client. He can also subscribe to **just one**
category (e.g. "Family-only" calendar on his partner's phone) without
exposing the other two streams.

---

## 2. Industry pattern

Multi-feed iCalendar is the standard pattern for "calendar layers":

| Product | Pattern |
|---|---|
| Google Calendar (account-owned) | each calendar = one URL; user composes layers locally |
| Apple Calendar | same |
| Outlook | same |
| Productive / Asana / GitHub | filter via `project=`, `repo=`, etc. query params on the ICS URL |

Our `?category=work` query-param style matches GitHub's convention
(`https://github.com/calendar/events.ics?repo=foo`).

---

## 3. API contract

### 3.1 Endpoint

```
GET /api/calendar.ics?token=<CALENDAR_FEED_TOKEN>[&category=<work|family|event>]
```

- `token` — the dedicated, revocable `CALENDAR_FEED_TOKEN` (2026-07-14
  credential split). The shared inbox token is public via the browser
  bundle and no longer unlocks the feed; the privileged integration token
  is never placed in URLs. Subscription URLs are produced for the
  logged-in owner by `GET /api/calendar-feed-urls` (Settings → 日历订阅).
  Existing subscriptions created with the old inbox token return 401 and
  must be replaced with the new URLs from Settings.
- `category` — **optional**, case-insensitive. Valid values:
  `work | family | event`. Anything else (including empty) → 400.
- Absence of `category` → existing combined behaviour.

### 3.2 Response headers

| Variant | `X-WR-CALNAME` | `COLOR` | `X-APPLE-CALENDAR-COLOR` | `Content-Disposition` filename |
|---|---|---|---|---|
| combined | `OSBORN 日程` | `teal` | `#5DAFB8` | `humaner.ics` |
| work | `OSBORN · Work` | `orange` | `#F4A03F` | `humaner-work.ics` |
| family | `OSBORN · Family` | `green` | `#34A853` | `humaner-family.ics` |
| event | `OSBORN · Event` | `yellow` | `#F4C430` | `humaner-event.ics` |

The two color hints (`COLOR` and `X-APPLE-CALENDAR-COLOR`) are both
emitted because:
- `COLOR` is RFC 7986 §5.9 — Apple Calendar reads it as a hint.
- `X-APPLE-CALENDAR-COLOR` is the older Apple-specific extension still
  honoured by macOS / iOS.
- Google Calendar ignores both — the user picks colour in GCal UI. That
  is fine; the suggested colour shows up in our own Settings panel as a
  visual chip so the user knows what to pick.

### 3.3 Caching

Vercel KV keys split per variant so a cold cache for `work` does not
warm `family` and vice versa:

| Variant | KV key |
|---|---|
| combined | `humaner:ics:cache` (existing — unchanged) |
| work | `humaner:ics:cache:work` |
| family | `humaner:ics:cache:family` |
| event | `humaner:ics:cache:event` |

TTL stays at 1h. Notion is queried once per variant per hour at most.
No batched-fetch optimisation in v1 — Notion's free tier easily handles
4 sequential `databases.query` calls per hour.

### 3.4 Filter semantics

The filter compares Notion's `Category` select value (always one of
`Work | Event | Family`, capitalised) case-insensitively to the query
param. Events with no category or with an unknown category (e.g.
"Personal" leaking from a partial migration) are **excluded from every
filtered URL but included in the combined URL**, so the user can never
"lose" an event by switching to a filtered calendar.

### 3.5 Backward compatibility

- Existing subscribers of `/api/calendar.ics?token=…` (no `category`)
  see no change in output. Same calendar name, same KV cache key, same
  events.
- All four endpoints share the same `INBOX_TOKEN` — no new secret to
  rotate.

---

## 4. UI changes — SettingsPanel

The single subscription URL block (currently a one-line `<code>`) grows
into a 4-row list:

```
┌─────────────────────────────────────────────────────────┐
│ 📅 日历订阅                                              │
│                                                          │
│ ● 全部 (combined)        teal                            │
│ https://osbornpa.com/api/calendar.ics?token=…    [📋 复制]│
│                                                          │
│ 🟠 工作 Work             orange                          │
│ https://osbornpa.com/api/calendar.ics?token=…&category=work [📋]│
│                                                          │
│ 🟢 家庭 Family           green                           │
│ https://osbornpa.com/api/calendar.ics?token=…&category=family [📋]│
│                                                          │
│ 🟡 事件 Event            yellow                          │
│ https://osbornpa.com/api/calendar.ics?token=…&category=event [📋]│
│                                                          │
│ GCal / Apple / 钉钉 / 飞书 都可以订阅。建议给每条        │
│ 链接配建议颜色，方便一眼区分。                            │
└─────────────────────────────────────────────────────────┘
```

Each row:
- Color chip (left)
- Label + suggested colour name
- URL in `<code>`, monospace, ellipsis-truncated
- **Copy button** that copies the full URL to clipboard via
  `navigator.clipboard.writeText()` with a 2-second "已复制" toast

Token rendering: when `inboxToken` is empty (rare — only happens to
unauthenticated visitors who shouldn't see Settings anyway), the URL
shows `token=INBOX_TOKEN` placeholder so the user understands the shape.

---

## 5. Implementation outline

### 5.1 Route changes (`route.js`)

```js
const VARIANTS = {
  all:    { kv: "humaner:ics:cache",        name: "OSBORN 日程",   color: "teal",   apple: "#5DAFB8", file: "humaner.ics" },
  work:   { kv: "humaner:ics:cache:work",   name: "OSBORN · Work", color: "orange", apple: "#F4A03F", file: "humaner-work.ics" },
  family: { kv: "humaner:ics:cache:family", name: "OSBORN · Family", color: "green", apple: "#34A853", file: "humaner-family.ics" },
  event:  { kv: "humaner:ics:cache:event",  name: "OSBORN · Event",  color: "yellow", apple: "#F4C430", file: "humaner-event.ics" },
};

function parseVariant(searchParams) {
  const raw = (searchParams.get("category") || "").toLowerCase();
  if (!raw) return { ok: true, key: "all", config: VARIANTS.all };
  if (raw in VARIANTS && raw !== "all") return { ok: true, key: raw, config: VARIANTS[raw] };
  return { ok: false, error: "invalid_category", valid: Object.keys(VARIANTS).filter(k => k !== "all") };
}

function filterByCategory(events, variantKey) {
  if (variantKey === "all") return events;
  const target = variantKey;
  return events.filter(e => (e.category || "").toLowerCase() === target);
}
```

`fetchEvents()` is unchanged. The variant slicing happens in-memory
right after fetch (or right after cache hit, but since cache stores
already-rendered ICS, the cache itself is per-variant).

`buildICS(events, config)` adds two new header lines:
```
COLOR:${config.color}
X-APPLE-CALENDAR-COLOR:${config.apple}
```

### 5.2 SettingsPanel changes (`TideCalendar.jsx`)

Replace the inline `<code>` block with a small list. Add `useState` for
the "copied" feedback (which row just got copied + 2s timeout).

No new component file — the change fits within `SettingsPanel`. Helper
constants:
```js
const CALENDAR_FEEDS = [
  { key: "all",    label: "全部",    chip: "#5dafb8", suggested: "teal"   },
  { key: "work",   label: "工作 Work",   chip: "#F4A03F", suggested: "orange" },
  { key: "family", label: "家庭 Family", chip: "#34A853", suggested: "green"  },
  { key: "event",  label: "事件 Event",  chip: "#F4C430", suggested: "yellow" },
];
```

Each row is generated by mapping `CALENDAR_FEEDS`. Single component,
no extraction needed.

---

## 6. Test plan

### 6.1 Unit tests

Extend `__tests__/calendar-ics.test.js` (or new file) covering:

- `filterByCategory` for each variant:
  - `all` → identity
  - `work` → only Work events
  - `family` → only Family
  - `event` → only Event
  - mixed/unknown categories excluded from filtered
  - case-insensitive match
- `parseVariant`:
  - absent → all
  - `work` / `WORK` / `Work` → work
  - `bogus` → 400 with valid list
- Header generation:
  - all variants emit `COLOR:` + `X-APPLE-CALENDAR-COLOR:`
  - calendar name varies per variant
  - filename varies per variant

### 6.2 Structural tests

New `__tests__/per-category-ics-subscriptions.test.js`:
- Route source exports a `VARIANTS` config with the four expected keys.
- Cache keys are distinct across variants.
- SettingsPanel renders `CALENDAR_FEEDS` array of length 4.
- Copy button invokes `navigator.clipboard.writeText` (regex on source).

### 6.3 Manual verification (after deploy)

1. `curl -fI 'https://osbornpa.com/api/calendar.ics?token=…'` → 200, name OSBORN 日程, no `COLOR` header (still works, backward-compat)
2. `curl 'https://osbornpa.com/api/calendar.ics?token=…&category=work' | head -20` → contains `X-WR-CALNAME:OSBORN · Work`, `COLOR:orange`
3. Same for family / event
4. Bogus `?category=foo` → 400
5. Open Settings panel → 4 rows visible with copy buttons; clicking copy populates clipboard
6. Subscribe each URL in GCal → 4 separate calendars appear; user can pick colors

---

## 7. Risks & mitigations

| Risk | Mitigation |
|---|---|
| GCal ignores `COLOR` header → user must pick colour manually | Document the suggested colour in the Settings panel chip — UX nudge, not enforcement |
| Notion API rate limit if all 4 caches cold-miss simultaneously | Free tier handles ~3 req/sec; 4 sequential queries are <2s total. Acceptable. |
| User subscribes to combined + 3 filtered → events appear thrice in GCal | Document in Settings: "subscribe one of (combined) OR (the three filtered), not both" |
| Token reuse — same token grants access to all 4 endpoints | By design; same secret already grants access to everything else under `/api`. Per-URL revocation is not in scope. |
| Apple's `X-APPLE-CALENDAR-COLOR` value format | Hex string with `#` prefix — verified against Apple's published format docs |

---

## 8. Out of scope

- Per-URL token rotation (4 distinct secrets) — single shared token unchanged
- Time-window query params (e.g. `?past=30&future=90`) — keep current 30/90 window
- Subscribe-via-OAuth flow — not requested
- Custom calendar names — locked to the four constants above
- Email reminder emission — separate feature
