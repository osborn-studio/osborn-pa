-- Isolated candidate only; deliberately outside automatic migrations.
create schema pa_revocation_candidate;
revoke all on schema pa_revocation_candidate from public;
create table pa_revocation_candidate.feed(
 scope_key text primary key,feed_id uuid not null unique default gen_random_uuid(),user_id uuid not null,workspace_id uuid,
 head bigint not null default 0 check(head>=0)
);
create table pa_revocation_candidate.snapshot(
 user_id uuid not null,grant_id uuid not null,version integer not null check(version>0),source_id uuid not null,
 scope_key text not null references pa_revocation_candidate.feed(scope_key),policy jsonb not null,grant_body jsonb not null,
 observed_at timestamptz not null default clock_timestamp(),revoked boolean not null default false,
 primary key(user_id,grant_id,version)
);
create table pa_revocation_candidate.event(
 scope_key text not null references pa_revocation_candidate.feed(scope_key),seq bigint not null,
 revocation_id uuid not null unique default gen_random_uuid(),user_id uuid not null,grant_id uuid not null,version integer not null,
 source_id uuid not null,effective_at timestamptz not null default clock_timestamp(),
 primary key(scope_key,seq),unique(user_id,grant_id,version),
 foreign key(user_id,grant_id,version) references pa_revocation_candidate.snapshot(user_id,grant_id,version)
);
create function pa_revocation_candidate.revoke_version(u uuid,g uuid,v integer) returns void language plpgsql set search_path='' as $$
declare s pa_revocation_candidate.snapshot;n bigint;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(u::text,0));
 select * into s from pa_revocation_candidate.snapshot where user_id=u and grant_id=g and version=v for update;
 if not found then raise exception 'unknown_grant_version'; end if;
 if s.revoked then return; end if;
 update pa_revocation_candidate.feed set head=head+1 where scope_key=s.scope_key returning head into n;
 insert into pa_revocation_candidate.event(scope_key,seq,user_id,grant_id,version,source_id) values(s.scope_key,n,u,g,v,s.source_id);
 update pa_revocation_candidate.snapshot set revoked=true where user_id=u and grant_id=g and version=v;
end $$;
create function pa_revocation_candidate.capture_grant() returns trigger language plpgsql set search_path='' as $$
declare ws uuid;sk text;prior pa_revocation_candidate.snapshot;version_number integer;
begin
 if pg_catalog.current_setting('transaction_isolation')<>'read committed' then raise exception 'unsupported_revocation_isolation'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text,0));
 select workspace_id into strict ws from public.content_item where user_id=new.user_id and canonical_id=new.source_id;
 if not found then raise exception 'source_unavailable'; end if;
 sk:=new.user_id::text||':'||coalesce(ws::text,'personal');
 if exists(select 1 from public.pa_bridge_scope where scope_key=sk and revoked_at is not null)
 or exists(select 1 from public.content_item where user_id=new.user_id and canonical_id=new.source_id and bridge_withdrawn_at is not null) then raise exception 'scope_revoked'; end if;
 insert into pa_revocation_candidate.feed(scope_key,user_id,workspace_id) values(sk,new.user_id,ws) on conflict do nothing;
 select * into prior from pa_revocation_candidate.snapshot where user_id=new.user_id and grant_id=new.grant_id order by version desc limit 1;
 if tg_op='UPDATE' and (new.user_id<>old.user_id or new.grant_id<>old.grant_id or new.source_id<>old.source_id) then raise exception 'immutable_grant_identity'; end if;
 if not found or prior.version is null then
  -- First observation is a cutover snapshot, never a reconstruction of historical consent.
  if tg_op='UPDATE' then
   insert into pa_revocation_candidate.snapshot(user_id,grant_id,version,source_id,scope_key,policy,grant_body) values(new.user_id,new.grant_id,1,new.source_id,sk,old.policy,old.processing_grant) returning * into prior;
  else
   insert into pa_revocation_candidate.snapshot(user_id,grant_id,version,source_id,scope_key,policy,grant_body) values(new.user_id,new.grant_id,1,new.source_id,sk,new.policy,new.processing_grant);return new;
  end if;
 end if;
 if prior.revoked then raise exception 'revoked_grant_reuse'; end if;
 if prior.scope_key<>sk then raise exception 'scope_rebinding_required'; end if;
 if prior.policy is not distinct from new.policy and prior.grant_body is not distinct from new.processing_grant then return new; end if;
 perform pa_revocation_candidate.revoke_version(new.user_id,new.grant_id,prior.version);
 version_number:=prior.version+1;
 insert into pa_revocation_candidate.snapshot(user_id,grant_id,version,source_id,scope_key,policy,grant_body) values(new.user_id,new.grant_id,version_number,new.source_id,sk,new.policy,new.processing_grant);
 return new;
