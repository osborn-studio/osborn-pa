-- Rollback of 20261022140000_brain_reading_tenancy.sql: back to the single-tenant Brain reading policy.
-- Only the OWNER's tenant survives (policy, learning_config, and the owner's self-issued policy_operation rows;
-- operator_id is set to the owner again). Other tenants' policy rows and receipts, and receipts written by service
-- principals or by an operator on another tenant, are removed: the old schema cannot represent them.
-- The previous function definitions are restored verbatim (the ones current after 20261020120000).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── tables ──────────────────────────────────────────────────────────────────────────────────────
DO $rb$
DECLARE v_owner constant uuid := '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'brain_reading_private' AND table_name = 'policy' AND column_name = 'user_id') THEN
    DELETE FROM brain_reading_private.policy WHERE user_id <> v_owner;
    DELETE FROM brain_reading_private.learning_config WHERE user_id <> v_owner;
    ALTER TABLE brain_reading_private.policy ADD COLUMN singleton boolean NOT NULL DEFAULT true;
    ALTER TABLE brain_reading_private.policy ADD COLUMN operator_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;
    UPDATE brain_reading_private.policy SET operator_id = user_id;
    ALTER TABLE brain_reading_private.policy DROP COLUMN user_id;   -- drops the user_id primary key and foreign key
    ALTER TABLE brain_reading_private.policy ADD CONSTRAINT policy_pkey PRIMARY KEY (singleton);
    ALTER TABLE brain_reading_private.policy ADD CONSTRAINT policy_singleton_check CHECK (singleton);
    ALTER TABLE brain_reading_private.learning_config ADD COLUMN singleton boolean NOT NULL DEFAULT true;
    ALTER TABLE brain_reading_private.learning_config DROP COLUMN user_id;
    ALTER TABLE brain_reading_private.learning_config ADD CONSTRAINT learning_config_pkey PRIMARY KEY (singleton);
    ALTER TABLE brain_reading_private.learning_config ADD CONSTRAINT learning_config_singleton_check CHECK (singleton);
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'brain_reading_private' AND table_name = 'policy_operation' AND column_name = 'actor_user') THEN
    DELETE FROM brain_reading_private.policy_operation WHERE actor_user IS NULL OR actor_user <> user_id;
    DROP INDEX IF EXISTS brain_reading_private.policy_operation_actor_target_id;
    DROP INDEX IF EXISTS brain_reading_private.policy_operation_actor_user;
    ALTER TABLE brain_reading_private.policy_operation ADD COLUMN actor uuid REFERENCES auth.users(id) ON DELETE CASCADE;
    UPDATE brain_reading_private.policy_operation SET actor = actor_user;
    ALTER TABLE brain_reading_private.policy_operation DROP CONSTRAINT IF EXISTS policy_operation_one_actor;
    ALTER TABLE brain_reading_private.policy_operation DROP COLUMN actor_kind;
    ALTER TABLE brain_reading_private.policy_operation DROP COLUMN actor_principal;
    ALTER TABLE brain_reading_private.policy_operation DROP COLUMN actor_user;
    ALTER TABLE brain_reading_private.policy_operation DROP COLUMN user_id;     -- drops the (user_id, runtime_generation, id) key
    ALTER TABLE brain_reading_private.policy_operation ALTER COLUMN actor SET NOT NULL;
    ALTER TABLE brain_reading_private.policy_operation ADD PRIMARY KEY (actor, runtime_generation, id);
  END IF;
END $rb$;

-- ── deletion registry ───────────────────────────────────────────────────────────────────────────
DELETE FROM account_erase_private.plan WHERE ord IN (271, 272);
UPDATE account_erase_private.plan SET predicate = 'actor = $1' WHERE relation = 'brain_reading_private.policy_operation'::regclass;
INSERT INTO account_erase_private.exclusion (relation, reason) VALUES
  ('brain_reading_private.policy'::regclass, 'global policy row; operator_id is ON DELETE SET NULL, not user content')
ON CONFLICT (relation) DO UPDATE SET reason = excluded.reason;

-- ── RPCs: drop the tenant signatures (wrapper rows first), restore the three-argument ones ────────
DO $rb$
DECLARE f text; v_pub regprocedure; v_inner regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['brain_policy_access(uuid,uuid,text,jsonb)', 'brain_learning_access(uuid,uuid,text,jsonb)', 'brain_tenant_init(uuid)'] LOOP
    v_pub := to_regprocedure('public.' || f); v_inner := to_regprocedure('account_erase_inner.' || f);
    DELETE FROM account_erase_private.wrapped w WHERE w.public_fn = v_pub OR w.inner_fn = v_inner;
    IF v_pub IS NOT NULL THEN EXECUTE 'DROP FUNCTION public.' || f; END IF;
    IF v_inner IS NOT NULL THEN EXECUTE 'DROP FUNCTION account_erase_inner.' || f; END IF;
  END LOOP;
END $rb$;

