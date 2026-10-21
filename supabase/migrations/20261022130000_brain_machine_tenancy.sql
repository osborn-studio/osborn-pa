-- Second-user Phase 3 §3 / §4 (docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md):
-- the Brain worker transport becomes multi-tenant and every analysis job is bound to a per-user spend
-- reservation.
--   * job: spend_reservation_id / bound_micro_cny / bound_version / attempt. The reservation is made in
--     the same transaction that creates the job (enqueue), after de-duplication and before the insert;
--     an existing active job never gets a second reservation. The bound is pinned on the job.
--   * claim: unique(job_id) -> unique(job_id, attempt); the attempt and the bound at claim time are
--     stored on the claim row, so a replayed claim returns exactly what the first one returned.
--     start / report / publish / usage_report carry the attempt (ATTEMPT_MISMATCH otherwise).
--   * report(bound_exceeded): the worker's bound must equal its latest brain_machine_model report
--     (BOUND_SOURCE_MISMATCH); spend_reserve_raise raises the SAME reservation in place; job.attempt += 1,
--     state back to pending. Only once; a second bound_exceeded fails the job. A refused raise fails the
--     job (SPEND_LIMIT) and releases the reservation.
--   * publish (usage supplied = protocol 2): usage is validated (USAGE_INVALID keeps the reservation), the
--     reservation is settled at usage.total_micro_cny in the same transaction, and the usage is stored in
--     the new append-only brain_machine_private.usage (job_id, attempt); the HTTP layer binds
--     result.digest = sha256(canonical_json({analysis, usage})) and passes usage_digest =
--     sha256(canonical_json(usage)); SQL compares stored digests on replay (BRAIN_IMMUTABLE / USAGE_CONFLICT).
--   * usage_report: Brain's idempotent evidence for failed / held / revoked / published jobs.
--   * brain_machine_model: report may carry {bound_micro_cny, bound_version}; get returns them. Enqueue
--     refuses without a reported bound (BRAIN_BOUND_MISSING) and without a limit row (SPEND_LIMIT_MISSING).
--   * spend_reserve_raise(p_reservation_id, p_new_upper_bound_micro_cny): raises a reserved reservation.
--   * brain_worker_principal_lookup / brain_worker_principal_count: service-only lookups for the erase
--     channel (revoked principals allowed) and the legacy-token cutoff (any registered principal, revoked
--     included, closes the legacy fallback for good).
--   * principal_observation accepts provenance 'legacy_brain_worker'.
--   * Deletion: usage is erased with its job (job BEFORE DELETE trigger) inside the account-erase sweep and
--     registered as a reviewed exclusion of the plan; its append-only trigger allows exactly that DELETE.
-- brain_machine_access and brain_machine_model are wrapped by the P6-a deletion hold: only the inner
-- implementations (account_erase_inner.*) are replaced; the public wrappers and their grants stay.
-- Idempotent. Rollback: supabase/rollbacks/20261022130000_brain_machine_tenancy.sql.
begin;
set local lock_timeout='10s';
do $pre$
begin
 if to_regclass('brain_machine_private.job') is null or to_regclass('brain_machine_private.runtime_model') is null
  or to_regclass('public.user_spend_ledger') is null or to_regprocedure('public.spend_reserve(uuid,text,bigint,uuid,integer)') is null
  or to_regprocedure('account_erase_inner.brain_machine_access(uuid,text,jsonb)') is null
  or to_regprocedure('account_erase_inner.brain_machine_model(uuid,text,jsonb)') is null
  or to_regprocedure('account_erase_private.permits(uuid)') is null
  or to_regclass('public.principal_observation') is null then
  raise exception 'BRAIN_MACHINE_TENANCY_PREREQUISITES_MISSING: apply the Brain machine, user-spend and account-deletion migrations first';
 end if;
end $pre$;

-- ── job / claim / runtime_model ─────────────────────────────────────────────────────────────────
alter table brain_machine_private.job add column if not exists spend_reservation_id uuid;
alter table brain_machine_private.job add column if not exists bound_micro_cny bigint;
alter table brain_machine_private.job add column if not exists bound_version text;
alter table brain_machine_private.job add column if not exists attempt integer not null default 1;
do $c$
begin
 if not exists(select 1 from pg_constraint where conrelid='brain_machine_private.job'::regclass and conname='job_attempt_positive') then
  alter table brain_machine_private.job add constraint job_attempt_positive check(attempt>=1);
 end if;
 if not exists(select 1 from pg_constraint where conrelid='brain_machine_private.job'::regclass and conname='job_bound_valid') then
  alter table brain_machine_private.job add constraint job_bound_valid check((bound_micro_cny is null)=(bound_version is null) and (bound_micro_cny is null or (bound_micro_cny>0 and char_length(bound_version) between 1 and 64)));
 end if;
end $c$;
-- bound_exceeded is a failure only when it repeats; SPEND_LIMIT when the raise is refused. tenant_erasing
-- belongs to the erase channel (another package adds the same value; the union is what matters).
alter table brain_machine_private.job drop constraint if exists job_error_code_check;
alter table brain_machine_private.job add constraint job_error_code_check check(error_code in ('invalid_source','provider_auth','quota','outcome_unknown','validation','dependency_unavailable','bound_exceeded','SPEND_LIMIT','tenant_erasing'));

