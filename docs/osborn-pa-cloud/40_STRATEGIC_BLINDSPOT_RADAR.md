# 40 — Strategic Blindspot Radar Runbook

Operations companion to the strategic-radar feature (design doc §4–§8;
gap report P4–P9). Covers architecture, the two-gate auth model, the
deployment checklist, the (design-only) scheduling plan, data retention,
and failure recovery.

Source of record for the moving parts:

- Migration: `supabase/migrations/20260712000000_strategic_radar.sql`
- Rollback: `supabase/migrations/20260712000000_strategic_radar.rollback.sql`
- Auth helpers: `apps/web/app/api/lib/strategic-radar/auth.js`
- Ingest / queue: `apps/web/app/api/lib/strategic-radar/ingest.js`
- Mac mini worker: `apps/web/scripts/strategic-radar-worker.mjs`
- Page: `apps/web/app/strategic-radar/page.js` (link from `/today`)

## Architecture overview

```
osborn-skill-catalog Skill                Mac mini local worker            PA Cloud (Vercel)              Supabase
strategy.strategic-blindspot-radar        strategic-radar-worker.mjs
  · Python stdlib, runs on the Mac mini      · claims oldest queued run       POST /api/strategic-radar/    5 tables, RLS "own <table>":
  · scans local sessions / memories /        · invokes the Skill locally      ingest (machine token)          strategic_radar_signals
    repo activity via stable cursors         · POSTs validated payload  ───▶  · idempotent upsert          ───▶  strategic_radar_snapshots
  · emits validated ingest JSON              · never scans FS on Vercel       · sets terminal run status         strategic_radar_insights
                                                                                                                strategic_radar_decisions
                                                                              GET  …/current  …/history          strategic_radar_runs
                                                                              POST …/decisions  …/run
                                                                                     │
                                                                                     ▼
                                                                            /strategic-radar page
                                                                            (session-only browser)
```

`strategic_radar_runs` **is** the queue. The "run now" button (or a
scheduled poke) inserts a `queued` row; the Mac mini worker claims it
(`status → running`), runs the Skill locally, and POSTs the result to
`/ingest`, which sets the terminal status. Vercel never touches the local
filesystem.

The five tables and their RLS policies (all `for all using (auth.uid() =
user_id) with check (auth.uid() = user_id)`) are created by the migration:
`strategic_radar_signals`, `strategic_radar_snapshots`,
`strategic_radar_insights`, `strategic_radar_decisions`,
`strategic_radar_runs`.

## Auth model (security ruling 2026-07-11)

The radar deliberately does **not** use the shared owner-fallback resolver.
It has two distinct, stricter gates (`auth.js`):

| Surface | Routes | Gate | Accepts |
|---------|--------|------|---------|
| Browser | `current`, `history`, `decisions`, and the browser channel of `run` | `sessionAuth()` | Supabase **session cookies only** — the shared-token and cron branches are passed `null` |
| Machine | `ingest`, and the worker channel of `run` | `machineAuth()` | `Bearer STRATEGIC_RADAR_TOKEN` **only**, resolved to `OWNER_USER_ID` |

**Why `INBOX_TOKEN` will NOT work.** The web client ships the shared inbox
token in the public bundle as `NEXT_PUBLIC_INBOX_TOKEN`. Any visitor can
extract it from the JavaScript, so it can never authenticate a private
feature. Both gates are hardened against it:

- `sessionAuth()` disables the shared-token branch entirely — browser
  identity comes from the session cookie or nowhere.
- `machineAuth()` accepts `STRATEGIC_RADAR_TOKEN` and nothing else. If
  `STRATEGIC_RADAR_TOKEN` is unset, the machine path **always rejects**.

> Note: the worker's `main()` fails fast when `STRATEGIC_RADAR_TOKEN` is
> unset (it deliberately has no `INBOX_TOKEN` fallback — the server would
> reject it with `401` anyway). Provisioning `STRATEGIC_RADAR_TOKEN` on
> the Mac mini is therefore mandatory, not optional.

## Deployment checklist

- [ ] **Apply the migration.** From a machine with the Supabase DB URL:

  ```sh
  supabase db push
  # or, applying the single file directly:
  psql "$SUPABASE_DB_URL" \
    -f supabase/migrations/20260712000000_strategic_radar.sql
  ```

  Verify RLS is on for all five tables:

  ```sql
  select relname, relrowsecurity
    from pg_class
   where relname in (
     'strategic_radar_signals','strategic_radar_snapshots',
     'strategic_radar_insights','strategic_radar_decisions',
     'strategic_radar_runs')
   order by relname;
  -- expect relrowsecurity = t for all five
  ```

