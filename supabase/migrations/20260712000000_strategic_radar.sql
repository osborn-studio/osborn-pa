-- 20260712000000_strategic_radar.sql — Strategic Blindspot Radar 数据层
-- （design doc §6 表结构/约束/索引原样保留；载体从编号迁移改为时间戳迁移）。
--
-- 五张 per-user 新表，无历史数据：user_id NOT NULL 从出生起、workspace_id
-- 默认 'personal'、RLS 同事务开启、策略沿用仓库约定 "own <table>"（引号人类
-- 可读名），谓词 auth.uid() = user_id 不弱化。服务端以 service-role 单例写入
-- （绕过 RLS），隔离在应用层按 user_id/workspace_id 强制。
--
-- 约定（2026-07-04 起）：新 migration 只在 supabase/migrations/ 维护一份
-- 时间戳文件（`supabase db push` 的执行通道）。时间戳 20260712000000 特意
-- 排在 20260705160000_workspaces.sql（尚未合并分支）之后。
-- 回滚文件在 supabase/rollbacks/，不进 push ledger。

begin;

create extension if not exists pgcrypto;

-- ── strategic_radar_signals — 规范化信号（去重/合并的载体）─────────────────
create table if not exists strategic_radar_signals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  workspace_id text not null default 'personal',
  signal_id text not null,
  fingerprint text not null,
  source_type text not null,
  source_ref text not null,
  source_uri text,
  observed_at timestamptz not null,
  captured_at timestamptz not null default now(),
  title text not null,
  summary text not null,
  evidence_excerpt text,
  themes jsonb not null default '[]'::jsonb,
  business_lines jsonb not null default '[]'::jsonb,
  sensitivity text not null default 'private',
  confidence numeric not null,
  occurrence_count integer not null default 1,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  metadata jsonb not null default '{}'::jsonb,
  unique(user_id, workspace_id, signal_id),
  unique(user_id, workspace_id, fingerprint, source_ref)
);

-- ── strategic_radar_snapshots — 追加式不可变快照 ────────────────────────────
create table if not exists strategic_radar_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  workspace_id text not null default 'personal',
  snapshot_id text not null,
  cadence text not null,
  period_start timestamptz not null,
  period_end timestamptz not null,
  generated_at timestamptz not null,
  source_coverage jsonb not null default '{}'::jsonb,
  payload jsonb not null,
  unique(user_id, workspace_id, snapshot_id)
);

-- ── strategic_radar_insights — 四象限洞察（隶属某个 snapshot）───────────────
create table if not exists strategic_radar_insights (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  workspace_id text not null default 'personal',
  insight_id text not null,
  snapshot_id text not null,
  title text not null,
  quadrant text not null check (quadrant in ('known_known','known_unknown','unknown_known','unknown_unknown')),
  epistemic_status text not null check (epistemic_status in ('fact','user_confirmed','inference','hypothesis','open_question')),
  classification text not null check (classification in ('add','maintain','observe','close','drop')),
  rationale text not null,
  signal_ids jsonb not null default '[]'::jsonb,
  confidence numeric not null,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  validation_probe text,
  trigger_condition text,
  kill_condition text,
  actions_30d jsonb not null default '[]'::jsonb,
  actions_60d jsonb not null default '[]'::jsonb,
  actions_90d jsonb not null default '[]'::jsonb,
  unique(user_id, workspace_id, snapshot_id, insight_id)
);

-- ── strategic_radar_decisions — 追加式决策（latest wins）────────────────────
create table if not exists strategic_radar_decisions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  workspace_id text not null default 'personal',
  decision_id text not null,
  insight_id text not null,
  action text not null check (action in ('accept','observe','reject','archive')),
  reason text,
  review_at timestamptz,
  decided_at timestamptz not null default now(),
  unique(user_id, workspace_id, decision_id)
);

-- ── strategic_radar_runs — 运行即队列（design gap report P9）────────────────
create table if not exists strategic_radar_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  workspace_id text not null default 'personal',
  run_id text not null,
  cadence text not null,
  status text not null check (status in ('queued','running','succeeded','failed')),
  idempotency_key text not null,
  source_coverage jsonb not null default '{}'::jsonb,
  error_summary text,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique(user_id, workspace_id, idempotency_key)
);

-- ── indexes ────────────────────────────────────────────────────────────────
create index if not exists strategic_radar_signals_recent_idx
  on strategic_radar_signals(user_id, workspace_id, last_seen_at desc);
create index if not exists strategic_radar_insights_quadrant_idx
  on strategic_radar_insights(user_id, workspace_id, snapshot_id, quadrant);
create index if not exists strategic_radar_decisions_insight_idx
  on strategic_radar_decisions(user_id, workspace_id, insight_id, decided_at desc);
create index if not exists strategic_radar_runs_status_idx
  on strategic_radar_runs(user_id, workspace_id, status, created_at);

-- ── RLS：出生即开启，策略沿用仓库 "own <table>" 约定 ────────────────────────
alter table strategic_radar_signals enable row level security;
drop policy if exists "own strategic_radar_signals" on strategic_radar_signals;
create policy "own strategic_radar_signals" on strategic_radar_signals
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

alter table strategic_radar_snapshots enable row level security;
drop policy if exists "own strategic_radar_snapshots" on strategic_radar_snapshots;
create policy "own strategic_radar_snapshots" on strategic_radar_snapshots
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

alter table strategic_radar_insights enable row level security;
drop policy if exists "own strategic_radar_insights" on strategic_radar_insights;
create policy "own strategic_radar_insights" on strategic_radar_insights
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

alter table strategic_radar_decisions enable row level security;
drop policy if exists "own strategic_radar_decisions" on strategic_radar_decisions;
create policy "own strategic_radar_decisions" on strategic_radar_decisions
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

alter table strategic_radar_runs enable row level security;
drop policy if exists "own strategic_radar_runs" on strategic_radar_runs;
create policy "own strategic_radar_runs" on strategic_radar_runs
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;

-- ── Verify ───────────────────────────────────────────────────────────────
--   select relname, relrowsecurity from pg_class
--    where relname like 'strategic_radar_%';
--   -- expect relrowsecurity = t for all five