CREATE OR REPLACE FUNCTION public.brain_policy_access(p_actor uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
declare pol brain_reading_private.policy; acct brain_reading_private.account; rec brain_reading_private.policy_operation;
 shadow brain_reading_private.policy_shadow; req jsonb; receipt jsonb; metrics jsonb; pin jsonb;
 rid uuid; rg bigint; target text; k text; v numeric;
begin
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 if p_action='shadow_commit' then perform 1 from public.knowledge_capture_account where user_id=p_actor for update;end if;
 select * into pol from brain_reading_private.policy where singleton for update;
 if p_actor is null or pol.operator_id is distinct from p_actor then return jsonb_build_object('ok',false,'code','OPERATOR_REQUIRED');end if;
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>131072 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_action not in ('status','activate','rollback','pause','shadow_snapshot','shadow_get','shadow_commit') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_action<>'pause' and (coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' or (p_input->>'runtime_generation')::bigint<>pol.runtime_generation) then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action='status' then
  select * into acct from brain_reading_private.account where user_id=p_actor;
  return jsonb_build_object('ok',true,'generation',pol.generation,'runtime_generation',pol.runtime_generation,'active',pol.artifact,'last_good',pol.last_good,'enabled',pol.enabled,'manifest_hash',pol.manifest_hash,'traffic_class',pol.traffic_class,
   'shadows',case when acct.clearing is null then coalesce((select jsonb_agg(s) from (select sh.id,sh.metrics,sh.created_at,sh.request from brain_reading_private.policy_shadow sh where sh.user_id=p_actor and sh.epoch=acct.epoch and sh.traffic_class=pol.traffic_class and sh.created_at>now()-interval '30 days' order by sh.created_at desc limit 20) s),'[]'::jsonb) else '[]'::jsonb end);
 end if;
 if p_action in ('shadow_snapshot','shadow_get','shadow_commit') then
  if pol.traffic_class is null then return jsonb_build_object('ok',false,'code','TRAFFIC_CLASS_REQUIRED');end if;
  if coalesce(p_input->>'budget_minutes','') not in ('60','90','120') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  select * into acct from brain_reading_private.account where user_id=p_actor for update;
  if not found or acct.clearing is not null then return jsonb_build_object('ok',false,'code','CLEARING');end if;
  if coalesce(p_input->>'epoch','') !~ '^[1-9][0-9]{0,14}$' or (p_input->>'epoch')::bigint<>acct.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE');end if;
  if p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753' then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
  if acct.runtime_generation<>pol.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
  if p_action='shadow_snapshot' then return jsonb_build_object('ok',true,'state',acct.state,'write_revision',acct.write_revision,'generation',pol.generation,'artifact',pol.artifact,'sources',brain_reading_private.sources(p_actor),'as_of',clock_timestamp());end if;
  rid:=(p_input->>'request_id')::uuid;
  if rid is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  req:=jsonb_build_object('epoch',acct.epoch,'runtime_generation',pol.runtime_generation,'generation',p_input->'generation','budget_minutes',p_input->'budget_minutes','manifest_hash',pol.manifest_hash);
  select * into shadow from brain_reading_private.policy_shadow where user_id=p_actor and epoch=acct.epoch and id=rid;
  if found then
   if shadow.created_at<now()-interval '30 days' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
   if shadow.request is distinct from req then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
   return jsonb_build_object('ok',true,'replayed',true,'metrics',shadow.metrics,'id',rid);
  end if;
  if p_action='shadow_get' then return jsonb_build_object('ok',true,'metrics',null);end if;
  if (p_input->>'generation')::bigint is distinct from pol.generation or (p_input->>'write_revision')::bigint is distinct from acct.write_revision then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  if jsonb_typeof(p_input->'pins') is distinct from 'array' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  if jsonb_array_length(p_input->'pins')>100 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  for pin in select * from jsonb_array_elements(p_input->'pins') loop
   if brain_reading_private.source_authorized(p_actor,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT');end if;
  end loop;
  metrics:=p_input->'metrics';
  if jsonb_typeof(metrics) is distinct from 'object' or (select count(*) from jsonb_object_keys(metrics))<>9 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  for k in select jsonb_object_keys(metrics) loop
   if k not in ('baseline_count','candidate_count','overlap_count','position_changes','known_quality_count','baseline_ms','candidate_ms','model_calls','llm_cost_usd') or jsonb_typeof(metrics->k)<>'number' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   v:=(metrics->>k)::numeric;
   if v<0 or v<>trunc(v) or v>60000 or (k in ('model_calls','llm_cost_usd') and v<>0) or (k like '%count' or k='position_changes') and v>12 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  end loop;
  if (metrics->>'overlap_count')::numeric>least((metrics->>'baseline_count')::numeric,(metrics->>'candidate_count')::numeric) then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  delete from brain_reading_private.policy_shadow where user_id=p_actor and created_at<now()-interval '30 days';
  if (select count(*) from brain_reading_private.policy_shadow where user_id=p_actor and epoch=acct.epoch)>=200 then return jsonb_build_object('ok',false,'code','SHADOW_LIMIT');end if;
  insert into brain_reading_private.policy_shadow values(p_actor,acct.epoch,rid,req,metrics,pol.traffic_class,clock_timestamp());
  return jsonb_build_object('ok',true,'metrics',metrics,'id',rid,'replayed',false);
 end if;
 rid:=(p_input->>'request_id')::uuid;
 if rid is null or coalesce(p_input->>'reason','') not in ('owner_reviewed','baseline_recovery','owner_emergency') or coalesce(p_input->>'actor_kind','') not in ('control_bearer','owner_session') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_input->>'reason' is distinct from (case p_action when 'pause' then 'owner_emergency' when 'rollback' then 'baseline_recovery' else 'owner_reviewed' end) then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 rg:=pol.runtime_generation;
 req:=jsonb_build_object('action',p_action,'generation',p_input->'generation','runtime_generation',rg,'target',p_input->'target','manifest_hash',p_input->'manifest_hash','reason',p_input->'reason','actor_kind',p_input->'actor_kind');
 select * into rec from brain_reading_private.policy_operation where actor=p_actor and runtime_generation=rg and id=rid;
 if found then
  if rec.request is distinct from req then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
  return rec.receipt;
 end if;
 if p_action<>'pause' and (p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753') then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
 if p_action<>'pause' and (p_input->>'generation')::bigint is distinct from pol.generation then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
 target:=case when p_action='rollback' then pol.last_good when p_action='pause' then pol.artifact else p_input->>'target' end;
 if p_action<>'pause' and target not in ('a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02','3d291fe24f326b9919f94d491daad0ed7e95ea968c68a461ca88528811f793ae') then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 if target is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 update brain_reading_private.policy set artifact=target,generation=generation+1,enabled=case when p_action='pause' then false else enabled end where singleton;
 receipt:=jsonb_build_object('ok',true,'request_id',rid,'generation',pol.generation+1,'runtime_generation',rg,'active',target,'enabled',case when p_action='pause' then false else pol.enabled end);
 insert into brain_reading_private.policy_operation values(p_actor,rg,rid,req,receipt,clock_timestamp());
 return receipt;
end $function$;
CREATE OR REPLACE FUNCTION public.brain_learning_access(p_actor uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
declare pol brain_reading_private.policy; acct brain_reading_private.account;
 pl brain_reading_private.plan; pin jsonb; cfg boolean; stats jsonb; b jsonb; c jsonb;
 target text; decision text:='hold'; receipt jsonb; op brain_reading_private.policy_operation;
 baseline constant text:='a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02';
 candidate constant text:='3d291fe24f326b9919f94d491daad0ed7e95ea968c68a461ca88528811f793ae';
begin
 -- Status is a read-only hint, not authority. Mutations revalidate under locks.
 if p_action='status' then
  select * into pol from brain_reading_private.policy where singleton;
  select * into acct from brain_reading_private.account where user_id=p_actor;
  select enabled into cfg from brain_reading_private.learning_config where singleton;
  return jsonb_build_object('ok',true,'learning_recommendation',case when pol.operator_id=p_actor and acct.clearing is null and acct.runtime_generation=pol.runtime_generation then (
    select case when r.receipt->>'decision' in ('promote','rollback') and r.receipt->>'active'=pol.artifact
     then jsonb_build_object('decision',r.receipt->>'decision','from',r.receipt->>'active','target',r.receipt->>'recommended','request_id',r.id,'created_at',r.created_at) end
    from brain_reading_private.policy_operation r
    -- Same 30-day window as the evidence and hold pruning: a superseding hold is always newer, so a
    -- pruned hold can never revive an older recommendation.
    where r.actor=p_actor and r.runtime_generation=pol.runtime_generation and r.receipt->>'criteria_version'='explicit-outcomes/1' and r.receipt ? 'applied'
     and r.created_at>now()-interval '30 days'
    order by r.created_at desc limit 1) end,'learning_disabled_reason',(select disabled_reason from brain_reading_private.learning_config where singleton),'learning_enabled',coalesce(pol.operator_id=p_actor and acct.clearing is null and acct.runtime_generation=pol.runtime_generation and (p_input->>'runtime_generation')::bigint=pol.runtime_generation and cfg and pol.enabled and pol.traffic_class='personal' and acct.state#>>'{profile,personalization_enabled}'='true',false));
 end if;
 perform set_config('lock_timeout','5s',true);perform pg_advisory_xact_lock(18673921,4);
 select * into pol from brain_reading_private.policy where singleton for update;
 select * into acct from brain_reading_private.account where user_id=p_actor for update;
 select enabled into cfg from brain_reading_private.learning_config where singleton;
 if pol.operator_id is distinct from p_actor or acct.user_id is null or acct.clearing is not null then return jsonb_build_object('ok',false,'code','OPERATOR_REQUIRED');end if;
 if (p_input->>'runtime_generation')::bigint is distinct from pol.runtime_generation or acct.runtime_generation<>pol.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action='configure' then
  if jsonb_typeof(p_input->'enabled') is distinct from 'boolean' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  select * into op from brain_reading_private.policy_operation where actor=p_actor and runtime_generation=pol.runtime_generation and id=(p_input->>'request_id')::uuid;
  if op.id is not null then
   if op.request<>p_input then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
   return op.receipt;
  end if;
  if (p_input->>'generation')::bigint is distinct from pol.generation then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  update brain_reading_private.learning_config set enabled=(p_input->>'enabled')::boolean,disabled_reason=case when (p_input->>'enabled')::boolean then null else 'operator_disabled' end where singleton;
  update brain_reading_private.policy set generation=generation+1 where singleton;
  receipt:=jsonb_build_object('ok',true,'generation',pol.generation+1,'learning_enabled',(p_input->>'enabled')::boolean);
  insert into brain_reading_private.policy_operation(actor,runtime_generation,id,request,receipt,created_at) values(p_actor,pol.runtime_generation,(p_input->>'request_id')::uuid,p_input,receipt,now());
  return receipt;
 end if;
 if p_action='status' then return jsonb_build_object('ok',true,'learning_enabled',cfg and pol.enabled and pol.traffic_class='personal' and acct.state#>>'{profile,personalization_enabled}'='true');end if;
 if not cfg or pol.traffic_class is distinct from 'personal' or not pol.enabled or acct.state#>>'{profile,personalization_enabled}' is distinct from 'true' then return jsonb_build_object('ok',false,'code','LEARNING_DISABLED');end if;
 delete from brain_reading_private.exposure where user_id=p_actor and (epoch<acct.epoch or observed_at<now()-interval '30 days');
 if p_action='exposure' then
  if (p_input->>'epoch')::bigint is distinct from acct.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE');end if;
  select * into pl from brain_reading_private.plan where user_id=p_actor and epoch=acct.epoch and id=(p_input->>'plan_id')::uuid;
  if pl.id is null or pl.served_at<now()-interval '30 days' or pl.result->>'expired'='true' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  if not exists(select 1 from jsonb_array_elements(pl.result->'selected') x where x->>'body_hash'=p_input->>'body_hash') then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
  select x into pin from jsonb_array_elements(pl.pins) x where x->>'body_hash'=p_input->>'body_hash' limit 1;
  if pin is null or brain_reading_private.source_authorized(p_actor,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
  insert into brain_reading_private.exposure(user_id,epoch,plan_id,body_hash) values(p_actor,acct.epoch,pl.id,p_input->>'body_hash') on conflict do nothing;
  return jsonb_build_object('ok',true);
 end if;
 if p_action='evaluate' and (jsonb_typeof(p_input->'bundled_artifacts') is distinct from 'array' or not coalesce((p_input->'bundled_artifacts') ? baseline and (p_input->'bundled_artifacts') ? candidate,false)) then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 if p_action<>'evaluate' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 select * into op from brain_reading_private.policy_operation where actor=p_actor and runtime_generation=pol.runtime_generation and id=(p_input->>'request_id')::uuid;
 if op.id is not null then
  if op.request<>p_input then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
  return op.receipt;
 end if;
 if (p_input->>'generation')::bigint is distinct from pol.generation or p_input->>'manifest_hash' is distinct from pol.manifest_hash then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
 -- Unique content per policy. Current explicit feedback only; superseded/undone
 -- events do not count. Views and silence are never positive outcomes.
 with observations as (
  select distinct on (rp.result->>'policy_artifact',x.body_hash)
   rp.result->>'policy_artifact' artifact,x.body_hash,e.input->>'value' value
  from brain_reading_private.exposure x
  join brain_reading_private.plan rp on rp.user_id=x.user_id and rp.epoch=x.epoch and rp.id=x.plan_id
  left join brain_reading_private.event e on e.user_id=x.user_id and e.epoch=x.epoch
   and e.input->>'type'='article_value' and e.input->>'plan_id'=x.plan_id::text and e.input->>'target'=x.body_hash
   and e.created_at>=rp.served_at and e.created_at<=x.observed_at+interval '7 days'
   and acct.state#>>array['targets','["article_value","'||x.body_hash||'"]']=e.id::text
  where x.user_id=p_actor and x.epoch=acct.epoch and x.observed_at>now()-interval '30 days'
   and rp.result->>'expired' is distinct from 'true'
   and exists(select 1 from jsonb_array_elements(rp.pins) source_pin where source_pin->>'body_hash'=x.body_hash and brain_reading_private.source_authorized(p_actor,source_pin) is not null)
  order by rp.result->>'policy_artifact',x.body_hash,(e.input->>'value' is null),x.observed_at desc
 ), counts as (
  select artifact,count(*) exposures,count(*) filter(where value in ('useful','not_useful')) outcomes,count(*) filter(where value='useful') useful from observations group by artifact
 ) select coalesce(jsonb_object_agg(artifact,jsonb_build_object('exposures',exposures,'outcomes',outcomes,'useful',useful)),'{}'::jsonb) into stats from counts;
 b:=stats->baseline;c:=stats->candidate;
 if (b->>'exposures')::int>=30 and (c->>'exposures')::int>=30 and (b->>'outcomes')::int>=20 and (c->>'outcomes')::int>=20 then
  if pol.artifact=baseline and brain_reading_private.wilson((c->>'useful')::numeric,(c->>'outcomes')::numeric,-1.96)>brain_reading_private.wilson((b->>'useful')::numeric,(b->>'outcomes')::numeric,1.96) then decision:='promote';target:=candidate;
  elsif pol.artifact=candidate and brain_reading_private.wilson((c->>'useful')::numeric,(c->>'outcomes')::numeric,1.96)<brain_reading_private.wilson((b->>'useful')::numeric,(b->>'outcomes')::numeric,-1.96) then decision:='rollback';target:=baseline;
  end if;
 end if;
 -- Recommend only (knowledge loop item 9): the learner never writes the policy. The owner applies a
 -- recommendation through brain_policy_access activate/rollback, which check the bundle and record
 -- the owner's reason. The receipt is the durable record (non-hold receipts are never pruned).
 receipt:=jsonb_build_object('ok',true,'request_id',(p_input->>'request_id')::uuid,'decision',decision,'applied',false,'recommended',target,'stats',stats,'criteria_version','explicit-outcomes/1','generation',pol.generation,'active',pol.artifact,'causal_claim',false);
 insert into brain_reading_private.policy_operation(actor,runtime_generation,id,request,receipt,created_at) values(p_actor,pol.runtime_generation,(p_input->>'request_id')::uuid,p_input,receipt,now());
 return receipt;
end $function$;

DO $rb$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['brain_policy_access(uuid,text,jsonb)', 'brain_learning_access(uuid,text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
    PERFORM account_erase_private.wrap(('public.' || f)::regprocedure, 'user', NULL);
  END LOOP;
END $rb$;

-- ── implementations restored verbatim ───────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION brain_reading_private.reading_access_v1(p_user uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "TimeZone" TO 'UTC'
AS $function$
declare a brain_reading_private.account; pol brain_reading_private.policy; ev brain_reading_private.event; pl brain_reading_private.plan;
 src jsonb; pin jsonb; row jsonb; result jsonb; st jsonb; e bigint; v_id uuid; base bigint; cur bigint; eligible boolean; selected jsonb; remainder jsonb;
begin
 perform set_config('lock_timeout','5s',true);
 -- Caller/role must set statement_timeout before issuing this RPC.
 if p_user is null or coalesce(p_input->>'epoch','') !~ '^[1-9][0-9]{0,14}$' or coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' or jsonb_typeof(p_input)<>'object' or octet_length(p_input::text)>2000000 then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'READ_COMMITTED_REQUIRED'; end if;
 -- Serialize with canonical capture/remove lock order, then personal state.
 if p_action in ('restore','apply','commit','clear_begin','clear_finish') then perform 1 from public.knowledge_capture_account where user_id=p_user for update;end if;
 insert into brain_reading_private.account(user_id,state) values(p_user,brain_reading_private.empty_state(1)) on conflict do nothing;
 select * into a from brain_reading_private.account where user_id=p_user for update;
 select * into pol from brain_reading_private.policy where singleton for share;
 if p_action in ('event','apply','clear_begin','clear_finish') and coalesce(p_input->>'event_id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if (p_action='commit' or (p_action='load' and p_input->>'plan_id' is not null)) and coalesce(p_input->>'plan_id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_action='clear_begin' and coalesce(p_input->>'expected_revision','') !~ '^[0-9]{1,15}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 e:=(p_input->>'epoch')::bigint;
 -- Restore reconciliation is called only after checking the independent deletion ledger.
 if p_action='restore' then
  if e<a.epoch then return jsonb_build_object('ok',false,'code','LEDGER_BEHIND'); end if;
  if (p_input->>'runtime_generation')::bigint<a.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE'); end if;
  if (p_input->>'runtime_generation')::bigint>a.runtime_generation then
   delete from brain_reading_private.plan where user_id=p_user;
   update brain_reading_private.account set runtime_generation=(p_input->>'runtime_generation')::bigint,write_revision=write_revision+1 where user_id=p_user;
  end if;
  if e>a.epoch then
   delete from brain_reading_private.event where user_id=p_user;
   delete from brain_reading_private.plan where user_id=p_user;
   update brain_reading_private.account set epoch=e,write_revision=write_revision+1,clearing=null,state=brain_reading_private.empty_state(e) where user_id=p_user;
  end if;
  return jsonb_build_object('ok',true);
 end if;
 if (p_input->>'runtime_generation')::bigint is distinct from a.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE'); end if;
 if p_action='clear_begin' then
  if e<>a.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE'); end if;
  v_id:=(p_input->>'event_id')::uuid;
  if a.clearing is not null and a.clearing<>v_id then return jsonb_build_object('ok',false,'code','CLEARING'); end if;
  if a.clearing is null and (p_input->>'expected_revision')::bigint<>(a.state#>>'{profile,revision}')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT'); end if;
  update brain_reading_private.account set clearing=v_id where user_id=p_user;
  return jsonb_build_object('ok',true,'epoch',a.epoch+1);
 end if;
 if p_action='clear_finish' then
  if a.epoch=e and a.clearing is null then return jsonb_build_object('ok',true,'epoch',e); end if;
  if e<>a.epoch+1 or a.clearing is distinct from (p_input->>'event_id')::uuid then return jsonb_build_object('ok',false,'code','CLEAR_CONFLICT'); end if;
  delete from brain_reading_private.event where user_id=p_user;
  delete from brain_reading_private.plan where user_id=p_user;
  update brain_reading_private.account set epoch=e,write_revision=write_revision+1,clearing=null,state=brain_reading_private.empty_state(e) where user_id=p_user;
  return jsonb_build_object('ok',true,'epoch',e);
 end if;
 if a.clearing is not null and p_action='state' then return jsonb_build_object('ok',true,'runtime_generation',a.runtime_generation,'clearing',jsonb_build_object('event_id',a.clearing,'epoch',a.epoch,'expected_revision',(a.state#>>'{profile,revision}')::bigint)); end if;
 if a.clearing is not null then return jsonb_build_object('ok',false,'code','CLEARING'); end if;
 if e is distinct from a.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE'); end if;
 if not pol.enabled and p_action<>'state' then return jsonb_build_object('ok',false,'code','POLICY_DISABLED'); end if;
 if p_action='state' then return jsonb_build_object('ok',true,'state',a.state,'runtime_generation',a.runtime_generation,'write_revision',a.write_revision,'generation',pol.generation,'artifact',pol.artifact,'policy_enabled',pol.enabled); end if;
 if p_action='snapshot' then return jsonb_build_object('ok',true,'state',a.state,'runtime_generation',a.runtime_generation,'write_revision',a.write_revision,'generation',pol.generation,'artifact',pol.artifact,'sources',brain_reading_private.sources(p_user),'as_of',clock_timestamp()); end if;
 if p_action in ('event','apply') then
  v_id:=(p_input->>'event_id')::uuid;
  select * into ev from brain_reading_private.event where user_id=p_user and epoch=e and brain_reading_private.event.id=v_id;
  if found then
   if p_action='event' then return jsonb_build_object('ok',true,'record',ev.record,'input',ev.input); end if;
   if ev.input is distinct from p_input->'input' then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT'); end if;
   return jsonb_build_object('ok',true,'record',ev.record,'replayed',true);
  end if;
  if p_action='event' then return jsonb_build_object('ok',true,'record',null); end if;
  if a.write_revision is distinct from (p_input->>'write_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT'); end if;
  st:=p_input->'state';
  if (st#>>'{profile,epoch}')::bigint is distinct from e or octet_length(st::text)>1000000 then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  -- Article and undo actions must still refer to an authorized, unchanged plan member.
  pin:=p_input->'input';
  if coalesce(pin->>'type','') not in ('topic_set','question_set','source_block_set','personalization_set','article_completed','article_defer','article_value','undo')
   or lower(pin->>'event_id') is distinct from v_id::text or p_input#>'{record,event}' is distinct from pin then
   return jsonb_build_object('ok',false,'code','INVALID_INPUT');
  end if;
  if pin->>'type'='undo' then
   if coalesce(pin->>'target','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   select input into pin from brain_reading_private.event where user_id=p_user and epoch=e and id=(pin->>'target')::uuid;
   if not found or pin->>'type'='undo' or p_input#>'{record,undo_target}' is distinct from pin then return jsonb_build_object('ok',false,'code','UNDO_CONFLICT');end if;
  elsif nullif(p_input#>'{record,undo_target}','null'::jsonb) is not null then
   return jsonb_build_object('ok',false,'code','INVALID_INPUT');
  end if;
  if pin->>'type' like 'article_%' then
   select * into pl from brain_reading_private.plan where user_id=p_user and epoch=e and brain_reading_private.plan.id=(pin->>'plan_id')::uuid;
   if not found or (pl.result->>'expired'='true' or pl.served_at<clock_timestamp()-interval '30 days') then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE'); end if;
   eligible:=false;
   for row in select * from jsonb_array_elements(pl.pins) loop
    if row->>'body_hash'=pin->>'target' and exists(select 1 from jsonb_array_elements(pl.result->'selected') v where v->>'canonical_id'=row->>'canonical_id' and v->>'body_hash'=pin->>'target') and brain_reading_private.source_authorized(p_user,row) is not null then eligible:=true;exit;end if;
   end loop;
   if not eligible then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE'); end if;
  end if;
  insert into brain_reading_private.event values(p_user,e,v_id,p_input->'input',p_input->'record',clock_timestamp());
  update brain_reading_private.account set state=st,write_revision=write_revision+1,updated_at=clock_timestamp() where user_id=p_user;
  return jsonb_build_object('ok',true,'record',p_input->'record','replayed',false);
 end if;
 if p_action in ('load','commit') then
  v_id:=(p_input->>'plan_id')::uuid;
  if v_id is null then
   select * into pl from brain_reading_private.plan where user_id=p_user and epoch=e and served_at::date=current_date and profile_revision=(a.state#>>'{profile,revision}')::bigint and presentation_revision=(a.state#>>'{presentation,revision}')::bigint and generation=pol.generation and request->>'budget_minutes'=p_input->>'budget_minutes' and request->>'include_completed'=p_input->>'include_completed' order by served_at desc limit 1;
  else select * into pl from brain_reading_private.plan where user_id=p_user and epoch=e and brain_reading_private.plan.id=v_id;
  end if;
  if found then
   if p_action='commit' and pl.request is distinct from p_input->'request' then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT'); end if;
   if (pl.result->>'expired'='true' or pl.served_at<clock_timestamp()-interval '30 days') then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
   -- Reauthorize every read; no quotes, reasons, or title survive a revoked revision.
   selected:='[]';remainder:='[]';
   for row in select * from jsonb_array_elements(pl.result->'selected') loop
    select brain_reading_private.source_authorized(p_user,p) into pin from jsonb_array_elements(pl.pins) p where p->>'canonical_id'=row->>'canonical_id' and p->>'version_id'=row->>'version_id';
    if pin is not null then
     -- Store offsets only; reconstruct a small quote from the currently authorized source.
     row:=row||jsonb_build_object('matches',coalesce((select jsonb_agg(m||jsonb_build_object('quote',brain_reading_private.quote(m,pin))) from jsonb_array_elements(row->'matches') m where brain_reading_private.quote(m,pin) is not null),'[]'::jsonb));
     selected:=selected||jsonb_build_array(row||jsonb_build_object('saved_id',pin->'saved_id','title',pin->'title'));
    else remainder:=remainder||jsonb_build_array(jsonb_build_object('reason','SOURCE_UNAVAILABLE')); end if;
   end loop;
   return jsonb_build_object('ok',true,'plan', jsonb_build_object('scope',p_user,'request',pl.request,'as_of',pl.result->'as_of','policy_plan_hash',pl.result->'policy_plan_hash','coverage',pl.result->'coverage','selected',selected,'unavailable_count',jsonb_array_length(remainder),'plan_id',pl.id,'epoch',e),'replayed',true);
  end if;
  if p_action='load' then return jsonb_build_object('ok',true,'plan',null); end if;
  if a.write_revision is distinct from (p_input->>'write_revision')::bigint or pol.generation is distinct from (p_input->>'generation')::bigint or pol.artifact is distinct from p_input->>'artifact' then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT'); end if;
  if jsonb_typeof(p_input->'pins') is distinct from 'array' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  if jsonb_array_length(p_input->'pins')>100 or (select count(*) from (select distinct p->>'canonical_id',p->>'version_id' from jsonb_array_elements(p_input->'pins') p) d)<>jsonb_array_length(p_input->'pins') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  for pin in select * from jsonb_array_elements(p_input->'pins') loop
   if brain_reading_private.source_authorized(p_user,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT'); end if;
  end loop;
  st:=p_input->'state';result:=p_input->'result';
  if exists(select 1 from jsonb_array_elements(result->'selected') v where not exists(select 1 from jsonb_array_elements(p_input->'pins') p where p->>'canonical_id'=v->>'canonical_id' and p->>'version_id'=v->>'version_id' and p->>'body_hash'=v->>'body_hash' and p->>'title_hash'=v->>'title_hash')) then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT'); end if;
  if (st#>>'{profile,epoch}')::bigint is distinct from e or (st#>>'{presentation,revision}')::bigint<>(a.state#>>'{presentation,revision}')::bigint+1 or result->>'scope' is distinct from p_user::text or jsonb_array_length(result->'selected')>12 then return jsonb_build_object('ok',false,'code','INVALID_INPUT'); end if;
  update brain_reading_private.plan set result=jsonb_build_object('expired',true),pins='[]'::jsonb where user_id=p_user and served_at<clock_timestamp()-interval '30 days' and brain_reading_private.plan.result->>'expired' is distinct from 'true';
  insert into brain_reading_private.plan values(p_user,e,v_id,p_input->'request',result,p_input->'pins',(st#>>'{profile,revision}')::bigint,(st#>>'{presentation,revision}')::bigint,pol.generation,clock_timestamp());
  update brain_reading_private.account set state=st,write_revision=write_revision+1,updated_at=clock_timestamp() where user_id=p_user;
  return public.brain_reading_access(p_user,'load',jsonb_build_object('epoch',e,'plan_id',v_id,'runtime_generation',a.runtime_generation));
 end if;
 return jsonb_build_object('ok',false,'code','INVALID_ACTION');
end $function$;

CREATE OR REPLACE FUNCTION brain_reading_private.reading_access_v2(p_user uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
declare pol brain_reading_private.policy; response jsonb; e bigint;
begin
 -- All W4 reading/control transactions share one lock before legacy capture/account locks.
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 select * into pol from brain_reading_private.policy where singleton for update;
 if coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if (p_input->>'runtime_generation')::bigint<pol.runtime_generation or (p_action<>'restore' and (p_input->>'runtime_generation')::bigint<>pol.runtime_generation) then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action in ('snapshot','commit') and (p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753') then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
 if p_action='commit' and p_input#>>'{result,policy_artifact}' is distinct from pol.artifact then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 response:=brain_reading_private.reading_access_v1(p_user,p_action,p_input);
 if response->>'ok'='true' then
  if p_action='restore' and (p_input->>'runtime_generation')::bigint>pol.runtime_generation then
   update brain_reading_private.policy set enabled=false,generation=generation+1,runtime_generation=(p_input->>'runtime_generation')::bigint where singleton;
  end if;
  if p_action in ('clear_finish','restore') then
   select epoch into e from brain_reading_private.account where user_id=p_user;
   delete from brain_reading_private.policy_shadow where user_id=p_user and epoch<e;
  end if;
 end if;
 return response;
end $function$;

CREATE OR REPLACE FUNCTION brain_reading_private.reading_access_v3(p_user uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
declare response jsonb; row brain_reading_private.action_draft; pl brain_reading_private.plan;
 pin jsonb; src jsonb; result jsonb:='[]'; omitted integer:=0; e bigint; rev bigint;
begin
 if p_action not in ('actions_list','actions_save','actions_delete') then return brain_reading_private.reading_access_v2(p_user,p_action,p_input);end if;
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 -- Same ordering as reading/control: global policy lock, capture lock, account.
 perform 1 from brain_reading_private.policy where singleton for update;
 perform 1 from public.knowledge_capture_account where user_id=p_user for update;
 response:=brain_reading_private.reading_access_v2(p_user,'state',p_input);
 if response->>'ok' is distinct from 'true' then return response;end if;
 if response ? 'clearing' then return jsonb_build_object('ok',false,'code','CLEARING');end if;
 if response->>'policy_enabled' is distinct from 'true' then return jsonb_build_object('ok',false,'code','POLICY_DISABLED');end if;
 e:=(p_input->>'epoch')::bigint;
 if p_action='actions_list' then
  for row in select * from brain_reading_private.action_draft where user_id=p_user and epoch=e and status<>'deleted' order by updated_at desc,id loop
   src:=brain_reading_private.source_authorized(p_user,row.pin);
   if src is null then omitted:=omitted+1;result:=result||jsonb_build_array(jsonb_build_object('id',row.id,'revision',row.revision,'unavailable',true));continue;end if;
   result:=result||jsonb_build_array(jsonb_build_object('id',row.id,'revision',row.revision,'plan_id',row.plan_id,'canonical_id',row.pin->>'canonical_id','text',row.text,'status',row.status,'confirmation_required',row.confirmation_required,'accepted_at',row.accepted_at,'updated_at',row.updated_at,'saved_id',src->>'saved_id','title',src->>'title'));
  end loop;
  return jsonb_build_object('ok',true,'actions',result,'unavailable_count',omitted);
 end if;
 if p_action='actions_delete' then
  select * into row from brain_reading_private.action_draft where user_id=p_user and epoch=e and id=(p_input->>'action_id')::uuid;
  if row.id is null then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  if row.request_id=(p_input->>'request_id')::uuid and row.request=p_input then return jsonb_build_object('ok',true,'replayed',true);end if;
  if row.status='deleted' or row.revision is distinct from (p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  -- Minimal CAS tombstone prevents a stale create/delete request resurrecting text.
  update brain_reading_private.action_draft set status='deleted',text='',pin='{}',accepted_at=null,confirmation_required=false,revision=revision+1,request_id=(p_input->>'request_id')::uuid,request=p_input,updated_at=clock_timestamp() where user_id=p_user and epoch=e and id=row.id;
  return jsonb_build_object('ok',true,'replayed',false);
 end if;
 if jsonb_typeof(p_input->'text') is distinct from 'string' or length(btrim(p_input->>'text'))=0 or length(p_input->>'text')>2000
  or coalesce(p_input->>'status','') not in ('draft','accepted','dismissed') or coalesce(p_input->>'expected_revision','') !~ '^[0-9]{1,15}$'
  or coalesce(p_input->>'action_id','') !~ '^[0-9a-fA-F-]{36}$' or coalesce(p_input->>'request_id','') !~ '^[0-9a-fA-F-]{36}$'
  or coalesce(p_input->>'plan_id','') !~ '^[0-9a-fA-F-]{36}$' or coalesce(p_input->>'canonical_id','') !~ '^[0-9a-fA-F-]{36}$'
 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 select * into row from brain_reading_private.action_draft where user_id=p_user and epoch=e and id=(p_input->>'action_id')::uuid;
 if row.id is not null then
  if row.status='deleted' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  pin:=row.pin;
  if row.plan_id is distinct from (p_input->>'plan_id')::uuid or pin->>'canonical_id' is distinct from p_input->>'canonical_id' then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT');end if;
 else
  if p_input->>'status'<>'draft' or (p_input->>'expected_revision')::bigint<>0 then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  if (select count(*) from brain_reading_private.action_draft where user_id=p_user and epoch=e and status<>'deleted')>=100 then return jsonb_build_object('ok',false,'code','STATE_LIMIT');end if;
  select * into pl from brain_reading_private.plan where user_id=p_user and epoch=e and id=(p_input->>'plan_id')::uuid;
  if pl.id is null or pl.served_at<clock_timestamp()-interval '30 days' or pl.result->>'expired'='true' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  select p into pin from jsonb_array_elements(pl.pins) p where p->>'canonical_id'=p_input->>'canonical_id'
   and exists(select 1 from jsonb_array_elements(pl.result->'selected') s where s->>'canonical_id'=p->>'canonical_id' and s->>'version_id'=p->>'version_id');
 end if;
 if pin is null or brain_reading_private.source_authorized(p_user,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
 if row.id is not null and row.request_id=(p_input->>'request_id')::uuid then
  if row.request<>p_input then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
  return jsonb_build_object('ok',true,'revision',row.revision,'replayed',true);
 end if;
 if coalesce(row.revision,0)<>(p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
 if p_input->>'status'='accepted' and row.text is distinct from p_input->>'text' then return jsonb_build_object('ok',false,'code','ACTION_REOPEN_REQUIRED');end if;
 -- Accepted wording is immutable until explicitly returned to draft.
 if row.status='accepted' and (p_input->>'status')<>'draft' and row.text is distinct from p_input->>'text' then return jsonb_build_object('ok',false,'code','ACTION_REOPEN_REQUIRED');end if;
 if row.status='dismissed' and p_input->>'status'='accepted' then return jsonb_build_object('ok',false,'code','ACTION_REOPEN_REQUIRED');end if;
 rev:=coalesce(row.revision,0)+1;
 insert into brain_reading_private.action_draft values(p_user,e,(p_input->>'action_id')::uuid,rev,(p_input->>'plan_id')::uuid,pin,p_input->>'text',p_input->>'status',false,case when p_input->>'status'='accepted' then coalesce(row.accepted_at,clock_timestamp()) end,clock_timestamp(),(p_input->>'request_id')::uuid,p_input)
 on conflict(user_id,epoch,id) do update set revision=excluded.revision,text=excluded.text,status=excluded.status,accepted_at=excluded.accepted_at,confirmation_required=false,updated_at=excluded.updated_at,request_id=excluded.request_id,request=excluded.request;
 return jsonb_build_object('ok',true,'revision',rev,'replayed',false);
end $function$;

CREATE OR REPLACE FUNCTION account_erase_inner.brain_daily_access(p_user uuid, p_action text, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "TimeZone" TO 'UTC'
AS $function$
declare st jsonb; loaded jsonb; v_pin jsonb; run brain_reading_private.daily_run; act brain_reading_private.reading_action;
 draft brain_reading_private.action_draft; rec brain_reading_private.action_receipt; e bigint; rg bigint; req uuid; items jsonb; today date:=current_date;
begin
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 if p_user is null or jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>16384
 or coalesce(p_input->>'epoch','')!~'^[1-9][0-9]{0,14}$' or coalesce(p_input->>'runtime_generation','')!~'^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 e:=(p_input->>'epoch')::bigint;rg:=(p_input->>'runtime_generation')::bigint;
 perform 1 from brain_reading_private.policy where singleton for update;
 perform 1 from public.knowledge_capture_account where user_id=p_user for update;
 st:=public.brain_reading_access(p_user,'state',p_input);
 if st->>'ok' is distinct from 'true' then return st;end if;
 if st->'clearing' is not null then return jsonb_build_object('ok',false,'code','CLEARING');end if;
 if (st#>>'{state,profile,epoch}')::bigint is distinct from e then return jsonb_build_object('ok',false,'code','EPOCH_STALE');end if;
 if (st->>'runtime_generation')::bigint is distinct from rg then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if st->>'policy_enabled' is distinct from 'true' then return jsonb_build_object('ok',false,'code','POLICY_DISABLED');end if;
 if p_action in ('daily_start','daily_finish') then
  if coalesce(p_input->>'attempt','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  select * into run from brain_reading_private.daily_run where user_id=p_user and epoch=e and runtime_generation=rg and ((p_action='daily_start' and day=today) or (p_action='daily_finish' and attempt=(p_input->>'attempt')::uuid)) for update;
  if p_action='daily_start' then
   if found and (run.status='ready' or (run.status='running' and run.started_at>now()-interval '2 minutes')) then
    return jsonb_build_object('ok',true,'run',to_jsonb(run)-'user_id','claimed',false);
   end if;
   delete from brain_reading_private.daily_run where user_id=p_user and day<today-30;
   insert into brain_reading_private.daily_run(user_id,epoch,runtime_generation,day,plan_id,attempt,status)
    values(p_user,e,rg,today,gen_random_uuid(),(p_input->>'attempt')::uuid,'running')
    on conflict(user_id,epoch,runtime_generation,day) do update set attempt=excluded.attempt,status='running',error_code=null,started_at=now(),updated_at=now()
    returning * into run;
  else
   if coalesce(p_input->>'plan_id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   if run.user_id is null or run.attempt is distinct from (p_input->>'attempt')::uuid or run.plan_id is distinct from (p_input->>'plan_id')::uuid then return jsonb_build_object('ok',false,'code','DAILY_STALE');end if;
   if p_input->>'status' not in ('ready','failed') or p_input->>'status' is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   if p_input->>'status'='ready' then
    loaded:=public.brain_reading_access(p_user,'load',p_input);
    if loaded->>'ok' is distinct from 'true' or loaded->'plan' is null or loaded->'plan'='null'::jsonb then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
   end if;
   update brain_reading_private.daily_run set status=p_input->>'status',error_code=case when p_input->>'status'='failed' then case when p_input->>'error_code' in ('POLICY_TIMEOUT','SOURCE_CONFLICT','REVISION_CONFLICT','POLICY_DISABLED','LEDGER_UNAVAILABLE') then p_input->>'error_code' else 'READING_UNAVAILABLE' end else null end,updated_at=now()
    where user_id=p_user and epoch=e and runtime_generation=rg and day=run.day returning * into run;
  end if;
  return jsonb_build_object('ok',true,'run',to_jsonb(run)-'user_id','claimed',p_action='daily_start');
 end if;
 if p_action in ('action_create','action_complete') then
  if coalesce(p_input->>'request_id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  req:=(p_input->>'request_id')::uuid;
  select * into rec from brain_reading_private.action_receipt where user_id=p_user and epoch=e and runtime_generation=rg and request_id=req;
  if found then
   if rec.request is distinct from (p_input||jsonb_build_object('action',p_action)) then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
   if not exists(select 1 from brain_reading_private.reading_action where user_id=p_user and epoch=e and id=rec.action_id and not suspended) then return jsonb_build_object('ok',false,'code','ACTION_GONE');end if;
   return jsonb_build_object('ok',true,'action_id',rec.action_id,'replayed',true);
  end if;
  if (select count(*) from brain_reading_private.action_receipt where user_id=p_user)>=5000 then return jsonb_build_object('ok',false,'code','STATE_LIMIT');end if;
  if p_action='action_create' then
   if p_input->'confirmed' is distinct from 'true'::jsonb or coalesce(p_input->>'draft_id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' or coalesce(p_input->>'expected_revision','')!~'^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   select * into draft from brain_reading_private.action_draft where user_id=p_user and epoch=e and id=(p_input->>'draft_id')::uuid;
   if not found or draft.status<>'accepted' or draft.confirmation_required then return jsonb_build_object('ok',false,'code','ACTION_CONFIRMATION_REQUIRED');end if;
   if draft.revision<>(p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
   v_pin:=draft.pin;
   if brain_reading_private.source_authorized(p_user,v_pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
   select * into act from brain_reading_private.reading_action where user_id=p_user and epoch=e and draft_id=draft.id;
   if not found then
    insert into brain_reading_private.reading_action(user_id,epoch,draft_id,pin,plan_id,title) values(p_user,e,draft.id,v_pin,draft.plan_id,draft.text) returning * into act;
   elsif act.suspended then
    update brain_reading_private.reading_action set suspended=false,revision=revision+1 where user_id=p_user and epoch=e and id=act.id returning * into act;
   end if;
  else
   if coalesce(p_input->>'action_id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' or coalesce(p_input->>'expected_revision','')!~'^[0-9]{1,15}$' or jsonb_typeof(p_input->'result') is distinct from 'string' or length(btrim(p_input->>'result')) not between 1 and 2000 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   select * into act from brain_reading_private.reading_action where user_id=p_user and epoch=e and id=(p_input->>'action_id')::uuid for update;
   if not found then return jsonb_build_object('ok',false,'code','ACTION_GONE');end if;
   if act.suspended then return jsonb_build_object('ok',false,'code','ACTION_CONFIRMATION_REQUIRED');end if;
   if act.revision<>(p_input->>'expected_revision')::bigint then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
   if brain_reading_private.source_authorized(p_user,act.pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
   update brain_reading_private.reading_action set task_status='done',result=btrim(p_input->>'result'),revision=revision+1,completed_at=now() where user_id=p_user and epoch=e and id=act.id returning * into act;
  end if;
  insert into brain_reading_private.action_receipt values(p_user,e,rg,req,p_input||jsonb_build_object('action',p_action),act.id);
  return jsonb_build_object('ok',true,'action_id',act.id);
 end if;
 if p_action='loop_state' then
  select * into run from brain_reading_private.daily_run where user_id=p_user and epoch=e and runtime_generation=rg and day=today;
  select coalesce(jsonb_agg(case when a.suspended then jsonb_build_object('id',a.id,'draft_id',a.draft_id,'suspended',true) when src.v is null then jsonb_build_object('id',a.id,'draft_id',a.draft_id,'unavailable',true) else jsonb_build_object('id',a.id,'draft_id',a.draft_id,'title',a.title,'result',a.result,'revision',a.revision,'completed_at',a.completed_at,'task_status',a.task_status,'saved_id',src.v->>'saved_id','read',coalesce(st#>'{state,presentation,completed_hashes}','[]'::jsonb) ? (a.pin->>'body_hash'),'value',st#>array['state','values',a.pin->>'body_hash','value']) end order by a.created_at desc),'[]'::jsonb) into items
  from brain_reading_private.reading_action a
  left join lateral(select brain_reading_private.source_authorized(p_user,a.pin) v) src on true where a.user_id=p_user and a.epoch=e;
  return jsonb_build_object('ok',true,'run',case when run.user_id is null then null else to_jsonb(run)-'user_id' end,'actions',items);
 end if;
 return jsonb_build_object('ok',false,'code','INVALID_INPUT');
end $function$;

CREATE OR REPLACE FUNCTION brain_reading_private.purge_learning()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
begin
 if new.epoch<>old.epoch or new.runtime_generation<>old.runtime_generation then
  delete from brain_reading_private.exposure where user_id=new.user_id;
  delete from brain_reading_private.policy_operation where actor=new.user_id and receipt->>'criteria_version'='explicit-outcomes/1';
  -- Erasure wins over personal learning audit retention. Reset the operator's
  -- policy so no unexplained learned state survives the erased evidence.
  if exists(select 1 from brain_reading_private.policy where singleton and operator_id=new.user_id) then
   update brain_reading_private.policy set artifact=last_good,generation=generation+1 where singleton;
   update brain_reading_private.learning_config set enabled=false,disabled_reason='owner_epoch_reset';
  end if;
 end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION account_erase_inner.brain_daily_health(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    DECLARE
      last_day date; last_at timestamptz; last_status text; recent bigint; policy_on boolean; is_clearing boolean;
    BEGIN
      IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023'; END IF;
      -- Latest attempt across epochs and runtime generations: the newest row wins, whatever its status.
      SELECT r.day, r.updated_at, r.status INTO last_day, last_at, last_status
        FROM brain_reading_private.daily_run r
       WHERE r.user_id = p_user
       ORDER BY r.updated_at DESC, r.day DESC
       LIMIT 1;
      SELECT count(*) INTO recent FROM brain_reading_private.daily_run r
       WHERE r.user_id = p_user AND r.updated_at >= clock_timestamp() - interval '7 days';
      -- The scheduler skips a paused policy or a clearing account; neither is an outage.
      SELECT p.enabled INTO policy_on FROM brain_reading_private.policy p LIMIT 1;
      SELECT (a.clearing IS NOT NULL) INTO is_clearing FROM brain_reading_private.account a WHERE a.user_id = p_user;
      RETURN jsonb_build_object('last_run_day', last_day, 'last_run_at', last_at, 'last_status', last_status,
        'runs_7d', recent, 'policy_enabled', coalesce(policy_on, false), 'clearing', coalesce(is_clearing, false),
        'checked_at', clock_timestamp());
    END $function$;


-- ── invite trigger without the tenant init ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.handle_new_user_invite()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text := lower(btrim(coalesce(NEW.email, '')));
  v_inv public.user_invite;
BEGIN
  IF v_email = '' THEN RETURN NEW; END IF;
  UPDATE public.user_invite SET linked_user_id = NEW.id WHERE email = v_email AND linked_user_id IS NULL;
  SELECT * INTO v_inv FROM public.user_invite i
   WHERE i.email = v_email AND i.status = 'pending' AND i.expires_at > now()
   ORDER BY i.invited_at DESC LIMIT 1
   FOR UPDATE;
  IF v_inv.id IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_inv.grants) e WHERE jsonb_typeof(e) <> 'string') THEN
    RAISE EXCEPTION 'INVITE_GRANTS_INVALID' USING errcode = '22023';
  END IF;
  -- No exception handler on purpose: any failure here aborts the auth.users insert.
  INSERT INTO public.feature_grant (user_id, feature, granted_by)
    SELECT DISTINCT NEW.id, g.f, v_inv.invited_by FROM jsonb_array_elements_text(v_inv.grants) AS g(f)
    ON CONFLICT (user_id, feature) DO NOTHING;
  -- §9 owner decision (2026-10-09): the second user's caps, in micro-CNY. Admin changes later survive.
  INSERT INTO public.user_spend_limit (user_id, meter, "window", limit_micro_cny) VALUES
    (NEW.id, 'llm_text', 'day', 2000000),
    (NEW.id, 'embedding', 'day', 1000000),
    (NEW.id, 'brain_analysis', 'total', 50000000)
    ON CONFLICT (user_id, meter) DO NOTHING;
  UPDATE public.user_invite SET status = 'created', user_created_at = now(), created_user_id = NEW.id WHERE id = v_inv.id;
  INSERT INTO public.audit_log (user_id, event, payload)
    VALUES (NEW.id, 'invite.user_created', jsonb_build_object('invite_id', v_inv.id, 'grants', v_inv.grants));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.handle_new_user_invite() FROM PUBLIC, anon, authenticated, service_role;

-- ── helpers and capabilities ────────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS brain_reading_private.ensure_tenant(uuid);
DROP FUNCTION IF EXISTS brain_reading_private.tenant_init(uuid);
DROP FUNCTION IF EXISTS brain_reading_private.audit_policy(jsonb, uuid, text, uuid);
DROP FUNCTION IF EXISTS brain_reading_private.authorize(uuid, uuid, text);
DROP FUNCTION IF EXISTS brain_reading_private.actor_kind(uuid);
DROP FUNCTION IF EXISTS brain_reading_private.brain_principal_can(uuid, text, uuid);
ALTER TABLE public.service_principal DROP CONSTRAINT IF EXISTS service_principal_capabilities_check;
ALTER TABLE public.service_principal DROP COLUMN IF EXISTS capabilities;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT w.public_fn FROM account_erase_private.wrapped w LOOP
    IF NOT account_erase_private.wrapped_pair_ok(r.public_fn) THEN RAISE EXCEPTION 'BRAIN_TENANCY_ROLLBACK_WRAPPED_PAIR_INVALID %', r.public_fn; END IF;
  END LOOP;
END $post$;
COMMIT;