end $$;
create trigger capture_grant after insert or update on public.pa_bridge_grant for each row execute function pa_revocation_candidate.capture_grant();
create function pa_revocation_candidate.capture_withdrawal() returns trigger language plpgsql set search_path='' as $$
declare s pa_revocation_candidate.snapshot;src uuid;
begin
 if pg_catalog.current_setting('transaction_isolation')<>'read committed' then raise exception 'unsupported_revocation_isolation'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text,0));
 if tg_table_name='content_item' then
  if new.bridge_withdrawn_at is null then return new; end if;
  perform pa_revocation_candidate.observe_existing(new.user_id,new.canonical_id);
  for s in select * from pa_revocation_candidate.snapshot where user_id=new.user_id and source_id=new.canonical_id and not revoked order by grant_id,version loop
   perform pa_revocation_candidate.revoke_version(s.user_id,s.grant_id,s.version);
  end loop;
 else
  if new.revoked_at is null then return new; end if;
  for src in select distinct c.canonical_id from public.content_item c join public.pa_bridge_grant g on g.user_id=c.user_id and g.source_id=c.canonical_id where c.user_id=new.user_id and c.workspace_id is not distinct from new.workspace_id loop
   perform pa_revocation_candidate.observe_existing(new.user_id,src);
  end loop;
  for s in select * from pa_revocation_candidate.snapshot where scope_key=new.scope_key and not revoked order by grant_id,version loop
   perform pa_revocation_candidate.revoke_version(s.user_id,s.grant_id,s.version);
  end loop;
 end if;
 return new;
