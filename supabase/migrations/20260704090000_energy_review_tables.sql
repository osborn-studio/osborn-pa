-- 20260704090000_energy_review_tables.sql — Phase 2 Energy / Review 模块
-- 数据层（blueprint v2 §6「Phase 2」+ §7 Energy/Review 行）。
--
-- 两张表都是 per-user 新表，无历史数据，沿用 0015 的模式：user_id NOT NULL
-- 从出生起、RLS 同事务开启、无 update/delete 之外的越权面。写入方尚未
-- 上线（Energy/Review UI 随 Phase 2 页面落地），先建表让 UI PR 可以直接消费。
--
-- 约定（2026-07-04 起）：新 migration 只在 supabase/migrations/ 维护一份
-- 时间戳文件（`supabase db push` 的执行通道），不再往
-- apps/web/scripts/migrations/ 写编号副本 — 双份必然漂移。
-- 历史编号文件（0001–0016）保持原样作为已应用记录。

begin;

-- ── energy_entries — 精力/情绪/专注打点 ─────────────────────────────────────
-- slot 是自由文本时段标签（'morning' / 'afternoon' / '14:00' …），由应用层
-- 约定；(user_id, date, slot, kind) 唯一，UPSERT 友好。value 统一 0–10 刻度。
create table if not exists energy_entries (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null references auth.users(id) on delete cascade,
  date       date        not null,
  slot       text        not null default 'day',
  kind       text        not null check (kind in ('energy', 'mood', 'focus')),
  value      smallint    not null check (value between 0 and 10),
  note       text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, date, slot, kind)
);

create index if not exists idx_energy_entries_user_date on energy_entries(user_id, date desc);

alter table energy_entries enable row level security;
drop policy if exists "own energy_entries" on energy_entries;
create policy "own energy_entries" on energy_entries
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── reviews — 日/周复盘 ─────────────────────────────────────────────────────
-- content 是结构化复盘（回答/评分/时间花费分析等，schema 由应用层演进，
-- jsonb 免迁移）；generated_summary 是 LLM 生成的叙述文本。
-- period_start：day 复盘即当日，week 复盘为该周第一天（user_settings.week_start
-- 决定哪天算第一天，应用层负责换算 — 库里只存结果）。
create table if not exists reviews (
  id                uuid        primary key default gen_random_uuid(),
  user_id           uuid        not null references auth.users(id) on delete cascade,
  period            text        not null check (period in ('day', 'week')),
  period_start      date        not null,
  content           jsonb       not null default '{}'::jsonb,
  generated_summary text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (user_id, period, period_start)
);

create index if not exists idx_reviews_user_period on reviews(user_id, period, period_start desc);

alter table reviews enable row level security;
drop policy if exists "own reviews" on reviews;
create policy "own reviews" on reviews
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;

-- ── Verify ───────────────────────────────────────────────────────────────
--   select relname, relrowsecurity from pg_class
--    where relname in ('energy_entries','reviews');
--   -- expect relrowsecurity = t for both
