-- ── strategic_radar_runs.metadata — retry accounting ───────────────────────
-- Bounded retry of failed runs (incident 2026-07-12: a failed daily run
-- stayed dead until a manual service-role PATCH; PR #60 added the requeue).
-- POST /api/strategic-radar/run counts each requeue in metadata.retry_count
-- so a deterministic crash can't loop forever; the {} default backfills
-- existing rows. See 40_STRATEGIC_BLINDSPOT_RADAR.md.
alter table strategic_radar_runs
  add column if not exists metadata jsonb not null default '{}'::jsonb;