end $$;
create trigger capture_source_withdrawal after update of bridge_withdrawn_at on public.content_item for each row execute function pa_revocation_candidate.capture_withdrawal();
create trigger capture_scope_revocation after insert or update of revoked_at on public.pa_bridge_scope for each row execute function pa_revocation_candidate.capture_withdrawal();
-- One SQL snapshot supplies both committed head and bounded events. Never filtered reader-outbox sequence numbers.
create function pa_revocation_candidate.page(u uuid,ws uuid,after_seq bigint,page_size integer default 100) returns jsonb language sql volatile set search_path='' as $$
 select jsonb_build_object('protocol_version','pa-revocation/v1','feed_id',f.feed_id,
 'owner_scope',jsonb_build_object('user_id',f.user_id,'workspace_id',f.workspace_id),
 'from_seq',after_seq::text,'through_seq',coalesce(p.last_seq,after_seq)::text,'latest_seq',f.head::text,
 'published_at',to_char(statement_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'events',coalesce(p.events,'[]'::jsonb))
 from pa_revocation_candidate.feed f cross join lateral (
 select max(e.seq) last_seq,jsonb_agg(jsonb_build_object('revocation_id',e.revocation_id,'monotonic_seq',e.seq::text,
 'source_id',e.source_id,'grant_id',e.grant_id,'grant_version',e.version,
 'effective_at',to_char(e.effective_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) order by e.seq) events
 from (select * from pa_revocation_candidate.event where scope_key=f.scope_key and seq>after_seq and seq<=f.head order by seq limit page_size) e
 ) p where f.user_id=u and f.workspace_id is not distinct from ws and after_seq>=0 and after_seq<=f.head and page_size between 1 and 100
$$;
revoke all on all tables in schema pa_revocation_candidate from public;
revoke all on all functions in schema pa_revocation_candidate from public;
-- Capture grants first observed at withdrawal time; this is cutover evidence, not historical backfill.
create function pa_revocation_candidate.observe_existing(u uuid,src uuid) returns void language plpgsql set search_path='' as $$
declare g public.pa_bridge_grant;ws uuid;sk text;
begin
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(u::text,0));
 select workspace_id into strict ws from public.content_item where user_id=u and canonical_id=src;
 sk:=u::text||':'||coalesce(ws::text,'personal');
 insert into pa_revocation_candidate.feed(scope_key,user_id,workspace_id) values(sk,u,ws) on conflict do nothing;
 for g in select * from public.pa_bridge_grant where user_id=u and source_id=src loop
  if not exists(select 1 from pa_revocation_candidate.snapshot where user_id=u and grant_id=g.grant_id) then
   insert into pa_revocation_candidate.snapshot(user_id,grant_id,version,source_id,scope_key,policy,grant_body) values(u,g.grant_id,1,src,sk,g.policy,g.processing_grant);
  end if;
 end loop;
end $$;
create function pa_revocation_candidate.guard_destructive() returns trigger language plpgsql set search_path='' as $$
declare s pa_revocation_candidate.snapshot;
begin
 if tg_op='TRUNCATE' then raise exception 'revocation_truncate_forbidden'; end if;
 if pg_catalog.current_setting('transaction_isolation')<>'read committed' then raise exception 'unsupported_revocation_isolation'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(old.user_id::text,0));
 if tg_op='UPDATE' then
  if (new.workspace_id is distinct from old.workspace_id or new.canonical_id<>old.canonical_id or new.user_id<>old.user_id)
   and (exists(select 1 from public.pa_bridge_grant where user_id=old.user_id and source_id=old.canonical_id)
    or exists(select 1 from pa_revocation_candidate.snapshot where user_id=old.user_id and source_id=old.canonical_id)) then raise exception 'scope_rebinding_required'; end if;
  return new;
 end if;
 if tg_table_name='pa_bridge_grant' then
  if exists(select 1 from public.content_item where user_id=old.user_id and canonical_id=old.source_id) then
   perform pa_revocation_candidate.observe_existing(old.user_id,old.source_id);
  end if;
  for s in select * from pa_revocation_candidate.snapshot where user_id=old.user_id and grant_id=old.grant_id and not revoked order by version loop
   perform pa_revocation_candidate.revoke_version(s.user_id,s.grant_id,s.version);
  end loop;
 else
  perform pa_revocation_candidate.observe_existing(old.user_id,old.canonical_id);
  for s in select * from pa_revocation_candidate.snapshot where user_id=old.user_id and source_id=old.canonical_id and not revoked order by grant_id,version loop
   perform pa_revocation_candidate.revoke_version(s.user_id,s.grant_id,s.version);
  end loop;
 end if;
 return old;
end $$;
create trigger revoke_deleted_grant before delete on public.pa_bridge_grant for each row execute function pa_revocation_candidate.guard_destructive();
create trigger revoke_deleted_source before delete on public.content_item for each row execute function pa_revocation_candidate.guard_destructive();
create trigger freeze_granted_source before update of workspace_id,canonical_id,user_id on public.content_item for each row execute function pa_revocation_candidate.guard_destructive();
create trigger reject_grant_truncate before truncate on public.pa_bridge_grant for each statement execute function pa_revocation_candidate.guard_destructive();
create trigger reject_source_truncate before truncate on public.content_item for each statement execute function pa_revocation_candidate.guard_destructive();
revoke all on all functions in schema pa_revocation_candidate from public;
create function pa_revocation_candidate.guard_controls() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op in ('DELETE','TRUNCATE') then raise exception 'immutable_revocation_control'; end if;
 if tg_table_name='pa_bridge_scope' then
  if old.revoked_at is not null and new.revoked_at is null then raise exception 'irreversible_revocation'; end if;
  if (to_jsonb(new)-'sequence'-'revoked_at') is distinct from (to_jsonb(old)-'sequence'-'revoked_at') then raise exception 'immutable_revocation_control'; end if;
 elsif old.bridge_withdrawn_at is not null and new.bridge_withdrawn_at is null then raise exception 'irreversible_revocation';
 end if;
 return new;
