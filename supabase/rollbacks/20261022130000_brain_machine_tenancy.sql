-- Rollback of 20261022130000_brain_machine_tenancy.sql.
-- Restores the previous Brain machine behaviour: the implementations behind the deletion-hold wrappers
-- (account_erase_inner.brain_machine_access / brain_machine_model, whose public wrappers and grants are not
-- touched), unique(job_id) on claim, the principal_observe provenance list, and drops the new functions.
-- Kept on purpose, like the earlier Brain rollbacks keep their evidence: the added columns, the append-only
-- usage table with its triggers, including job_delete_usage and the plan exclusion (without them, erasing a
-- user that has usage rows would fail on the foreign key to job), the widened job.error_code check, and spend
-- reservations already made. Refuses to run while a job has more than one claim (a second attempt exists).
begin;
set local lock_timeout='10s';
do $guard$
begin
 if exists(select 1 from brain_machine_private.claim group by job_id having count(*)>1) then
  raise exception 'BRAIN_MACHINE_TENANCY_ROLLBACK_BLOCKED: jobs with more than one attempt exist; unique(job_id) cannot be restored';
 end if;
end $guard$;

create or replace function account_erase_inner.brain_machine_access(p_user uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog set timezone='UTC' set lock_timeout='2s' as $$
declare auth_request brain_machine_private.authorization_request; s jsonb; j brain_machine_private.job; r brain_machine_private.result; f brain_machine_private.feedback;
 v_request_id uuid; v_job_id uuid; epoch bigint; v_revision bigint; ev uuid; result jsonb; existing_receipt uuid;
begin
 if p_user is null or jsonb_typeof(p_input) is distinct from 'object' or p_action is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'BRAIN_READ_COMMITTED_REQUIRED'; end if;
 if p_action='reader_source' then return brain_machine_private.reader_source(p_user,(p_input->>'saved_id')::uuid); end if;
 -- Owner serialization avoids cross-action lock inversion and makes claim replay deterministic.
 select capture_epoch into epoch from public.knowledge_capture_account where user_id=p_user for update;
 if epoch is null then return jsonb_build_object('ok',false,'code','CANONICAL_IMPORT_REQUIRED'); end if;
 -- Expired unclaimed work cannot block the next eligible claim. No provider retry.
 update brain_machine_private.job set state='held' where user_id=p_user and state='pending' and expires_at<=clock_timestamp();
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
    insert into brain_machine_private.job(user_id,saved_id,pins,model,expires_at) values(p_user,(p_input->>'saved_id')::uuid,s->'pins',p_input->>'model',clock_timestamp()+interval '7 days')
     on conflict(user_id,pins,model,recipe) where state in ('pending','claimed','published') do nothing;
    select * into j from brain_machine_private.job where user_id=p_user and pins=s->'pins' and model=p_input->>'model' and state in ('pending','claimed','published') order by (state='published') desc,authorized_at desc,id desc limit 1;
    insert into brain_machine_private.authorization_request(user_id,request_id,job_id,input) values(p_user,(p_input->>'authorization_id')::uuid,j.id,p_input);
   end if;
  else
   select * into j from brain_machine_private.job where user_id=p_user and pins=s->'pins' order by (state='published') desc,authorized_at desc,id desc limit 1;
  end if;
  if j.id is null then return jsonb_build_object('ok',true,'job',null,'artifact',null,'pins',s->'pins'); end if;
 elsif p_action='claim' then
  v_request_id:=(p_input->>'request_id')::uuid;
  if v_request_id is null then return jsonb_build_object('ok',false,'code','BRAIN_INVALID_INPUT'); end if;
  select c.job_id into v_job_id from brain_machine_private.claim c where c.user_id=p_user and c.request_id=v_request_id;
  if not found then
   select * into j from brain_machine_private.job where user_id=p_user and state='pending' and expires_at>clock_timestamp() order by authorized_at,id limit 1 for update;
   v_job_id:=j.id;
   if v_job_id is not null then insert into brain_machine_private.claim(user_id,request_id,job_id) values(p_user,v_request_id,v_job_id); end if;
   if v_job_id is not null then update brain_machine_private.job set state='claimed',claimed_at=clock_timestamp() where id=v_job_id; end if;
  end if;
  if v_job_id is null then return jsonb_build_object('ok',true,'job',null); end if;
  select * into j from brain_machine_private.job where id=v_job_id and user_id=p_user for update;
 else
  select * into j from brain_machine_private.job where id=(p_input->>'job_id')::uuid and user_id=p_user for update;
  if j.id is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_FOUND'); end if;
 end if;
 if p_action='revoke' then
  update brain_machine_private.job set revoked_at=coalesce(revoked_at,clock_timestamp()),state='revoked' where id=j.id;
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
 select * into r from brain_machine_private.result where brain_machine_private.result.job_id=j.id;
 -- Immutable receipt recovery exports neither original nor analysis after withdrawal.
 if p_action='publish' and r.job_id is not null then
  if r.payload is distinct from p_input->'analysis' or r.digest is distinct from p_input->>'digest' then
   return jsonb_build_object('ok',false,'code','BRAIN_PUBLICATION_CONFLICT'); end if;
  return jsonb_build_object('ok',true,'job_id',j.id,'receipt_id',r.receipt_id,'digest',r.digest);
 end if;
 if p_action='report' then
  if j.state='failed' and j.error_code=p_input->>'error_code' then return jsonb_build_object('ok',true,'job_id',j.id,'state',j.state,'error_code',j.error_code); end if;
  if j.state<>'claimed' or r.job_id is not null or coalesce(p_input->>'error_code','') not in ('invalid_source','provider_auth','quota','outcome_unknown','validation','dependency_unavailable') then
   return jsonb_build_object('ok',false,'code','BRAIN_REPORT_CONFLICT'); end if;
  update brain_machine_private.job set state='failed',error_code=p_input->>'error_code' where id=j.id;
  return jsonb_build_object('ok',true,'job_id',j.id,'state','failed','error_code',p_input->>'error_code');
 end if;
 s:=brain_machine_private.source(p_user,j.saved_id);
 if not (s->>'ok')::boolean or s->'pins' is distinct from j.pins then
  update brain_machine_private.job set state='held' where id=j.id and state in ('pending','claimed');
  return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD','job_id',j.id);
 end if;
 if p_action in ('load','enqueue') and (j.revoked_at is not null or j.state in ('held','failed','revoked')) then
  return jsonb_build_object('ok',true,'job',to_jsonb(j),'pins',s->'pins','artifact',null,'feedback',null);
 end if;
 if j.revoked_at is not null or j.state in ('held','failed','revoked') or (p_action in ('claim','job','start','publish') and j.expires_at<=clock_timestamp()) then
  update brain_machine_private.job set state='held' where id=j.id and state in ('pending','claimed');
  return jsonb_build_object('ok',false,'code','BRAIN_SOURCE_OR_GRANT_HELD','job_id',j.id);
 end if;
 if p_action in ('claim','job') then
  if j.claimed_at is null then return jsonb_build_object('ok',false,'code','BRAIN_NOT_CLAIMED'); end if;
  return s||jsonb_build_object('job',to_jsonb(j),'job_id',j.id,'recipe',j.recipe,'model',j.model);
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
   insert into brain_machine_private.result(job_id,payload,digest) values(j.id,p_input->'analysis',p_input->>'digest') returning * into r;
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
 return jsonb_build_object('ok',true,'job',to_jsonb(j),'pins',s->'pins','artifact',r.payload,'feedback_delivery',case when f.event_id is null then null when exists(select 1 from brain_machine_private.feedback_receipt a where a.event_id=f.event_id) then 'acknowledged' else 'pending' end,'feedback',case when f.event_id is null then null else to_jsonb(f) end);
end $$;;

CREATE OR REPLACE FUNCTION account_erase_inner.brain_machine_model(p_user uuid, p_action text, p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_row brain_machine_private.runtime_model;
  v_auth uuid;
  v_stored text;
BEGIN
  IF p_user IS NULL OR jsonb_typeof(coalesce(p_input, '{}'::jsonb)) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_INPUT');
  END IF;
  IF p_action = 'get' THEN
    -- A retried authorization keeps the model it was stored with, so replay stays identical even
    -- after Brain switched models in between.
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k <> 'authorization_id') THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_INPUT');
    END IF;
    IF p_input ? 'authorization_id' THEN
      BEGIN
        v_auth := (p_input->>'authorization_id')::uuid;
      EXCEPTION WHEN others THEN RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_INPUT');
      END;
      SELECT input->>'model' INTO v_stored FROM brain_machine_private.authorization_request
        WHERE user_id = p_user AND request_id = v_auth;
      IF v_stored IN ('deepseek-flash', 'deepseek-v4-pro') THEN
        RETURN jsonb_build_object('ok', true, 'model', v_stored, 'reported_at', NULL, 'reported', true, 'replay', true);
      END IF;
    END IF;
    SELECT * INTO v_row FROM brain_machine_private.runtime_model WHERE user_id = p_user;
    RETURN jsonb_build_object('ok', true, 'model', coalesce(v_row.model, 'deepseek-flash'),
      'reported_at', v_row.reported_at, 'reported', v_row.user_id IS NOT NULL);
  ELSIF p_action = 'report' THEN
    IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['model']
       OR jsonb_typeof(p_input->'model') IS DISTINCT FROM 'string'
       OR (p_input->>'model') NOT IN ('deepseek-flash', 'deepseek-v4-pro') THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_INPUT');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_NOT_FOUND');
    END IF;
    INSERT INTO brain_machine_private.runtime_model (user_id, model, reported_at)
      VALUES (p_user, p_input->>'model', now())
    ON CONFLICT (user_id) DO UPDATE SET model = EXCLUDED.model, reported_at = EXCLUDED.reported_at;
    RETURN jsonb_build_object('ok', true);
  END IF;
  RETURN jsonb_build_object('ok', false, 'code', 'BRAIN_INVALID_ACTION');
