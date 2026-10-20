// Real-migration bootstrap for local conformance harnesses (walkthrough-reader.mjs).
// Builds the PA schema on a bare PostgreSQL the way the remote got it: the
// pre-migration base tables (saved_urls / articles_queue predate any migration
// file — see supabase/migrations/202606270001_remote_baseline.sql), the legacy
// numbered DDL 002–0012, then every file in supabase/migrations in name order.
// Supabase platform objects (auth schema, roles, extensions) are stubbed to the
// minimum the migrations and the app reference. Never points at a remote.
import fs from 'node:fs/promises';
import path from 'node:path';

/** Legacy DDL that the remote baseline marker declares as already-applied history. */
export const LEGACY_BASELINE_FILES=[
 '002-add-read-at.sql','003-add-summary-channel.sql','004-add-content-column.sql','005-fix-channel-constraint.sql',
 '006-add-archived-at.sql','006-agent-files.sql','007-add-starred-at.sql','007-mac-command-queue.sql','008-add-author-source.sql',
 '0009-local-first-canonical.sql','0010-powersync-role.sql','0011-multi-tenant.sql','0012-app-state.sql',
];

/** Supabase-platform stand-ins: roles, auth schema and helpers, migration ledger, extensions. */
export const PLATFORM_SCAFFOLD=`
do $$ begin
 if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
 if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
 if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
 if not exists (select 1 from pg_roles where rolname='postgres') then create role postgres nologin superuser; end if;
end $$;
create extension if not exists pgcrypto;
create schema if not exists auth;
create table if not exists auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}'::jsonb,created_at timestamptz default now());
-- Same column types as Supabase Auth (refresh_tokens.user_id is varchar there): P6-a fences these.
alter table auth.users add column if not exists banned_until timestamptz;
alter table auth.users add column if not exists encrypted_password varchar(255);
create table if not exists auth.sessions(id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users(id) on delete cascade,created_at timestamptz default now());
create table if not exists auth.refresh_tokens(id bigserial primary key,token varchar(255),user_id varchar(255),revoked boolean,session_id uuid references auth.sessions(id) on delete cascade,created_at timestamptz default now());
create or replace function auth.uid() returns uuid language sql stable as $$ select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
create or replace function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role' $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations(version text primary key,statements text[],name text);
-- The owner account the remote migrations reference (seed/backfill defaults); local stand-in row only.
insert into auth.users(id,email) values('9f250d89-20be-47bc-9e69-2d8e64ee88e9','owner@local.invalid') on conflict do nothing;
grant usage on schema public to anon,authenticated,service_role;
-- Supabase default privileges: objects created later are visible to the API roles unless a migration revokes them.
alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
alter default privileges in schema public grant all on sequences to anon,authenticated,service_role;
alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
-- The pre-migration articles_queue.status was free text; the queue-status migration requires this explicit
-- development opt-in for such schemas (production carried its own constraint history).
alter database postgres set osborn.capture_allow_unconstrained_status='on';
`;

/** psql variables the legacy files expect (0011/0014 use :owner_id). */
export const PSQL_VARIABLES=['-v',"owner_id='9f250d89-20be-47bc-9e69-2d8e64ee88e9'"];

/** The two tables that existed before migration 002 (shapes as the legacy ALTERs and app code assume). */
export const BASE_TABLES=`
create table if not exists public.saved_urls(
 id uuid primary key default gen_random_uuid(),
 url text not null,
 title text,
 tags text[] default '{}',
 obsidian_path text,
 created_at timestamptz default now()
);
create table if not exists public.articles_queue(
 id uuid primary key default gen_random_uuid(),
 title text,
 summary text,
 content text,
 folder text,
 filename text,
 source_url text,
 status text default 'pending',
 tags text[] default '{}',
 input_type text default 'article',
 channel text default 'telegram',
 error text,
 synced_at timestamptz,
 created_at timestamptz default now()
);
`;

/** Legacy files applied to the remote by hand after the db-push adoption (no supabase/ twin); keyed to sort right after their 0016 twin. */
export const LEGACY_INTERLEAVED=[
 ['20260703199001','0017-knowledge-action-loop.sql'],['20260703199002','0018-saved-urls-user-unique.sql'],['20260703199003','0019-agent-tables-rls.sql'],
];

/** Ordered SQL steps: [{name, sql, version?}] — apply each with psql (files keep their own BEGIN/COMMIT). */
export async function realMigrationSteps(repoRoot){
 const legacyDir=path.join(repoRoot,'apps/web/scripts/migrations'),supabaseDir=path.join(repoRoot,'supabase/migrations');
 const steps=[{name:'platform-scaffold',sql:PLATFORM_SCAFFOLD},{name:'base-tables',sql:BASE_TABLES}];
 for(const file of LEGACY_BASELINE_FILES)steps.push({name:'legacy/'+file,sql:await fs.readFile(path.join(legacyDir,file),'utf8')});
 const versioned=[];
 for(const file of (await fs.readdir(supabaseDir)).filter(n=>/^\d{12,14}_[a-z0-9_]+\.sql$/.test(n)))versioned.push({key:file.split('_')[0],name:'supabase/'+file,sql:await fs.readFile(path.join(supabaseDir,file),'utf8'),version:file.split('_')[0]});
 for(const [key,file] of LEGACY_INTERLEAVED)versioned.push({key,name:'legacy/'+file,sql:await fs.readFile(path.join(legacyDir,file),'utf8')});
 versioned.sort((a,b)=>a.key.localeCompare(b.key));
 for(const v of versioned)steps.push({name:v.name,sql:v.sql,...(v.version?{version:v.version}:{})});
 return steps;
}

/** Statement that records a supabase migration version in the ledger, like `supabase db push` does. */
export const recordVersion=version=>`insert into supabase_migrations.schema_migrations(version,name) values('${version}','${version}') on conflict do nothing;`;