end $$;
create trigger guard_scope_control before update or delete on public.pa_bridge_scope for each row execute function pa_revocation_candidate.guard_controls();
create trigger guard_scope_truncate before truncate on public.pa_bridge_scope for each statement execute function pa_revocation_candidate.guard_controls();
create trigger guard_source_reset before update of bridge_withdrawn_at on public.content_item for each row execute function pa_revocation_candidate.guard_controls();
create function pa_revocation_candidate.guard_log() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op in ('DELETE','TRUNCATE') or tg_table_name='event' then raise exception 'immutable_revocation_log'; end if;
 if tg_table_name='feed' then
  if (to_jsonb(new)-'head') is distinct from (to_jsonb(old)-'head') or new.head<>old.head+1 then raise exception 'immutable_revocation_log'; end if;
 else
  if (to_jsonb(new)-'revoked') is distinct from (to_jsonb(old)-'revoked') or old.revoked or not new.revoked then raise exception 'immutable_revocation_log'; end if;
 end if;
 return new;
end $$;
create trigger guard_feed before update or delete on pa_revocation_candidate.feed for each row execute function pa_revocation_candidate.guard_log();
create trigger guard_feed_truncate before truncate on pa_revocation_candidate.feed for each statement execute function pa_revocation_candidate.guard_log();
create trigger guard_snapshot before update or delete on pa_revocation_candidate.snapshot for each row execute function pa_revocation_candidate.guard_log();
create trigger guard_snapshot_truncate before truncate on pa_revocation_candidate.snapshot for each statement execute function pa_revocation_candidate.guard_log();
create trigger guard_event before update or delete on pa_revocation_candidate.event for each row execute function pa_revocation_candidate.guard_log();
create trigger guard_event_truncate before truncate on pa_revocation_candidate.event for each statement execute function pa_revocation_candidate.guard_log();
-- Catch head-only increments at COMMIT while permitting revoke_version's multi-statement transaction.
create function pa_revocation_candidate.check_head() returns trigger language plpgsql set search_path='' as $$
declare h bigint;n bigint;m bigint;
begin
 select head into h from pa_revocation_candidate.feed where scope_key=new.scope_key;
 select count(*),coalesce(max(seq),0) into n,m from pa_revocation_candidate.event where scope_key=new.scope_key;
 if h<>n or h<>m then raise exception 'revocation_head_inconsistent'; end if;
 return null;
end $$;
create constraint trigger check_feed_head after insert or update on pa_revocation_candidate.feed deferrable initially deferred for each row execute function pa_revocation_candidate.check_head();
revoke all on all functions in schema pa_revocation_candidate from public;
create constraint trigger check_event_head after insert on pa_revocation_candidate.event deferrable initially deferred for each row execute function pa_revocation_candidate.check_head();
create function pa_revocation_candidate.check_snapshot_event() returns trigger language plpgsql set search_path='' as $$
declare revoked_state boolean;has_event boolean;
begin
 select revoked into strict revoked_state from pa_revocation_candidate.snapshot where user_id=new.user_id and grant_id=new.grant_id and version=new.version;
 select exists(select 1 from pa_revocation_candidate.event where user_id=new.user_id and grant_id=new.grant_id and version=new.version) into has_event;
 if revoked_state<>has_event then raise exception 'revocation_snapshot_inconsistent'; end if;
 return null;
end $$;
create constraint trigger check_snapshot_state after insert or update on pa_revocation_candidate.snapshot deferrable initially deferred for each row execute function pa_revocation_candidate.check_snapshot_event();
create constraint trigger check_event_snapshot after insert on pa_revocation_candidate.event deferrable initially deferred for each row execute function pa_revocation_candidate.check_snapshot_event();
revoke all on all functions in schema pa_revocation_candidate from public;