alter table brain_machine_private.claim add column if not exists attempt integer not null default 1;
alter table brain_machine_private.claim add column if not exists bound_micro_cny bigint;
alter table brain_machine_private.claim add column if not exists bound_version text;
alter table brain_machine_private.claim drop constraint if exists claim_job_id_key;
do $c$
begin
 if not exists(select 1 from pg_constraint where conrelid='brain_machine_private.claim'::regclass and conname='claim_job_attempt_key') then
  alter table brain_machine_private.claim add constraint claim_job_attempt_key unique(job_id,attempt);
 end if;
 if not exists(select 1 from pg_constraint where conrelid='brain_machine_private.claim'::regclass and conname='claim_attempt_positive') then
  alter table brain_machine_private.claim add constraint claim_attempt_positive check(attempt>=1);
 end if;
end $c$;

alter table brain_machine_private.runtime_model add column if not exists bound_micro_cny bigint;
alter table brain_machine_private.runtime_model add column if not exists bound_version text;
do $c$
begin
 if not exists(select 1 from pg_constraint where conrelid='brain_machine_private.runtime_model'::regclass and conname='runtime_model_bound_valid') then
  alter table brain_machine_private.runtime_model add constraint runtime_model_bound_valid check((bound_micro_cny is null)=(bound_version is null) and (bound_micro_cny is null or (bound_micro_cny>0 and char_length(bound_version) between 1 and 64)));
 end if;
end $c$;

-- ── usage: append-only, one row per (job, attempt) ───────────────────────────────────────────────
create table if not exists brain_machine_private.usage (
 job_id uuid not null references brain_machine_private.job(id), attempt integer not null, usage jsonb not null,
 usage_digest text not null check (usage_digest ~ '^[a-f0-9]{64}$'), created_at timestamptz not null default now(),
 primary key (job_id, attempt)
);
create or replace function brain_machine_private.usage_immutable() returns trigger
language plpgsql set search_path to 'pg_catalog' as $$
begin
 -- Same narrow channel as the other Brain tables: only the account-erase sweep of the owning user may delete.
 if TG_OP='DELETE' and nullif(pg_catalog.current_setting('pa.erasure_user',true),'') is not null then
  if account_erase_private.permits((select j.user_id from brain_machine_private.job j where j.id=OLD.job_id)) then return OLD; end if;
 end if;
 raise exception 'BRAIN_IMMUTABLE';
end $$;
drop trigger if exists immutable_usage on brain_machine_private.usage;
create trigger immutable_usage before update or delete on brain_machine_private.usage for each row execute function brain_machine_private.usage_immutable();
drop trigger if exists immutable_usage_truncate on brain_machine_private.usage;
create trigger immutable_usage_truncate before truncate on brain_machine_private.usage for each statement execute function brain_machine_private.usage_immutable();
alter table brain_machine_private.usage enable row level security;
revoke all on brain_machine_private.usage from public,anon,authenticated,service_role;
revoke all on function brain_machine_private.usage_immutable() from public,anon,authenticated,service_role;
-- Deletion: usage has no owner column; it belongs to the user through its job. The account-erase plan is
-- rebuilt (DELETE + INSERT) whenever 20261012100000 is applied, so a plan row added here would not survive a
-- re-application; the table is therefore a reviewed exclusion that is erased by its parent: deleting a job
-- first deletes the job's usage rows (inside the erase sweep, where the append-only trigger permits exactly
-- that; anywhere else the usage trigger refuses and the job delete fails with BRAIN_IMMUTABLE).
create or replace function brain_machine_private.job_delete_usage() returns trigger
language plpgsql set search_path to 'pg_catalog' as $$
begin
 delete from brain_machine_private.usage where job_id=OLD.id;
 return OLD;
end $$;
revoke all on function brain_machine_private.job_delete_usage() from public,anon,authenticated,service_role;
drop trigger if exists job_delete_usage on brain_machine_private.job;
create trigger job_delete_usage before delete on brain_machine_private.job for each row execute function brain_machine_private.job_delete_usage();
insert into account_erase_private.exclusion (relation, reason) values
 ('brain_machine_private.usage'::regclass, 'erased with its job: job BEFORE DELETE trigger job_delete_usage inside the erase sweep (the plan is rebuilt by 20261012100000, so a plan row would not persist)')
 on conflict (relation) do update set reason = excluded.reason;

-- Usage structure: exactly {calls, total_micro_cny, basis_version}; every call exactly
-- {input_tokens, output_tokens, cost_micro_cny}, non-negative integers; the calls sum to the total; the
-- basis version matches the one the job was priced under (when it has one).
create or replace function brain_machine_private.usage_ok(u jsonb,p_basis text) returns boolean
language plpgsql immutable set search_path=pg_catalog as $$
declare c jsonb; total numeric:=0;
begin
 if jsonb_typeof(u) is distinct from 'object' or (select array_agg(k order by k) from jsonb_object_keys(u) k) is distinct from array['basis_version','calls','total_micro_cny'] then return false; end if;
 if jsonb_typeof(u->'basis_version') is distinct from 'string' or length(u->>'basis_version') not between 1 and 64 then return false; end if;
 if p_basis is not null and u->>'basis_version' is distinct from p_basis then return false; end if;
 if jsonb_typeof(u->'total_micro_cny') is distinct from 'number' or (u->>'total_micro_cny') !~ '^[0-9]{1,15}$' then return false; end if;
 if jsonb_typeof(u->'calls') is distinct from 'array' or jsonb_array_length(u->'calls')>64 then return false; end if;
 for c in select * from jsonb_array_elements(u->'calls') loop
  if jsonb_typeof(c) is distinct from 'object' or (select array_agg(k order by k) from jsonb_object_keys(c) k) is distinct from array['cost_micro_cny','input_tokens','output_tokens'] then return false; end if;
  if jsonb_typeof(c->'cost_micro_cny') is distinct from 'number' or jsonb_typeof(c->'input_tokens') is distinct from 'number' or jsonb_typeof(c->'output_tokens') is distinct from 'number'
   or (c->>'cost_micro_cny') !~ '^[0-9]{1,15}$' or (c->>'input_tokens') !~ '^[0-9]{1,15}$' or (c->>'output_tokens') !~ '^[0-9]{1,15}$' then return false; end if;
  total:=total+(c->>'cost_micro_cny')::numeric;
 end loop;
 return total=(u->>'total_micro_cny')::numeric;
