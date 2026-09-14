-- Requires legacy migration 0020. Additive, dark until the ingest/worker bridge
-- and staging schema preflight have passed. Never infers historical collection.
begin;
create unique index if not exists uq_content_item_user_id on public.content_item(user_id,id);
alter table public.content_item add column if not exists identity_version text not null default 'legacy-v1';
alter table public.content_item add column if not exists identity_state text not null default 'resolved' check(identity_state in ('resolved','pending_resolution','conflict'));
alter table public.content_item add column if not exists current_revision_id uuid;
alter table public.content_item add column if not exists row_version bigint not null default 1;
alter table public.content_item add column if not exists removed_at timestamptz;

create table if not exists public.knowledge_capture_account (
  user_id uuid primary key references auth.users(id) on delete cascade,
  capture_epoch bigint not null default 1 check(capture_epoch>=0),
  epoch_changed_at timestamptz not null default now(),
  legacy_capture_enabled boolean not null default true
);
create table if not exists public.knowledge_identity_alias (
  user_id uuid not null, item_id uuid not null,
  kind text not null check(kind in ('url','body','platform_id')),
  alias_hash text not null, normalization_version text not null,
  created_at timestamptz not null default now(),
  primary key(user_id,kind,alias_hash,normalization_version),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete cascade
);
create index if not exists idx_knowledge_alias_item on public.knowledge_identity_alias(user_id,item_id);
create table if not exists public.knowledge_content_revision (
  id uuid primary key default gen_random_uuid(), user_id uuid not null, item_id uuid not null,
  body_text text not null, body_hash text not null,
  format text not null check(format in ('markdown','text','html','transcript','image_text')),
  language text, domain text,
  extraction_state text not null check(extraction_state in ('complete','partial','failed','blocked','link_only')),
  extractor_version text not null,
  source_metadata jsonb not null default '{}' check(jsonb_typeof(source_metadata)='object'),
  created_at timestamptz not null default now(),
  unique(user_id,item_id,id), unique(user_id,id),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete cascade
);
create or replace function public.knowledge_revision_immutable() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'knowledge content revisions are immutable' using errcode='55000'; end $$;
drop trigger if exists knowledge_revision_immutable on public.knowledge_content_revision;
create trigger knowledge_revision_immutable before update on public.knowledge_content_revision for each row execute function public.knowledge_revision_immutable();
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='public.content_item'::regclass and conname='content_item_current_revision_fk') then
    alter table public.content_item add constraint content_item_current_revision_fk
      foreign key(user_id,id,current_revision_id) references public.knowledge_content_revision(user_id,item_id,id) deferrable initially deferred;
  end if;