- [ ] **Provision `STRATEGIC_RADAR_TOKEN`** (a fresh, high-entropy secret —
      NOT the inbox token) in two places:
  - Vercel → Project → Environment Variables → Production (so `machineAuth`
    can validate incoming worker requests).
  - Mac mini worker environment (so the worker can present it).

- [ ] **Provision the worker environment** on the Mac mini:
  - `STRATEGIC_RADAR_PA_BASE_URL` — the PA Cloud origin the worker POSTs to
    (e.g. `https://osbornpa.com`). Falls back to `PA_BASE_URL`, then
    `http://localhost:3000`.
  - `STRATEGIC_RADAR_SKILL_CMD` — the installed Skill entrypoint: the
    absolute path to the skill's deterministic driver, e.g.
    `<osborn-skill-catalog>/skills/strategy/strategic-blindspot-radar/scripts/run_pipeline.py`
    (committed executable with a `python3` shebang, so `execFile` runs it
    directly — no wrapper needed). The bare default `strategic-blindspot-radar`
    only works if you put such a symlink on `PATH`.
  - `OWNER_USER_ID` — the machine identity the worker resolves to (required;
    the worker refuses to start without it).
  - Optional driver source overrides (read by `run_pipeline.py` from the
    environment, since the worker's argv is fixed):
    `STRATEGIC_RADAR_CODEX_RADAR_DIR`, `STRATEGIC_RADAR_CLAUDE_RADAR_DIR`
    (GitHub Radar output dirs; unset → that source reports empty coverage)
    and `STRATEGIC_RADAR_CODEX_HOME` / `STRATEGIC_RADAR_CLAUDE_HOME`
    (default `~/.codex` / `~/.claude`).

- [ ] **Verify end-to-end with one queued run.** Sign in, open
      `/strategic-radar`, press "run now" (queues a row); confirm the Mac
      mini worker claims it, the Skill runs, `/ingest` returns `2xx`, the run
      lands as `succeeded`, and the new snapshot renders on the page.

## Scheduling design (Task 11 — DESIGN ONLY, nothing installed)

The four run semantics, all recorded in `strategic_radar_runs` with a
`cadence` field and coverage in `source_coverage`:

| Cadence | Semantics |
|---------|-----------|
| `daily` | Collection only — ingest new sessions, memories, repo activity and Radar outputs. No strategic reclassification. |
| `weekly` | Create a new weekly snapshot and refresh the decision queue. |
| `monthly` | Full strategic review — reclassify Add / Maintain / Observe / Close / Drop and refresh 90-day actions. |
| `manual` | On-demand run (the "run now" button) with optional source/date filters. |

**Partial source failure semantics.** If some but not all sources fail, the
run records `status = 'succeeded'` (never a status outside the SQL enum
`queued | running | succeeded | failed`) and writes an explicit coverage
warning into `source_coverage`. The page renders "部分来源失败" (partial
sources failed) rather than silently claiming full coverage. Staleness
windows per cadence live in `current.js`
(`{ daily: 2, weekly: 8, monthly: 32 }` days).

### Example launchd plist — EXAMPLE, NOT INSTALLED

The Mac mini worker is a poll loop (`pollLoop` in
`strategic-radar-worker.mjs`) that drains the queue then sleeps. Below is a
**reference** LaunchAgent for running it as a keep-alive daemon. Do **not**
install it as part of this deployment — it is documentation only. When the
time comes, place it at `~/Library/LaunchAgents/` and load with
`launchctl bootstrap gui/$(id -u) <plist>`.

```xml
<!-- EXAMPLE — NOT INSTALLED. com.osborn.strategic-radar-worker.plist -->
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.osborn.strategic-radar-worker</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/path/to/osborn-pa/apps/web/scripts/strategic-radar-worker.mjs</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>STRATEGIC_RADAR_TOKEN</key>
    <string>__set_in_keychain_or_env__</string>
    <key>STRATEGIC_RADAR_PA_BASE_URL</key>
    <string>https://osbornpa.example</string>
    <key>STRATEGIC_RADAR_SKILL_CMD</key>
    <string>/path/to/osborn-skill-catalog/skills/strategy/strategic-blindspot-radar/scripts/run_pipeline.py</string>
    <key>OWNER_USER_ID</key>
    <string>__owner_uuid__</string>
  </dict>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/tmp/strategic-radar-worker.out.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/strategic-radar-worker.err.log</string>
</dict>
</plist>
```

Scheduled *enqueues* (daily/weekly/monthly) are a separate, lighter concern:
a timer that POSTs `/api/strategic-radar/run` with the desired `cadence`
using the machine token. This too is design-only for now.

## Data retention & privacy

- **Append-only snapshots.** Historical snapshots are never overwritten; a
  rerun creates a new snapshot (or is a no-op — see idempotency). History
  drives the migration/recurring-theme views.
- **Evidence excerpt cap.** `EVIDENCE_EXCERPT_MAX = 500` unicode code points
  (`schema.js`), enforced at ingest — payloads exceeding it are rejected.
- **Redaction.** The Skill redacts secrets/customer identifiers before
  emitting evidence excerpts; ingest never stores raw session bodies, only
  bounded excerpts. Verify no raw secrets or customer data appear in DB
  excerpts before each production backfill.
- **Local cursors.** Incremental cursors live under
  `~/.osborn-pa/strategic-radar/cursors/` (directory `0700`, files `0600`),
  created by the worker at runtime (`CURSOR_DIR` in the worker). Back these
  up alongside the Mac mini's other local state; losing them forces a full
  re-scan (safe, but slower and re-emits historical signals for merge).

## Failure recovery

- **Failed runs.** A Skill or ingest error marks the run `failed` with a
  `error_summary` (≤500 chars) — never a false `succeeded`. Inspect
  `strategic_radar_runs` for `status = 'failed'` rows and their summaries.
- **Retrying a failed run.** `POST /api/strategic-radar/run` with the same
  cadence/period re-queues a `failed` run in place (same row → `queued`,
  error cleared, response carries `requeued: true`); the worker then claims
  it again. Each POST is one retry — `succeeded`/`queued`/`running` runs
  stay idempotent no-ops, so an automation that queues once per day retries
  a failed day at most once per invocation.
- **Bounded retries.** Each requeue increments `metadata.retry_count` on the
  run row; after 3 retries the run stays `failed` (its `error_summary` kept
  for inspection) and further POSTs return `duplicate: true` with
  `retries_exhausted: true`, so a deterministic crash cannot loop forever.
  To retry past the cap once the underlying cause is fixed, clear
  `metadata.retry_count` on the row (service-role PATCH).
- **Oversized payload (HTTP 413).** A full-history backfill can exceed
  Vercel's function body limit (`FUNCTION_PAYLOAD_TOO_LARGE`, HTTP 413 — a
  2026-07-12 backfill of ~1300 signals / 5.7MB hit this). The worker
  (`runOnce`) now detects a 413 (or a body containing
  `FUNCTION_PAYLOAD_TOO_LARGE`) and **falls back to ingesting directly** via
  `ingestSnapshot` with the service-role repo it already holds — same
  idempotency key, so the run is still marked `succeeded`, identical to the
  HTTP path. No manual intervention needed for the normal worker flow.
  - The signal upsert is **batched** (bulk fingerprint fetch + chunked
    bulk insert, ≤200/chunk), so even a 1300-signal direct ingest completes
    in seconds rather than the >10-minute per-row crawl of the original
    recovery.
  - For a truly manual big-payload replay (outside the worker), the local
    script `~/.osborn-pa/strategic-radar/ingest-local.mjs` calls
    `ingestSnapshot` directly against the service-role repo — the same code
    path the worker fallback uses.
- **Idempotent retry.** Re-enqueuing/reprocessing with the **same
  Idempotency-Key** (`run:<cadence>:<periodKey>` by default) is a no-op:
  the ingest returns `duplicate: true` and does not create a second
  snapshot. Safe to retry a stuck run without fear of duplicates.
- **Duplicate merge.** Simple duplicate signals merge occurrence count and
  evidence rather than forking; contradictions stay visible.
- **Rejected suppression.** An insight the owner rejected does not resurface
  in later runs unless **new evidence** appears — rejection is remembered,
  not permanent blindness. Observed items resurface once past their
  `review_at` date.

## Known gaps (as of this runbook)

- **Codex radar data** is pending a MacBook → Mac mini sync; until then the
  Codex source coverage will read low/partial.
- **Claude radar launchd** has been stale since 2026-07-05 — the upstream
  collection agent is not currently emitting fresh sessions, so a run may
  flag Claude coverage as partial. Re-enable before relying on
  Claude-sourced insights.
- **Create-PA-goal from Accept** is a stub. Accepting an insight surfaces a
  "create goal" affordance in the UI (`InsightCard.jsx`, marked `TODO`) but
  does not yet auto-create a PA goal; do it manually for now.
