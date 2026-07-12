-- 20260714000000_strategic_radar_corpus.sql — Strategic Radar 基线语料层
-- （requirement §11 + Phase B §14）。两张 per-user 新表，无历史数据：
-- user_id NOT NULL 从出生起、workspace_id 默认 'personal'、RLS 同事务开启、
-- 策略沿用仓库约定 "own <table>"（引号人类可读名），谓词 auth.uid() = user_id
-- 不弱化。服务端以 service-role 单例写入（绕过 RLS），隔离在应用层按
-- user_id/workspace_id 强制。
--
-- 不可变性（与快照一致）在应用层强制，不在 SQL：语料行的 content/content_hash
-- 永不就地更新；纠正是一条 supersedes_corpus_id 指回旧文档的新语料。
--
-- 约定：新 migration 只在 supabase/migrations/ 维护一份时间戳文件
-- （`supabase db push` 的执行通道）。时间戳 20260714000000 排在现有全部
-- migration 之后。回滚文件在 supabase/rollbacks/，不进 push ledger。

begin;

create extension if not exists pgcrypto;

-- ── strategic_radar_corpus_documents — 版本化不可变源语料 ───────────────────
create table if not exists strategic_radar_corpus_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  workspace_id text not null default 'personal',
  corpus_id text not null,
  title text not null,
  doc_type text not null check (doc_type in ('baseline','overview','correction','strategy-doc')),
  source_type text not null,
  source_ref text not null,
  source_uri text,
  version integer not null default 1,
  content_hash text not null,
  content text not null,
  captured_at timestamptz not null,
  effective_at timestamptz not null,
  supersedes_corpus_id text,
  sensitivity text not null default 'private',
  metadata jsonb not null default '{}'::jsonb,
  unique(user_id, workspace_id, content_hash),
  unique(user_id, workspace_id, corpus_id)
);

-- ── strategic_radar_corpus_links — 语料 ↔ 信号/洞察 的引用关系 ────────────────
create table if not exists strategic_radar_corpus_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  workspace_id text not null default 'personal',
  corpus_id text not null,
  ref_type text not null check (ref_type in ('signal','insight')),
  ref_id text not null,
  section_anchor text,
  unique(user_id, workspace_id, corpus_id, ref_type, ref_id, section_anchor)
);

-- ── indexes ────────────────────────────────────────────────────────────────
create index if not exists strategic_radar_corpus_documents_manifest_idx
  on strategic_radar_corpus_documents(user_id, workspace_id, doc_type, effective_at desc);
create index if not exists strategic_radar_corpus_links_ref_idx
  on strategic_radar_corpus_links(user_id, workspace_id, corpus_id);

-- ── RLS：出生即开启，策略沿用仓库 "own <table>" 约定 ────────────────────────
alter table strategic_radar_corpus_documents enable row level security;
drop policy if exists "own strategic_radar_corpus_documents" on strategic_radar_corpus_documents;
create policy "own strategic_radar_corpus_documents" on strategic_radar_corpus_documents
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

alter table strategic_radar_corpus_links enable row level security;
drop policy if exists "own strategic_radar_corpus_links" on strategic_radar_corpus_links;
create policy "own strategic_radar_corpus_links" on strategic_radar_corpus_links
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

commit;

-- ── Verify ───────────────────────────────────────────────────────────────
--   select relname, relrowsecurity from pg_class
--    where relname like 'strategic_radar_corpus_%';
--   -- expect relrowsecurity = t for both