end $$;
create table if not exists public.knowledge_capture_receipt (
  id uuid primary key default gen_random_uuid(), user_id uuid not null, item_id uuid not null,
  client_event_uuid uuid not null, request_hash text not null, hash_version text not null,
  captured_at timestamptz not null, capture_timezone text not null, local_date date not null,
  origin_kind text not null check(origin_kind in ('manual','discovery_adoption','import','legacy_unknown','automatic')),
  result jsonb not null check(jsonb_typeof(result)='object'), created_at timestamptz not null default now(),
  unique(user_id,client_event_uuid), unique(user_id,item_id,id),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete cascade
);
create table if not exists public.knowledge_collection_event (
  id uuid primary key default gen_random_uuid(), user_id uuid not null, item_id uuid not null, receipt_id uuid not null,
  local_date date not null, event_kind text not null default 'first_manual_collection' check(event_kind='first_manual_collection'),
  created_at timestamptz not null default now(), unique(user_id,item_id),
  foreign key(user_id,item_id,receipt_id) references public.knowledge_capture_receipt(user_id,item_id,id) on delete cascade
);
create index if not exists idx_knowledge_collection_date on public.knowledge_collection_event(user_id,local_date);
create table if not exists public.knowledge_reader_state (
  user_id uuid not null, item_id uuid not null, opened_at timestamptz, completed_at timestamptz,
  progress_revision_id uuid, progress_anchor jsonb, row_version bigint not null default 1,
  primary key(user_id,item_id),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete cascade,
  foreign key(user_id,item_id,progress_revision_id) references public.knowledge_content_revision(user_id,item_id,id)
);
create table if not exists public.knowledge_value_feedback (
  user_id uuid not null, item_id uuid not null, phase text not null check(phase in ('expectation','after_read')),
  value integer not null check(value between 0 and 100), reasons text[] not null default '{}',
  revision_id uuid, row_version bigint not null default 1, updated_at timestamptz not null default now(),
  primary key(user_id,item_id,phase),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete cascade,
  foreign key(user_id,item_id,revision_id) references public.knowledge_content_revision(user_id,item_id,id)
);
create table if not exists public.knowledge_rule_score (
  id uuid primary key default gen_random_uuid(), user_id uuid not null, revision_id uuid not null,
  applicability text not null check(applicability in ('applicable','not_applicable')),
  score integer check(score between 0 and 110), max_score integer not null default 110 check(max_score=110),
  level text check(level in ('S','A','B','C')), details jsonb not null default '{}',
  engine_version text not null, engine_hash text not null, config_hash text not null, normalization_version text not null,
  created_at timestamptz not null default now(),
  unique(user_id,revision_id,engine_hash,config_hash,normalization_version),
  check((applicability='applicable' and score is not null and level is not null) or (applicability='not_applicable' and score is null and level is null)),
  foreign key(user_id,revision_id) references public.knowledge_content_revision(user_id,id) on delete cascade
);
create table if not exists public.knowledge_read_policy (
  user_id uuid not null references auth.users(id) on delete cascade, version bigint not null check(version>0),
  rule_min integer not null default 80 check(rule_min between 0 and 110),
  value_min integer not null default 75 check(value_min between 0 and 100),
  allow_personal_override boolean not null default false, active boolean not null default false,
  created_at timestamptz not null default now(), primary key(user_id,version)
);
create unique index if not exists uq_knowledge_active_policy on public.knowledge_read_policy(user_id) where active;
create table if not exists public.knowledge_job (
  id uuid primary key default gen_random_uuid(), user_id uuid not null, item_id uuid not null, revision_id uuid,
  kind text not null check(kind in ('extract','score','materialize','resolve_identity')),
  dedupe_key text not null, payload_version integer not null default 1, payload jsonb not null default '{}' check(jsonb_typeof(payload)='object'),
  state text not null default 'ready' check(state in ('ready','leased','retry_wait','succeeded','dead','cancelled')),
  attempts integer not null default 0 check(attempts>=0), next_run_at timestamptz not null default now(),
  lease_token uuid, lease_until timestamptz, error_code text, created_at timestamptz not null default now(),
  unique(user_id,dedupe_key),
  check((state='leased' and lease_token is not null and lease_until is not null) or (state<>'leased' and lease_token is null and lease_until is null)),
  foreign key(user_id,item_id) references public.content_item(user_id,id) on delete cascade,
  foreign key(user_id,item_id,revision_id) references public.knowledge_content_revision(user_id,item_id,id)
);
create index if not exists idx_knowledge_job_ready on public.knowledge_job(state,next_run_at);
create index if not exists idx_knowledge_job_item on public.knowledge_job(user_id,item_id);

-- Browser clients can read their own rows. Writes go through authenticated
-- server RPCs, never through permissive table policies or client user IDs.
do $$ declare t text; begin
  foreach t in array array['knowledge_capture_account','knowledge_identity_alias','knowledge_content_revision','knowledge_capture_receipt','knowledge_collection_event','knowledge_reader_state','knowledge_value_feedback','knowledge_rule_score','knowledge_read_policy','knowledge_job'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('drop policy if exists knowledge_owner_read on public.%I',t);
    execute format('create policy knowledge_owner_read on public.%I for select to authenticated using ((select auth.uid())=user_id)',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('grant all on public.%I to service_role',t);
  end loop;
end $$;
-- Receipts/jobs contain internal projections; expose them through scoped APIs.
revoke select on public.knowledge_job,public.knowledge_capture_receipt,public.knowledge_identity_alias from authenticated;
commit;
