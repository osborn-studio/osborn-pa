-- 0015-multi-tenant-tables.sql — four new tables that ship RLS-on from birth.
--
-- Blueprint v2 PR5. All four are per-user by construction — no legacy
-- rows to backfill — so user_id is NOT NULL from the start (no owner
-- default like articles_queue / app_state) and RLS is enabled inside
-- the same transaction. Any writer that hasn't wired user resolution
-- yet will fail loudly instead of silently landing on the owner.
--
-- Tables:
--   user_settings       — sparse per-user key/value config (locale,
--                         timezone, UI prefs). Uses jsonb value so new
--                         keys need no schema change.
--   api_tokens          — hashed personal access tokens for CLI / bots.
--                         Raw token is NEVER stored — only sha256(token).
--   channel_identities  — links external channel identities (Telegram
--                         chat_id, WeChat openid, Feishu open_id, …) to
--                         the internal user, so the webhook layer can
--                         resolve the caller.
--   audit_log           — append-only per-user event trail for security
--                         review and Phase 6 privacy exports.
--
-- USAGE:
--   psql "$SUPABASE_DB_URL" -f apps/web/scripts/migrations/0015-multi-tenant-tables.sql

begin;

-- ── user_settings ────────────────────────────────────────────────────────
create table if not exists user_settings (
  user_id    uuid        not null references auth.users(id) on delete cascade,
  key        text        not null,
  value      jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create index if not exists idx_user_settings_user on user_settings(user_id);

alter table user_settings enable row level security;
drop policy if exists "own user_settings" on user_settings;
create policy "own user_settings" on user_settings
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── api_tokens ───────────────────────────────────────────────────────────
create table if not exists api_tokens (
  id           uuid        primary key default gen_random_uuid(),
  user_id      uuid        not null references auth.users(id) on delete cascade,
  name         text        not null,               -- human label, e.g. "cli-mac-mini"
  token_hash   text        not null,               -- sha256 hex of the raw token
  scopes       text[]      not null default '{}',  -- e.g. {'clip','read'}
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

create unique index if not exists uq_api_tokens_hash on api_tokens(token_hash);
create index        if not exists idx_api_tokens_user on api_tokens(user_id);

alter table api_tokens enable row level security;
drop policy if exists "own api_tokens" on api_tokens;
create policy "own api_tokens" on api_tokens
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── channel_identities ───────────────────────────────────────────────────
-- (channel, external_id) is globally unique so one Telegram chat can bind
-- to at most one internal user; changing bindings requires an explicit
-- delete + insert (an audit event).
create table if not exists channel_identities (
  id          uuid        primary key default gen_random_uuid(),
  user_id     uuid        not null references auth.users(id) on delete cascade,
  channel     text        not null,   -- 'telegram' | 'wechat' | 'feishu' | 'discord' | ...
  external_id text        not null,   -- chat_id / openid / open_id / user id in that channel
  metadata    jsonb       not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create unique index if not exists uq_channel_identities on channel_identities(channel, external_id);
create index        if not exists idx_channel_identities_user on channel_identities(user_id);

alter table channel_identities enable row level security;
drop policy if exists "own channel_identities" on channel_identities;
create policy "own channel_identities" on channel_identities
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── audit_log ────────────────────────────────────────────────────────────
-- Append-only from the app's point of view. Two policies:
--   * users may read their own events
--   * users may insert events attributed to themselves
-- No update/delete policy — omitting means denied under RLS.
create table if not exists audit_log (
  id         bigserial   primary key,
  user_id    uuid        not null references auth.users(id) on delete cascade,
  event      text        not null,           -- e.g. 'login', 'token.created', 'settings.updated'
  payload    jsonb       not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_log_user_created on audit_log(user_id, created_at desc);

alter table audit_log enable row level security;
drop policy if exists "read own audit_log"   on audit_log;
drop policy if exists "insert own audit_log" on audit_log;
create policy "read own audit_log"   on audit_log for select using (auth.uid() = user_id);
create policy "insert own audit_log" on audit_log for insert with check (auth.uid() = user_id);

commit;

-- ── Verify ───────────────────────────────────────────────────────────────
--   select relname, relrowsecurity from pg_class
--    where relname in ('user_settings','api_tokens','channel_identities','audit_log');
--   -- expect relrowsecurity = t for all four