END $$;;

alter table brain_machine_private.claim drop constraint if exists claim_job_attempt_key;
do $c$
begin
 if not exists(select 1 from pg_constraint where conrelid='brain_machine_private.claim'::regclass and conname='claim_job_id_key') then
  alter table brain_machine_private.claim add constraint claim_job_id_key unique(job_id);
 end if;
end $c$;

drop function if exists public.spend_reserve_raise(uuid,bigint);
drop function if exists public.brain_worker_principal_lookup(text);
drop function if exists public.brain_worker_principal_count();

delete from public.principal_observation where provenance='legacy_brain_worker';
alter table public.principal_observation drop constraint if exists principal_observation_provenance_check;
alter table public.principal_observation add constraint principal_observation_provenance_check
 check (provenance in ('legacy_inbox','legacy_integration','legacy_cron','legacy_ima','owner_fallback'));
CREATE OR REPLACE FUNCTION public.principal_observe(
  p_route text, p_method text, p_provenance text, p_had_bearer boolean, p_had_cookie boolean)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_route text := split_part(split_part(p_route, '?', 1), '#', 1);
BEGIN
  IF v_route IS NULL OR v_route !~ '^/[^?#[:space:]]{0,255}$'
     OR p_method IS NULL OR p_method !~ '^[A-Z]{3,10}$'
     OR p_provenance IS NULL OR p_provenance NOT IN ('legacy_inbox', 'legacy_integration', 'legacy_cron', 'legacy_ima', 'owner_fallback')
     OR p_had_bearer IS NULL OR p_had_cookie IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  INSERT INTO public.principal_observation (route, method, provenance, had_bearer, had_cookie)
    VALUES (v_route, p_method, p_provenance, p_had_bearer, p_had_cookie);
  RETURN true;
END $$;;
commit;