exception when others then return false;
end $$;
revoke all on function brain_machine_private.usage_ok(jsonb,text) from public,anon,authenticated,service_role;

-- ── spend_reserve_raise ──────────────────────────────────────────────────────────────────────────
-- spend_reserve replays an existing (request_id, attempt_no) instead of adding to it, so a raise is its
-- own function: lock the user's limit row (same order as spend_reserve: limit row, then ledger row),
-- require a reserved reservation and new >= old, check only the delta against the limit, update the
-- SAME row in place.
create or replace function public.spend_reserve_raise(p_reservation_id uuid,p_new_upper_bound_micro_cny bigint)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='2s' as $$
declare v_row public.user_spend_ledger; v_limit public.user_spend_limit; v_used bigint; v_outstanding bigint; v_delta bigint;
begin
 if p_reservation_id is null or p_new_upper_bound_micro_cny is null or p_new_upper_bound_micro_cny<0 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select * into v_row from public.user_spend_ledger g where g.reservation_id=p_reservation_id;
 if v_row.reservation_id is null then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
 if exists(select 1 from public.user_deletion d where d.user_id=v_row.user_id) then return jsonb_build_object('ok',false,'code','ACCOUNT_DELETION_PENDING'); end if;
 select * into v_limit from public.user_spend_limit l where l.user_id=v_row.user_id and l.meter=v_row.meter for update;
 if v_limit.user_id is null then return jsonb_build_object('ok',false,'code','SPEND_LIMIT_MISSING'); end if;
 select * into v_row from public.user_spend_ledger g where g.reservation_id=p_reservation_id for update;
 if v_row.state<>'reserved' or p_new_upper_bound_micro_cny<v_row.reserved_micro_cny then
  return jsonb_build_object('ok',false,'code','SPEND_RAISE_CONFLICT','state',v_row.state);
 end if;
 select coalesce(sum(g.settled_micro_cny) filter (where g.state in ('settled','overrun')),0),coalesce(sum(g.reserved_micro_cny) filter (where g.state='reserved'),0)
  into v_used,v_outstanding from public.user_spend_ledger g where g.user_id=v_row.user_id and g.meter=v_row.meter and g.window_start=v_row.window_start;
 v_delta:=p_new_upper_bound_micro_cny-v_row.reserved_micro_cny;
 if v_used+v_outstanding+v_delta>v_limit.limit_micro_cny then
  return jsonb_build_object('ok',false,'code','SPEND_LIMIT','remaining',greatest(v_limit.limit_micro_cny-v_used-v_outstanding,0));
 end if;
 update public.user_spend_ledger set reserved_micro_cny=p_new_upper_bound_micro_cny where reservation_id=p_reservation_id;
 return jsonb_build_object('ok',true,'reservation_id',p_reservation_id,'reserved_micro_cny',p_new_upper_bound_micro_cny,
  'remaining',greatest(v_limit.limit_micro_cny-v_used-v_outstanding-v_delta,0));
end $$;
revoke all on function public.spend_reserve_raise(uuid,bigint) from public,anon,authenticated;
grant execute on function public.spend_reserve_raise(uuid,bigint) to service_role;

-- ── worker principal lookups (service only; no user argument, so no deletion-hold wrapper) ───────
-- The erase channel authenticates a brain_worker by token hash even after it was revoked (the last
-- tenant's deletion revokes the principal); the legacy env token is accepted only while no brain_worker
-- principal was ever registered, revoked ones included.
create or replace function public.brain_worker_principal_lookup(p_hash text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_row public.service_principal;
begin
 if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 select * into v_row from public.service_principal s where s.token_hash=p_hash and s.kind='brain_worker';
 if v_row.id is null then return jsonb_build_object('ok',false,'code','NOT_FOUND'); end if;
 return jsonb_build_object('ok',true,'id',v_row.id,'kind',v_row.kind,'revoked',v_row.revoked_at is not null);
end $$;
revoke all on function public.brain_worker_principal_lookup(text) from public,anon,authenticated;
grant execute on function public.brain_worker_principal_lookup(text) to service_role;
create or replace function public.brain_worker_principal_count()
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('ok',true,'count',(select count(*) from public.service_principal s where s.kind='brain_worker'))
$$;
revoke all on function public.brain_worker_principal_count() from public,anon,authenticated;
grant execute on function public.brain_worker_principal_count() to service_role;

-- ── principal observation: the legacy Brain worker token ────────────────────────────────────────
alter table public.principal_observation drop constraint if exists principal_observation_provenance_check;
alter table public.principal_observation add constraint principal_observation_provenance_check
 check (provenance in ('legacy_inbox','legacy_integration','legacy_cron','legacy_ima','owner_fallback','legacy_brain_worker'));
create or replace function public.principal_observe(p_route text,p_method text,p_provenance text,p_had_bearer boolean,p_had_cookie boolean)
returns boolean language plpgsql volatile security definer set search_path='' as $$
declare v_route text:=split_part(split_part(p_route,'?',1),'#',1);
begin
 if v_route is null or v_route !~ '^/[^?#[:space:]]{0,255}$'
  or p_method is null or p_method !~ '^[A-Z]{3,10}$'
  or p_provenance is null or p_provenance not in ('legacy_inbox','legacy_integration','legacy_cron','legacy_ima','owner_fallback','legacy_brain_worker')
  or p_had_bearer is null or p_had_cookie is null then
  raise exception 'INVALID_INPUT' using errcode='22023';
 end if;
 insert into public.principal_observation(route,method,provenance,had_bearer,had_cookie) values(v_route,p_method,p_provenance,p_had_bearer,p_had_cookie);
 return true;
end $$;

-- ── brain_machine_model: bound reporting ────────────────────────────────────────────────────────
create or replace function account_erase_inner.brain_machine_model(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='2s' as $$
declare v_row brain_machine_private.runtime_model; v_auth uuid; v_stored text;
begin
 if p_user is null or jsonb_typeof(coalesce(p_input,'{}'::jsonb))<>'object' then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
 if p_action='get' then
  if exists(select 1 from jsonb_object_keys(p_input) k where k<>'authorization_id') then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
  if p_input ? 'authorization_id' then
   begin v_auth:=(p_input->>'authorization_id')::uuid;
   exception when others then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT');
   end;
   select input->>'model' into v_stored from brain_machine_private.authorization_request where user_id=p_user and request_id=v_auth;
   if v_stored in ('deepseek-flash','deepseek-v4-pro') then
    select * into v_row from brain_machine_private.runtime_model where user_id=p_user;
    return jsonb_build_object('ok',true,'model',v_stored,'reported_at',null,'reported',true,'replay',true,'bound_micro_cny',v_row.bound_micro_cny,'bound_version',v_row.bound_version);
   end if;
  end if;
  select * into v_row from brain_machine_private.runtime_model where user_id=p_user;
  return jsonb_build_object('ok',true,'model',coalesce(v_row.model,'deepseek-flash'),'reported_at',v_row.reported_at,'reported',v_row.user_id is not null,
   'bound_micro_cny',v_row.bound_micro_cny,'bound_version',v_row.bound_version);
 elsif p_action='report' then
  if not (p_input ? 'model') or exists(select 1 from jsonb_object_keys(p_input) k where k not in ('model','bound_micro_cny','bound_version'))
   or jsonb_typeof(p_input->'model') is distinct from 'string' or (p_input->>'model') not in ('deepseek-flash','deepseek-v4-pro')
   or (p_input ? 'bound_micro_cny')<>(p_input ? 'bound_version') then
   return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT');
  end if;
  if p_input ? 'bound_micro_cny' and (jsonb_typeof(p_input->'bound_micro_cny') is distinct from 'number' or (p_input->>'bound_micro_cny') !~ '^[1-9][0-9]{0,14}$'
   or jsonb_typeof(p_input->'bound_version') is distinct from 'string' or length(p_input->>'bound_version') not between 1 and 64) then
   return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT');
  end if;
  if not exists(select 1 from auth.users where id=p_user) then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
  insert into brain_machine_private.runtime_model(user_id,model,reported_at,bound_micro_cny,bound_version)
   values(p_user,p_input->>'model',now(),(p_input->>'bound_micro_cny')::bigint,p_input->>'bound_version')
  on conflict(user_id) do update set model=excluded.model,reported_at=excluded.reported_at,
   bound_micro_cny=coalesce(excluded.bound_micro_cny,brain_machine_private.runtime_model.bound_micro_cny),
   bound_version=coalesce(excluded.bound_version,brain_machine_private.runtime_model.bound_version);
  return jsonb_build_object('ok',true);
 end if;
 return jsonb_build_object('ok',false,'code','BRAIN_INVALID_ACTION');
end $$;

-- ── brain_machine_access ────────────────────────────────────────────────────────────────────────
create or replace function account_erase_inner.brain_machine_access(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog set timezone='UTC' set lock_timeout='2s' as $$
declare auth_request brain_machine_private.authorization_request; s jsonb; j brain_machine_private.job; r brain_machine_private.result; f brain_machine_private.feedback;
 cl brain_machine_private.claim; u brain_machine_private.usage; rm brain_machine_private.runtime_model;
 v_request_id uuid; v_job_id uuid; epoch bigint; v_revision bigint; ev uuid; result jsonb; existing_receipt uuid;
 v_attempt integer; v_fresh boolean:=false; v_with_usage boolean; v_now timestamptz; v_new_id uuid; v_res jsonb; v_limit bigint; v_bound bigint; v_version text; v_code text; v_digest text; v_total bigint; n integer;
begin
 if p_user is null or jsonb_typeof(p_input) is distinct from 'object' or p_action is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
 -- Protocol 2 names the tenant in the request; the HTTP layer authorizes it against the worker's tenant
 -- scope and passes it as p_user. A user_id that survives into the input must be that same user.
 if p_input ? 'user_id' and (p_input->>'user_id') is distinct from p_user::text then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'BRAIN_READ_COMMITTED_REQUIRED'; end if;
 if p_action='reader_source' then return brain_machine_private.reader_source(p_user,(p_input->>'saved_id')::uuid); end if;
 -- Owner serialization avoids cross-action lock inversion and makes claim replay deterministic.
 select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for update;
 if epoch is null then return jsonb_build_object('ok',false,'code','CANONICAL_IMPORT_REQUIRED'); end if;
 -- Expired unclaimed work cannot block the next eligible claim. No provider retry, and an unclaimed job
 -- never reached the provider, so its reservation is released here.
 with e as (update brain_machine_private.job set state='held' where user_id=p_user and state='pending' and expires_at<=clock_timestamp() returning spend_reservation_id rid)
  select count(case when e.rid is not null then public.spend_release(e.rid) end) into n from e;
 if p_action in ('source','enqueue','load') then
  s:=brain_machine_private.source(p_user,(p_input->>'saved_id')::uuid);
  if not (s->>'ok')::boolean then return s; end if;
  if p_action='source' then return s-'body'; end if;
  if p_action='enqueue' then
   if p_input->'pins' is distinct from s->'pins' or p_input->'authorize_external_processing' is distinct from 'true'::jsonb
    or (p_input->>'authorization_id')::uuid is null or coalesce(p_input->>'model','') not in ('deepseek-flash','deepseek-v4-pro') then return jsonb_build_object('ok',false,'code','BRAIN_AUTHORIZATION_REQUIRED'); end if;
   select * into auth_request from brain_machine_private.authorization_request where user_id=p_user and request_id=(p_input->>'authorization_id')::uuid;
   if found then
    if auth_request.input is distinct from p_input then return jsonb_build_object('ok',false,'code','BRAIN_AUTHORIZATION_CONFLICT'); end if;
    select * into j from brain_machine_private.job where id=auth_request.job_id;
   else
    -- De-duplicate first: an already active job for this source and model is reused and needs no new reservation.
    select * into j from brain_machine_private.job where user_id=p_user and pins=s->'pins' and model=p_input->>'model' and state in ('pending','claimed','published') order by (state='published') desc,authorized_at desc,id desc limit 1;
    if j.id is null then
     -- A new job: reserve its per-article upper bound atomically with its creation. No reported bound or no
     -- limit row refuses (never an env default, never unlimited); nothing has been written yet.
     select * into rm from brain_machine_private.runtime_model where user_id=p_user;
     if rm.bound_micro_cny is null or rm.bound_version is null then return jsonb_build_object('ok',false,'code','BRAIN_BOUND_MISSING'); end if;
     v_new_id:=gen_random_uuid();
     v_res:=public.spend_reserve(p_user,'brain_analysis',rm.bound_micro_cny,v_new_id,1);
     if v_res->>'ok' is distinct from 'true' then
      select l.limit_micro_cny into v_limit from public.user_spend_limit l where l.user_id=p_user and l.meter='brain_analysis';
      return jsonb_build_object('ok',false,'code',coalesce(v_res->>'code','SPEND_UNAVAILABLE'),'remaining',v_res->'remaining','limit_micro_cny',v_limit);
     end if;
     insert into brain_machine_private.job(id,user_id,saved_id,pins,model,expires_at,spend_reservation_id,bound_micro_cny,bound_version)
      values(v_new_id,p_user,(p_input->>'saved_id')::uuid,s->'pins',p_input->>'model',clock_timestamp()+interval '7 days',(v_res->>'reservation_id')::uuid,rm.bound_micro_cny,rm.bound_version);
     select * into j from brain_machine_private.job where id=v_new_id;
    end if;
    insert into brain_machine_private.authorization_request(user_id,request_id,job_id,input) values(p_user,(p_input->>'authorization_id')::uuid,j.id,p_input);
   end if;
  else
   select * into j from brain_machine_private.job where user_id=p_user and pins=s->'pins' order by (state='published') desc,authorized_at desc,id desc limit 1;
  end if;
  if j.id is null then return jsonb_build_object('ok',true,'job',null,'artifact',null,'pins',s->'pins'); end if;
 elsif p_action='claim' then
  v_request_id:=(p_input->>'request_id')::uuid;
  if v_request_id is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
  select * into cl from brain_machine_private.claim c where c.user_id=p_user and c.request_id=v_request_id;
  if not found then
   select * into j from brain_machine_private.job where user_id=p_user and state='pending' and expires_at>clock_timestamp() order by authorized_at,id limit 1 for update;
   v_job_id:=j.id;
   if v_job_id is not null then
    insert into brain_machine_private.claim(user_id,request_id,job_id,attempt,bound_micro_cny,bound_version) values(p_user,v_request_id,v_job_id,j.attempt,j.bound_micro_cny,j.bound_version) returning * into cl;
    update brain_machine_private.job set state='claimed',claimed_at=clock_timestamp() where id=v_job_id;
    v_fresh:=true;
   end if;
  else
   v_job_id:=cl.job_id;
  end if;
  if v_job_id is null then return jsonb_build_object('ok',true,'job',null); end if;
  select * into j from brain_machine_private.job where id=v_job_id and user_id=p_user for update;
  -- A claim whose attempt was since replaced (bound_exceeded) is stale: it never answers with a mixture of
  -- the old claim and the new attempt; the worker claims again with a new request_id.
  if not v_fresh and j.attempt>cl.attempt then return jsonb_build_object('ok',false,'code','ATTEMPT_MISMATCH'); end if;
 else
  select * into j from brain_machine_private.job where id=(p_input->>'job_id')::uuid and user_id=p_user for update;
  if j.id is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
  -- Attempt model: start / report / publish / usage_report name the attempt they act on.
  if p_action in ('start','report','publish','usage_report') then
   if p_input ? 'attempt' then
    if jsonb_typeof(p_input->'attempt') is distinct from 'number' or (p_input->>'attempt') !~ '^[1-9][0-9]{0,8}$' then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
    v_attempt:=(p_input->>'attempt')::integer;
   elsif p_action='usage_report' then
    return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT');
   end if;
   if v_attempt is not null and p_action<>'usage_report' and v_attempt<>j.attempt then
    -- A delayed bound_exceeded report of an attempt that was already replaced only replays its original
    -- result; it never touches the new attempt.
    if p_action='report' and p_input->>'error_code'='bound_exceeded' and v_attempt<j.attempt
     and exists(select 1 from brain_machine_private.claim c where c.job_id=j.id and c.attempt=v_attempt) then
     return jsonb_build_object('ok',true,'job_id',j.id,'state','pending','error_code','bound_exceeded','attempt',v_attempt+1,'bound_micro_cny',j.bound_micro_cny,'bound_version',j.bound_version);
    end if;
    return jsonb_build_object('ok',false,'code','ATTEMPT_MISMATCH');
   end if;
  end if;
 end if;
 if p_action='revoke' then
  update brain_machine_private.job set revoked_at=coalesce(revoked_at,clock_timestamp()),state='revoked' where id=j.id;
  if j.state='pending' and j.claimed_at is null and j.spend_reservation_id is not null then perform public.spend_release(j.spend_reservation_id); end if;
  return jsonb_build_object('ok',true,'job_id',j.id,'state','revoked');
 end if;
 if p_action='feedback_outbox' then
  select coalesce(jsonb_agg(to_jsonb(x) order by x.revision),'[]'::jsonb) into result from
   (select fb.* from brain_machine_private.feedback fb left join brain_machine_private.feedback_receipt a using(event_id) where fb.job_id=j.id and a.event_id is null order by revision limit 20) x;
  return jsonb_build_object('ok',true,'events',result);
 end if;
 if p_action='feedback_ack' then
  ev:=(p_input->>'event_id')::uuid;
  if not exists(select 1 from brain_machine_private.feedback fb where fb.event_id=ev and fb.job_id=j.id and fb.user_id=p_user) or (p_input->>'receipt_id')::uuid is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
  select receipt_id into existing_receipt from brain_machine_private.feedback_receipt where event_id=ev;
  if found and existing_receipt is distinct from (p_input->>'receipt_id')::uuid then return jsonb_build_object('ok',false,'code','BRAIN_RECEIPT_CONFLICT'); end if;
  insert into brain_machine_private.feedback_receipt(event_id,receipt_id) values(ev,(p_input->>'receipt_id')::uuid) on conflict(event_id) do nothing;
  return jsonb_build_object('ok',true,'event_id',ev,'receipt_id',p_input->>'receipt_id');
 end if;
 if p_action='usage_report' then
  -- Brain's evidence of what an attempt cost. It never needs the source: held and revoked jobs report too.
  v_digest:=p_input->>'usage_digest';
  select * into cl from brain_machine_private.claim c where c.job_id=j.id and c.attempt=v_attempt;
  if cl.job_id is null then return jsonb_build_object('ok',false,'code','ATTEMPT_MISMATCH'); end if;
  if coalesce(v_digest,'') !~ '^[a-f0-9]{64}$' or not brain_machine_private.usage_ok(p_input->'usage',cl.bound_version) then return jsonb_build_object('ok',false,'code','USAGE_INVALID'); end if;
  if j.state not in ('failed','held','revoked','published') then return jsonb_build_object('ok',false,'code','BRAIN_REPORT_CONFLICT'); end if;
  select * into u from brain_machine_private.usage x where x.job_id=j.id and x.attempt=v_attempt;
  if u.job_id is not null and u.usage_digest is distinct from v_digest then return jsonb_build_object('ok',false,'code','USAGE_CONFLICT'); end if;
  v_total:=(p_input#>>'{usage,total_micro_cny}')::bigint;
  if j.spend_reservation_id is not null and v_attempt=j.attempt then
   v_res:=public.spend_settle(j.spend_reservation_id,v_total);
   if v_res->>'ok' is distinct from 'true' then return jsonb_build_object('ok',false,'code','USAGE_CONFLICT'); end if;
  end if;
  if u.job_id is null then insert into brain_machine_private.usage(job_id,attempt,usage,usage_digest) values(j.id,v_attempt,p_input->'usage',v_digest); end if;
  return jsonb_build_object('ok',true,'job_id',j.id,'attempt',v_attempt,'usage_digest',v_digest,'replayed',u.job_id is not null);
 end if;
 select * into r from brain_machine_private.result where brain_machine_private.result.job_id=j.id;
 -- Immutable receipt recovery exports neither original nor analysis after withdrawal.
 if p_action='publish' and r.job_id is not null then
  if r.payload is distinct from p_input->'analysis' or r.digest is distinct from p_input->>'digest' then
   return jsonb_build_object('ok',false,'code','BRAIN_PUBLICATION_CONFLICT'); end if;
  -- A publication made with usage (protocol 2) stored its usage in the same instant as the result and must
  -- be replayed with the same usage. One made without (protocol 1) may get its usage later from usage_report;
  -- its plain replay stays valid.
  select x.usage_digest,x.created_at=r.created_at into v_digest,v_with_usage from brain_machine_private.usage x where x.job_id=j.id and x.attempt=j.attempt;
  if (v_with_usage is true or p_input ? 'usage_digest') and v_digest is distinct from p_input->>'usage_digest' then return jsonb_build_object('ok',false,'code','BRAIN_IMMUTABLE'); end if;
  return jsonb_build_object('ok',true,'job_id',j.id,'receipt_id',r.receipt_id,'digest',r.digest);
 end if;
 if p_action='report' then
  v_code:=p_input->>'error_code';
  if j.state='failed' and (j.error_code=v_code or (v_code='bound_exceeded' and j.error_code='SPEND_LIMIT')) then return jsonb_build_object('ok',true,'job_id',j.id,'state',j.state,'error_code',j.error_code); end if;
  if j.state<>'claimed' or r.job_id is not null or coalesce(v_code,'') not in ('invalid_source','provider_auth','quota','outcome_unknown','validation','dependency_unavailable','bound_exceeded') then
   return jsonb_build_object('ok',false,'code','BRAIN_REPORT_CONFLICT'); end if;
  if v_code='bound_exceeded' then
   -- The worker's current bound is only believed when it equals its own latest model report.
   if jsonb_typeof(p_input->'bound_micro_cny') is distinct from 'number' or (p_input->>'bound_micro_cny') !~ '^[1-9][0-9]{0,14}$'
    or jsonb_typeof(p_input->'bound_version') is distinct from 'string' or length(p_input->>'bound_version') not between 1 and 64 then
    return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
   v_bound:=(p_input->>'bound_micro_cny')::bigint; v_version:=p_input->>'bound_version';
   select * into rm from brain_machine_private.runtime_model where user_id=p_user;
   if rm.bound_micro_cny is distinct from v_bound or rm.bound_version is distinct from v_version then return jsonb_build_object('ok',false,'code','BOUND_SOURCE_MISMATCH'); end if;
   if v_bound<=coalesce(j.bound_micro_cny,0) or exists(select 1 from brain_machine_private.execution e where e.job_id=j.id) then return jsonb_build_object('ok',false,'code','BRAIN_REPORT_CONFLICT'); end if;
   if j.attempt>=2 then
    -- Only one raise per job. Nothing was executed, so the reservation is released.
    update brain_machine_private.job set state='failed',error_code='bound_exceeded' where id=j.id;
    if j.spend_reservation_id is not null then perform public.spend_release(j.spend_reservation_id); end if;
    return jsonb_build_object('ok',true,'job_id',j.id,'state','failed','error_code','bound_exceeded');
   end if;
   if j.spend_reservation_id is not null then
    v_res:=public.spend_reserve_raise(j.spend_reservation_id,v_bound);
    if v_res->>'ok' is distinct from 'true' then
     if v_res->>'code'='SPEND_LIMIT' then
      update brain_machine_private.job set state='failed',error_code='SPEND_LIMIT' where id=j.id;
      perform public.spend_release(j.spend_reservation_id);
      return jsonb_build_object('ok',true,'job_id',j.id,'state','failed','error_code','SPEND_LIMIT');
     end if;
     return jsonb_build_object('ok',false,'code',coalesce(v_res->>'code','SPEND_UNAVAILABLE'));
    end if;
   end if;
   update brain_machine_private.job set bound_micro_cny=v_bound,bound_version=v_version,attempt=attempt+1,state='pending',claimed_at=null where id=j.id;
   return jsonb_build_object('ok',true,'job_id',j.id,'state','pending','error_code','bound_exceeded','attempt',j.attempt+1,'bound_micro_cny',v_bound,'bound_version',v_version);
  end if;
  update brain_machine_private.job set state='failed',error_code=v_code where id=j.id;
  return jsonb_build_object('ok',true,'job_id',j.id,'state','failed','error_code',v_code);
 end if;
 s:=brain_machine_private.source(p_user,j.saved_id);
 if not (s->>'ok')::boolean or s->'pins' is distinct from j.pins then
  update brain_machine_private.job set state='held' where id=j.id and state in ('pending','claimed');
  -- Unclaimed work, or a claim made in this very call (its response is this refusal, so no source was
  -- delivered), never reached the provider: release.
  if ((j.state='pending' and j.claimed_at is null) or v_fresh) and j.spend_reservation_id is not null then perform public.spend_release(j.spend_reservation_id); end if;
  return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD','job_id',j.id);
 end if;
 if p_action in ('load','enqueue') and (j.revoked_at is not null or j.state in ('held','failed','revoked')) then
  return jsonb_build_object('ok',true,'job',to_jsonb(j)-'spend_reservation_id','pins',s->'pins','artifact',null,'feedback',null);
 end if;
 if j.revoked_at is not null or j.state in ('held','failed','revoked') or (p_action in ('claim','job','start','publish') and j.expires_at<=clock_timestamp()) then
  update brain_machine_private.job set state='held' where id=j.id and state in ('pending','claimed');
  if ((j.state='pending' and j.claimed_at is null) or v_fresh) and j.spend_reservation_id is not null then perform public.spend_release(j.spend_reservation_id); end if;
  return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD','job_id',j.id);
 end if;
 if p_action in ('claim','job') then
  if j.claimed_at is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_CLAIMED'); end if;
  -- A claim answers with the attempt and bound it was made under, even when replayed later.
  return s||jsonb_build_object('job',to_jsonb(j)-'spend_reservation_id','job_id',j.id,'recipe',j.recipe,'model',j.model,
   'attempt',case when p_action='claim' then cl.attempt else j.attempt end,
   'bound_micro_cny',case when p_action='claim' then cl.bound_micro_cny else j.bound_micro_cny end,
   'bound_version',case when p_action='claim' then cl.bound_version else j.bound_version end);
 end if;
 if p_action='start' then
  if j.state<>'claimed' or j.claimed_at is null or (p_input->>'execution_id')::uuid is null then return jsonb_build_object('ok',false,'code','BRAIN_START_CONFLICT'); end if;
  if exists(select 1 from brain_machine_private.execution e where e.job_id=j.id and e.execution_id is distinct from (p_input->>'execution_id')::uuid) then return jsonb_build_object('ok',false,'code','BRAIN_START_CONFLICT'); end if;
  insert into brain_machine_private.execution(job_id,execution_id) values(j.id,(p_input->>'execution_id')::uuid) on conflict(job_id) do nothing;
  return jsonb_build_object('ok',true,'job_id',j.id,'execution_id',p_input->>'execution_id');
 end if;
 select * into r from brain_machine_private.result where brain_machine_private.result.job_id=j.id;
 if p_action='publish' then
  if not exists(select 1 from brain_machine_private.execution e where e.job_id=j.id) then return jsonb_build_object('ok',false,'code','BRAIN_NOT_STARTED'); end if;
  if j.claimed_at is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_CLAIMED'); end if;
  if coalesce(p_input->>'digest','') !~ '^[a-f0-9]{64}$' or not brain_machine_private.valid_result(p_input->'analysis',j,s->>'body') then
   return jsonb_build_object('ok',false,'code','BRAIN_INVALID_ANALYSIS'); end if;
  if r.job_id is not null and (r.payload is distinct from p_input->'analysis' or r.digest is distinct from p_input->>'digest') then
   return jsonb_build_object('ok',false,'code','BRAIN_PUBLICATION_CONFLICT'); end if;
  if r.job_id is null then
   v_digest:=p_input->>'usage_digest';
   v_now:=clock_timestamp();
   -- Without usage (protocol 1, owner only, during the cutover) nothing can be settled: the reservation
   -- stays outstanding and Brain's protocol-2 usage_report settles it later (it accepts published jobs).
   if p_input ? 'usage' then
    if coalesce(v_digest,'') !~ '^[a-f0-9]{64}$' or not brain_machine_private.usage_ok(p_input->'usage',j.bound_version) then return jsonb_build_object('ok',false,'code','USAGE_INVALID'); end if;
    if exists(select 1 from brain_machine_private.usage x where x.job_id=j.id and x.attempt=j.attempt) then return jsonb_build_object('ok',false,'code','USAGE_CONFLICT'); end if;
    -- Settle first: a refusal returns before any row of this publication is written.
    if j.spend_reservation_id is not null then
     v_res:=public.spend_settle(j.spend_reservation_id,(p_input#>>'{usage,total_micro_cny}')::bigint);
     if v_res->>'ok' is distinct from 'true' then return jsonb_build_object('ok',false,'code','USAGE_CONFLICT'); end if;
    end if;
    insert into brain_machine_private.usage(job_id,attempt,usage,usage_digest,created_at) values(j.id,j.attempt,p_input->'usage',v_digest,v_now);
   elsif v_digest is not null then
    return jsonb_build_object('ok',false,'code','USAGE_INVALID');
   end if;
   insert into brain_machine_private.result(job_id,payload,digest,created_at) values(j.id,p_input->'analysis',p_input->>'digest',v_now) returning * into r;
   update brain_machine_private.job set state='published' where id=j.id;
  end if;
  return jsonb_build_object('ok',true,'job_id',j.id,'receipt_id',r.receipt_id,'digest',r.digest);
 end if;
 if p_action='feedback' then
  if r.job_id is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_PUBLISHED'); end if;
  ev:=(p_input->>'event_id')::uuid;
  if ev is null or coalesce(p_input->>'value','') not in ('useful','not_useful','needs_correction') or coalesce(p_input->>'expected_revision','') !~ '^[0-9]+$' then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
  select * into f from brain_machine_private.feedback where event_id=ev;
  if found then
   if f.user_id is distinct from p_user or f.job_id is distinct from j.id or f.value is distinct from p_input->>'value' or f.revision is distinct from (p_input->>'expected_revision')::bigint+1 then
    return jsonb_build_object('ok',false,'code','BRAIN_EVENT_CONFLICT'); end if;
   return jsonb_build_object('ok',true,'feedback',to_jsonb(f));
  end if;
  select coalesce(max(x.revision),0) into v_revision from brain_machine_private.feedback x where x.job_id=j.id;
  if v_revision is distinct from (p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','BRAIN_FEEDBACK_CONFLICT'); end if;
  insert into brain_machine_private.feedback(event_id,user_id,job_id,revision,value) values(ev,p_user,j.id,v_revision+1,p_input->>'value') returning * into f;
  return jsonb_build_object('ok',true,'feedback',to_jsonb(f));
 end if;
 if p_action not in ('enqueue','load') then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_ACTION'); end if;
 select * into f from brain_machine_private.feedback x where x.job_id=j.id order by x.revision desc limit 1;
 return jsonb_build_object('ok',true,'job',to_jsonb(j)-'spend_reservation_id','pins',s->'pins','artifact',r.payload,'feedback_delivery',case when f.event_id is null then null when exists(select 1 from brain_machine_private.feedback_receipt a where a.event_id=f.event_id) then 'acknowledged' else 'pending' end,'feedback',case when f.event_id is null then null else to_jsonb(f) end);
end $$;

do $post$
begin
 if not account_erase_private.wrapped_pair_ok('public.brain_machine_access(uuid,text,jsonb)'::regprocedure)
  or not account_erase_private.wrapped_pair_ok('public.brain_machine_model(uuid,text,jsonb)'::regprocedure) then
  raise exception 'BRAIN_MACHINE_TENANCY_WRAPPER_INVALID';
 end if;
end $post$;
commit;
