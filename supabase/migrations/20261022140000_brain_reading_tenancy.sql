-- Second-user Phase 3, P3-e: Brain reading loop + policy multi-tenancy
-- (docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md §6, upper design 2026-10-09 §7 / §9.4).
--   * brain_reading_private.policy / learning_config: the singleton row becomes one row per user
--     (user_id primary key). The existing row is carried over to the owner unchanged; operator_id is retired.
--   * brain_reading_private.policy_operation: actor model. actor_user (auth.users) xor actor_principal
--     (service_principal), actor_kind generated, user_id = the TARGET tenant; primary key
--     (user_id, runtime_generation, id) plus the unique (actor, user, generation, id) index of the spec.
--   * public.service_principal.capabilities text[] ('policy_control', 'evaluate') and
--     brain_reading_private.brain_principal_can(p_actor, p_cap, p_user): principal not revoked, kind scheduler,
--     capability held, p_user in tenant_scope.users.
--   * brain_policy_access / brain_learning_access gain p_user (the target tenant); p_actor is resolved by the
--     SERVER (session user or service principal id) and authorized by brain_reading_private.authorize against
--     the §6 matrix: admin is independent of actor = user; self-service rows; scheduler by capability. Admin
--     operations on other tenants (and every admin mutation) write audit_log. The old (p_actor, p_action,
--     p_input) overloads are dropped together with their deletion-hold wrappers (§3.4).
--   * brain_tenant_init(p_user): idempotent policy + learning_config defaults (enabled = false). Called by the
--     invite trigger when brain_reading is granted, back-filled here for every current brain_reading holder, and
--     lazily by the access RPCs for an existing account that has no row yet.
--   * reading_access v1/v2/v3, brain_daily_access, purge_learning, brain_daily_health: every
--     `policy where singleton` lock / read is now `where user_id = p_user`.
--   * deletion registry: policy_operation is erased by its target user_id; policy and learning_config become
--     plan relations (the global-policy exclusion is removed).
-- Idempotent (safe to apply twice). Rollback: supabase/rollbacks/20261022140000_brain_reading_tenancy.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pre$
BEGIN
  IF to_regprocedure('account_erase_private.wrap(regprocedure,text,regclass)') IS NULL
     OR to_regclass('public.service_principal') IS NULL
     OR to_regclass('brain_reading_private.policy_operation') IS NULL
     OR to_regprocedure('public.handle_new_user_invite()') IS NULL
     OR to_regprocedure('public.brain_daily_health(uuid)') IS NULL THEN
    RAISE EXCEPTION 'BRAIN_TENANCY_PREREQUISITES_MISSING: apply the P0-a, P6-a, invite and daily-health migrations first';
  END IF;
END $pre$;

-- ── service principal capabilities ──────────────────────────────────────────────────────────────
ALTER TABLE public.service_principal ADD COLUMN IF NOT EXISTS capabilities text[] NOT NULL DEFAULT '{}';
DO $cap$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.service_principal'::regclass AND conname = 'service_principal_capabilities_check') THEN
    ALTER TABLE public.service_principal ADD CONSTRAINT service_principal_capabilities_check
      CHECK (capabilities <@ ARRAY['policy_control', 'evaluate']::text[]);
  END IF;
END $cap$;

-- ── policy / learning_config: singleton -> one row per user ─────────────────────────────────────
DO $conv$
DECLARE
  v_owner constant uuid := '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
  v_user uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'brain_reading_private' AND table_name = 'policy' AND column_name = 'singleton') THEN
    ALTER TABLE brain_reading_private.policy ADD COLUMN user_id uuid;
    ALTER TABLE brain_reading_private.learning_config ADD COLUMN user_id uuid;
    -- The existing row belongs to the owner; a database without the owner account (harness) falls back to the
    -- enrolled operator, and with neither there is no tenant yet (rows are created by brain_tenant_init).
    SELECT coalesce((SELECT a.id FROM auth.users a WHERE a.id = v_owner),
                    (SELECT p.operator_id FROM brain_reading_private.policy p WHERE p.operator_id IS NOT NULL LIMIT 1))
      INTO v_user;
    IF v_user IS NULL THEN
      DELETE FROM brain_reading_private.policy;
      DELETE FROM brain_reading_private.learning_config;
    ELSE
      UPDATE brain_reading_private.policy SET user_id = v_user;
      UPDATE brain_reading_private.learning_config SET user_id = v_user;
    END IF;
    ALTER TABLE brain_reading_private.policy DROP COLUMN singleton;       -- drops policy_pkey and the singleton check
    ALTER TABLE brain_reading_private.policy DROP COLUMN operator_id;
    ALTER TABLE brain_reading_private.policy ALTER COLUMN user_id SET NOT NULL;
    ALTER TABLE brain_reading_private.policy ADD PRIMARY KEY (user_id);
    ALTER TABLE brain_reading_private.policy ADD CONSTRAINT policy_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
    ALTER TABLE brain_reading_private.learning_config DROP COLUMN singleton;
    ALTER TABLE brain_reading_private.learning_config ALTER COLUMN user_id SET NOT NULL;
    ALTER TABLE brain_reading_private.learning_config ADD PRIMARY KEY (user_id);
    ALTER TABLE brain_reading_private.learning_config ADD CONSTRAINT learning_config_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;
END $conv$;

-- ── policy_operation: actor model + target tenant ───────────────────────────────────────────────
DO $op$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'brain_reading_private' AND table_name = 'policy_operation' AND column_name = 'actor') THEN
    ALTER TABLE brain_reading_private.policy_operation ADD COLUMN actor_user uuid REFERENCES auth.users(id) ON DELETE CASCADE;
    ALTER TABLE brain_reading_private.policy_operation ADD COLUMN actor_principal uuid REFERENCES public.service_principal(id) ON DELETE CASCADE;
    ALTER TABLE brain_reading_private.policy_operation ADD COLUMN user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;
    UPDATE brain_reading_private.policy_operation SET actor_user = actor, user_id = actor;   -- every old operation was the operator acting on itself
    ALTER TABLE brain_reading_private.policy_operation DROP COLUMN actor;                    -- drops the old primary key
    ALTER TABLE brain_reading_private.policy_operation ALTER COLUMN user_id SET NOT NULL;
    ALTER TABLE brain_reading_private.policy_operation ADD CONSTRAINT policy_operation_one_actor CHECK (num_nonnulls(actor_user, actor_principal) = 1);
    ALTER TABLE brain_reading_private.policy_operation ADD COLUMN actor_kind text GENERATED ALWAYS AS (CASE WHEN actor_user IS NOT NULL THEN 'user' ELSE 'service' END) STORED;
    ALTER TABLE brain_reading_private.policy_operation ADD PRIMARY KEY (user_id, runtime_generation, id);
  END IF;
END $op$;
CREATE UNIQUE INDEX IF NOT EXISTS policy_operation_actor_target_id
  ON brain_reading_private.policy_operation ((coalesce(actor_user, actor_principal)), user_id, runtime_generation, id);
CREATE INDEX IF NOT EXISTS policy_operation_actor_user ON brain_reading_private.policy_operation (actor_user) WHERE actor_user IS NOT NULL;

-- ── helpers (brain_reading_private: not exposed, no API grants) ────────────────────────────────
CREATE OR REPLACE FUNCTION brain_reading_private.brain_principal_can(p_actor uuid, p_cap text, p_user uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $f$
  SELECT p_actor IS NOT NULL AND p_cap IS NOT NULL AND p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.service_principal s
     WHERE s.id = p_actor AND s.kind = 'scheduler' AND s.revoked_at IS NULL
       AND p_cap = ANY (s.capabilities)
       AND jsonb_typeof(s.tenant_scope -> 'users') = 'array' AND (s.tenant_scope -> 'users') ? p_user::text)
$f$;

-- The caller identity the SERVER resolved: an auth user, else a service principal, else nothing.
CREATE OR REPLACE FUNCTION brain_reading_private.actor_kind(p_actor uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $f$
  SELECT CASE WHEN p_actor IS NULL THEN NULL
              WHEN EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_actor) THEN 'user'
              WHEN EXISTS (SELECT 1 FROM public.service_principal s WHERE s.id = p_actor) THEN 'service' END
$f$;

-- The §6 authorization matrix. p_op: view | pause | activate | shadow | configure | evaluate | exposure | status_min.
--   user, self (actor = target, not admin): view, pause, exposure
--   user, admin (any target, including itself; independent of actor = target): every row, audited when it
--     mutates or reads another tenant
--   service (scheduler principal): pause with policy_control; evaluate and status_min with evaluate; target
--     must be in tenant_scope.users. Nothing else.
-- Returns {ok, kind, admin, self, audit, actor_user, actor_principal} or {ok:false, code:'FORBIDDEN'}.
CREATE OR REPLACE FUNCTION brain_reading_private.authorize(p_actor uuid, p_user uuid, p_op text)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $f$
DECLARE
  k text := brain_reading_private.actor_kind(p_actor);
  adm boolean := false; self boolean; allowed boolean := false; audit boolean := false;
BEGIN
  IF k IS NULL OR p_user IS NULL OR p_op IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  END IF;
  self := p_actor = p_user;
  IF k = 'user' THEN
    adm := EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_actor AND p.role = 'admin');
    CASE p_op
      WHEN 'view' THEN allowed := self OR adm; audit := adm AND NOT self;
      WHEN 'pause' THEN allowed := self OR adm; audit := adm;
      WHEN 'activate', 'shadow', 'configure' THEN allowed := adm; audit := adm;
      WHEN 'evaluate' THEN allowed := adm; audit := adm AND NOT self;
      WHEN 'exposure' THEN allowed := self;
      ELSE allowed := false;
    END CASE;
  ELSE
    CASE p_op
      WHEN 'pause' THEN allowed := brain_reading_private.brain_principal_can(p_actor, 'policy_control', p_user); audit := true;
      WHEN 'evaluate', 'status_min' THEN allowed := brain_reading_private.brain_principal_can(p_actor, 'evaluate', p_user);
      ELSE allowed := false;
    END CASE;
  END IF;
  IF NOT allowed THEN RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN'); END IF;
  RETURN jsonb_build_object('ok', true, 'kind', k, 'admin', adm, 'self', self, 'audit', audit,
    'actor_user', CASE WHEN k = 'user' THEN p_actor END, 'actor_principal', CASE WHEN k = 'service' THEN p_actor END);
END $f$;

-- Audit row for an operator / scheduler action. audit_log.user_id is the acting admin, or the target tenant
-- for a service principal (there is no auth user to attribute it to). payload.user_id is the target, which
-- account erasure redacts.
CREATE OR REPLACE FUNCTION brain_reading_private.audit_policy(p_auth jsonb, p_user uuid, p_action text, p_request uuid)
 RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $f$
BEGIN
  IF coalesce((p_auth ->> 'audit')::boolean, false) THEN
    INSERT INTO public.audit_log (user_id, event, payload)
    VALUES (coalesce((p_auth ->> 'actor_user')::uuid, p_user), 'brain.policy.' || p_action,
            jsonb_build_object('user_id', p_user, 'actor_kind', p_auth ->> 'kind', 'actor_principal', p_auth ->> 'actor_principal', 'request_id', p_request));
  END IF;
END $f$;

-- Idempotent tenant defaults. Never enables anything: policy.enabled = false, learning off.
CREATE OR REPLACE FUNCTION brain_reading_private.tenant_init(p_user uuid)
 RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $f$
DECLARE made_policy integer; made_config integer;
BEGIN
  IF p_user IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  INSERT INTO brain_reading_private.policy (user_id, artifact, enabled)
    VALUES (p_user, 'a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02', false)
    ON CONFLICT (user_id) DO NOTHING;
  GET DIAGNOSTICS made_policy = ROW_COUNT;
  INSERT INTO brain_reading_private.learning_config (user_id, enabled, disabled_reason)
    VALUES (p_user, false, 'default_off')
    ON CONFLICT (user_id) DO NOTHING;
  GET DIAGNOSTICS made_config = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'created', made_policy + made_config > 0);
END $f$;

CREATE OR REPLACE FUNCTION brain_reading_private.ensure_tenant(p_user uuid)
 RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $f$
BEGIN
  IF p_user IS NOT NULL AND (NOT EXISTS (SELECT 1 FROM brain_reading_private.policy WHERE user_id = p_user)
                          OR NOT EXISTS (SELECT 1 FROM brain_reading_private.learning_config WHERE user_id = p_user)) THEN
    PERFORM brain_reading_private.tenant_init(p_user);
  END IF;
END $f$;

REVOKE ALL ON FUNCTION brain_reading_private.brain_principal_can(uuid, text, uuid), brain_reading_private.actor_kind(uuid),
  brain_reading_private.authorize(uuid, uuid, text), brain_reading_private.audit_policy(jsonb, uuid, text, uuid),
  brain_reading_private.tenant_init(uuid), brain_reading_private.ensure_tenant(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── reading / daily implementations: every singleton lock and read is per target user ─────────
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
 select * into pol from brain_reading_private.policy where user_id=p_user for share;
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
 -- An existing account without policy rows (granted brain_reading after the migration) gets its defaults here.
 perform brain_reading_private.ensure_tenant(p_user);
 select * into pol from brain_reading_private.policy where user_id=p_user for update;
 if pol.user_id is null then return jsonb_build_object('ok',false,'code','NOT_ENROLLED');end if;
 if coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if (p_input->>'runtime_generation')::bigint<pol.runtime_generation or (p_action<>'restore' and (p_input->>'runtime_generation')::bigint<>pol.runtime_generation) then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action in ('snapshot','commit') and (p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753') then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
 if p_action='commit' and p_input#>>'{result,policy_artifact}' is distinct from pol.artifact then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 response:=brain_reading_private.reading_access_v1(p_user,p_action,p_input);
 if response->>'ok'='true' then
  if p_action='restore' and (p_input->>'runtime_generation')::bigint>pol.runtime_generation then
   update brain_reading_private.policy set enabled=false,generation=generation+1,runtime_generation=(p_input->>'runtime_generation')::bigint where user_id=p_user;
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
 perform 1 from brain_reading_private.policy where user_id=p_user for update;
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
 perform 1 from brain_reading_private.policy where user_id=p_user for update;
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


-- An epoch / runtime-generation reset erases the learning evidence of THAT user and resets that user's policy.
CREATE OR REPLACE FUNCTION brain_reading_private.purge_learning()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
begin
 if new.epoch<>old.epoch or new.runtime_generation<>old.runtime_generation then
  delete from brain_reading_private.exposure where user_id=new.user_id;
  delete from brain_reading_private.policy_operation where user_id=new.user_id and receipt->>'criteria_version'='explicit-outcomes/1';
  -- Erasure wins over personal learning audit retention. Reset the user's policy so no unexplained learned
  -- state survives the erased evidence.
  if exists(select 1 from brain_reading_private.policy where user_id=new.user_id) then
   update brain_reading_private.policy set artifact=last_good,generation=generation+1 where user_id=new.user_id;
   update brain_reading_private.learning_config set enabled=false,disabled_reason='owner_epoch_reset' where user_id=new.user_id;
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
      SELECT p.enabled INTO policy_on FROM brain_reading_private.policy p WHERE p.user_id = p_user;
      SELECT (a.clearing IS NOT NULL) INTO is_clearing FROM brain_reading_private.account a WHERE a.user_id = p_user;
      RETURN jsonb_build_object('last_run_day', last_day, 'last_run_at', last_at, 'last_status', last_status,
        'runs_7d', recent, 'policy_enabled', coalesce(policy_on, false), 'clearing', coalesce(is_clearing, false),
        'checked_at', clock_timestamp());
    END $function$;

-- ── service RPCs: new signatures, installed once then wrapped (deletion hold, P6-a / spec §3.4) ───
-- Implementations carry @SCHEMA@: public on first application (then moved behind the wrapper by
-- account_erase_private.wrap) and account_erase_inner on re-application, so the current bodies land
-- behind the existing wrappers. A plain CREATE OR REPLACE in public would overwrite a wrapper.
DO $m$
DECLARE
  v_fns constant text[] := ARRAY['brain_policy_access(uuid,uuid,text,jsonb)', 'brain_learning_access(uuid,uuid,text,jsonb)', 'brain_tenant_init(uuid)'];
  v_src constant text[] := ARRAY[
$f$
CREATE OR REPLACE FUNCTION @SCHEMA@.brain_policy_access(p_actor uuid, p_user uuid, p_action text, p_input jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $b$
declare pol brain_reading_private.policy; acct brain_reading_private.account; rec brain_reading_private.policy_operation;
 shadow brain_reading_private.policy_shadow; req jsonb; receipt jsonb; metrics jsonb; pin jsonb; auth jsonb; v_op text;
 rid uuid; rg bigint; target text; k text; v numeric;
begin
 perform set_config('lock_timeout','5s',true);
 perform pg_advisory_xact_lock(18673921,4);
 if jsonb_typeof(p_input) is distinct from 'object' or octet_length(p_input::text)>131072 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 v_op:=case p_action when 'status' then 'view' when 'pause' then 'pause' when 'activate' then 'activate' when 'rollback' then 'activate'
  when 'shadow_snapshot' then 'shadow' when 'shadow_get' then 'shadow' when 'shadow_commit' then 'shadow' end;
 if v_op is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 -- p_actor is resolved by the server (session user / service principal id); the matrix decides, not the caller.
 auth:=brain_reading_private.authorize(p_actor,p_user,v_op);
 if auth->>'ok'<>'true' then return auth;end if;
 perform brain_reading_private.ensure_tenant(p_user);
 if p_action='shadow_commit' then perform 1 from public.knowledge_capture_account where user_id=p_user for update;end if;
 select * into pol from brain_reading_private.policy where user_id=p_user for update;
 if pol.user_id is null then return jsonb_build_object('ok',false,'code','NOT_ENROLLED');end if;
 if p_action<>'pause' and (coalesce(p_input->>'runtime_generation','') !~ '^[1-9][0-9]{0,14}$' or (p_input->>'runtime_generation')::bigint<>pol.runtime_generation) then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action='status' then
  select * into acct from brain_reading_private.account where user_id=p_user;
  perform brain_reading_private.audit_policy(auth,p_user,'status',null);
  return jsonb_build_object('ok',true,'generation',pol.generation,'runtime_generation',pol.runtime_generation,'active',pol.artifact,'last_good',pol.last_good,'enabled',pol.enabled,'manifest_hash',pol.manifest_hash,'traffic_class',pol.traffic_class,
   'shadows',case when acct.clearing is null then coalesce((select jsonb_agg(s) from (select sh.id,sh.metrics,sh.created_at,sh.request from brain_reading_private.policy_shadow sh where sh.user_id=p_user and sh.epoch=acct.epoch and sh.traffic_class=pol.traffic_class and sh.created_at>now()-interval '30 days' order by sh.created_at desc limit 20) s),'[]'::jsonb) else '[]'::jsonb end);
 end if;
 if p_action in ('shadow_snapshot','shadow_get','shadow_commit') then
  if pol.traffic_class is null then return jsonb_build_object('ok',false,'code','TRAFFIC_CLASS_REQUIRED');end if;
  if coalesce(p_input->>'budget_minutes','') not in ('60','90','120') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  select * into acct from brain_reading_private.account where user_id=p_user for update;
  if not found or acct.clearing is not null then return jsonb_build_object('ok',false,'code','CLEARING');end if;
  if coalesce(p_input->>'epoch','') !~ '^[1-9][0-9]{0,14}$' or (p_input->>'epoch')::bigint<>acct.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE');end if;
  if p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753' then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
  if acct.runtime_generation<>pol.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
  if p_action='shadow_snapshot' then return jsonb_build_object('ok',true,'state',acct.state,'write_revision',acct.write_revision,'generation',pol.generation,'artifact',pol.artifact,'sources',brain_reading_private.sources(p_user),'as_of',clock_timestamp());end if;
  rid:=(p_input->>'request_id')::uuid;
  if rid is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  req:=jsonb_build_object('epoch',acct.epoch,'runtime_generation',pol.runtime_generation,'generation',p_input->'generation','budget_minutes',p_input->'budget_minutes','manifest_hash',pol.manifest_hash);
  select * into shadow from brain_reading_private.policy_shadow where user_id=p_user and epoch=acct.epoch and id=rid;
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
   if brain_reading_private.source_authorized(p_user,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_CONFLICT');end if;
  end loop;
  metrics:=p_input->'metrics';
  if jsonb_typeof(metrics) is distinct from 'object' or (select count(*) from jsonb_object_keys(metrics))<>9 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  for k in select jsonb_object_keys(metrics) loop
   if k not in ('baseline_count','candidate_count','overlap_count','position_changes','known_quality_count','baseline_ms','candidate_ms','model_calls','llm_cost_usd') or jsonb_typeof(metrics->k)<>'number' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
   v:=(metrics->>k)::numeric;
   if v<0 or v<>trunc(v) or v>60000 or (k in ('model_calls','llm_cost_usd') and v<>0) or (k like '%count' or k='position_changes') and v>12 then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  end loop;
  if (metrics->>'overlap_count')::numeric>least((metrics->>'baseline_count')::numeric,(metrics->>'candidate_count')::numeric) then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  delete from brain_reading_private.policy_shadow where user_id=p_user and created_at<now()-interval '30 days';
  if (select count(*) from brain_reading_private.policy_shadow where user_id=p_user and epoch=acct.epoch)>=200 then return jsonb_build_object('ok',false,'code','SHADOW_LIMIT');end if;
  insert into brain_reading_private.policy_shadow values(p_user,acct.epoch,rid,req,metrics,pol.traffic_class,clock_timestamp());
  perform brain_reading_private.audit_policy(auth,p_user,'shadow_commit',rid);
  return jsonb_build_object('ok',true,'metrics',metrics,'id',rid,'replayed',false);
 end if;
 rid:=(p_input->>'request_id')::uuid;
 if rid is null or coalesce(p_input->>'reason','') not in ('owner_reviewed','baseline_recovery','owner_emergency') or coalesce(p_input->>'actor_kind','') not in ('control_bearer','owner_session','user_session') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 if p_input->>'reason' is distinct from (case p_action when 'pause' then 'owner_emergency' when 'rollback' then 'baseline_recovery' else 'owner_reviewed' end) then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 rg:=pol.runtime_generation;
 req:=jsonb_build_object('action',p_action,'generation',p_input->'generation','runtime_generation',rg,'target',p_input->'target','manifest_hash',p_input->'manifest_hash','reason',p_input->'reason','actor_kind',p_input->'actor_kind');
 select * into rec from brain_reading_private.policy_operation where user_id=p_user and runtime_generation=rg and id=rid;
 if found then
  if rec.request is distinct from req or coalesce(rec.actor_user,rec.actor_principal) is distinct from p_actor then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
  return rec.receipt;
 end if;
 if p_action<>'pause' and (p_input->>'manifest_hash' is distinct from pol.manifest_hash or pol.manifest_hash<>'6036fc5cdce4b0bdd96c41d9310d2d111aa5b3345faa516c8acf7542a3bdd753') then return jsonb_build_object('ok',false,'code','DEPLOYMENT_MISMATCH');end if;
 if p_action<>'pause' and (p_input->>'generation')::bigint is distinct from pol.generation then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
 target:=case when p_action='rollback' then pol.last_good when p_action='pause' then pol.artifact else p_input->>'target' end;
 if p_action<>'pause' and target not in ('a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02','3d291fe24f326b9919f94d491daad0ed7e95ea968c68a461ca88528811f793ae') then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 if target is null then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 update brain_reading_private.policy set artifact=target,generation=generation+1,enabled=case when p_action='pause' then false else enabled end where user_id=p_user;
 receipt:=jsonb_build_object('ok',true,'request_id',rid,'generation',pol.generation+1,'runtime_generation',rg,'active',target,'enabled',case when p_action='pause' then false else pol.enabled end);
 insert into brain_reading_private.policy_operation(actor_user,actor_principal,user_id,runtime_generation,id,request,receipt,created_at)
  values((auth->>'actor_user')::uuid,(auth->>'actor_principal')::uuid,p_user,rg,rid,req,receipt,clock_timestamp());
 perform brain_reading_private.audit_policy(auth,p_user,p_action,rid);
 return receipt;
end $b$
$f$,
$f$
CREATE OR REPLACE FUNCTION @SCHEMA@.brain_learning_access(p_actor uuid, p_user uuid, p_action text, p_input jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $b$
declare pol brain_reading_private.policy; acct brain_reading_private.account;
 pl brain_reading_private.plan; pin jsonb; cfg boolean; cfg_reason text; stats jsonb; b jsonb; c jsonb;
 target text; decision text:='hold'; receipt jsonb; op brain_reading_private.policy_operation; auth jsonb; v_op text; rid uuid;
 baseline constant text:='a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02';
 candidate constant text:='3d291fe24f326b9919f94d491daad0ed7e95ea968c68a461ca88528811f793ae';
begin
 if jsonb_typeof(p_input) is distinct from 'object' or p_action not in ('status','configure','exposure','evaluate') then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 -- Status is a read-only hint, not authority. Mutations revalidate under locks.
 if p_action='status' then
  auth:=brain_reading_private.authorize(p_actor,p_user,'view');
  -- The evaluation principal may read only what it needs to evaluate (generation, never recommendations).
  if auth->>'ok'<>'true' then auth:=brain_reading_private.authorize(p_actor,p_user,'status_min');end if;
  if auth->>'ok'<>'true' then return auth;end if;
  perform brain_reading_private.ensure_tenant(p_user);
  perform brain_reading_private.audit_policy(auth,p_user,'learning_status',null);
  select * into pol from brain_reading_private.policy where user_id=p_user;
  select * into acct from brain_reading_private.account where user_id=p_user;
  select enabled,disabled_reason into cfg,cfg_reason from brain_reading_private.learning_config where user_id=p_user;
  if auth->>'kind'='service' then
   return jsonb_build_object('ok',true,'generation',pol.generation,'runtime_generation',pol.runtime_generation,'learning_enabled',coalesce(acct.clearing is null and acct.runtime_generation=pol.runtime_generation and (p_input->>'runtime_generation')::bigint=pol.runtime_generation and cfg and pol.enabled and pol.traffic_class='personal' and acct.state#>>'{profile,personalization_enabled}'='true',false));
  end if;
  return jsonb_build_object('ok',true,'generation',pol.generation,'runtime_generation',pol.runtime_generation,'learning_recommendation',case when (auth->>'admin')::boolean and acct.clearing is null and acct.runtime_generation=pol.runtime_generation then (
    select case when r.receipt->>'decision' in ('promote','rollback') and r.receipt->>'active'=pol.artifact
     then jsonb_build_object('decision',r.receipt->>'decision','from',r.receipt->>'active','target',r.receipt->>'recommended','request_id',r.id,'created_at',r.created_at) end
    from brain_reading_private.policy_operation r
    -- Same 30-day window as the evidence and hold pruning: a superseding hold is always newer, so a
    -- pruned hold can never revive an older recommendation.
    where r.user_id=p_user and r.runtime_generation=pol.runtime_generation and r.receipt->>'criteria_version'='explicit-outcomes/1' and r.receipt ? 'applied'
     and r.created_at>now()-interval '30 days'
    order by r.created_at desc limit 1) end,'learning_disabled_reason',cfg_reason,'learning_enabled',coalesce(acct.clearing is null and acct.runtime_generation=pol.runtime_generation and (p_input->>'runtime_generation')::bigint=pol.runtime_generation and cfg and pol.enabled and pol.traffic_class='personal' and acct.state#>>'{profile,personalization_enabled}'='true',false));
 end if;
 v_op:=case p_action when 'configure' then 'configure' when 'exposure' then 'exposure' else 'evaluate' end;
 auth:=brain_reading_private.authorize(p_actor,p_user,v_op);
 if auth->>'ok'<>'true' then return auth;end if;
 perform set_config('lock_timeout','5s',true);perform pg_advisory_xact_lock(18673921,4);
 perform brain_reading_private.ensure_tenant(p_user);
 select * into pol from brain_reading_private.policy where user_id=p_user for update;
 select * into acct from brain_reading_private.account where user_id=p_user for update;
 select enabled into cfg from brain_reading_private.learning_config where user_id=p_user;
 if pol.user_id is null or acct.user_id is null then return jsonb_build_object('ok',false,'code','NOT_ENROLLED');end if;
 if acct.clearing is not null then return jsonb_build_object('ok',false,'code','CLEARING');end if;
 if (p_input->>'runtime_generation')::bigint is distinct from pol.runtime_generation or acct.runtime_generation<>pol.runtime_generation then return jsonb_build_object('ok',false,'code','RUNTIME_STALE');end if;
 if p_action='configure' then
  if jsonb_typeof(p_input->'enabled') is distinct from 'boolean' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
  rid:=(p_input->>'request_id')::uuid;
  select * into op from brain_reading_private.policy_operation where user_id=p_user and runtime_generation=pol.runtime_generation and id=rid;
  if op.id is not null then
   if op.request<>p_input or coalesce(op.actor_user,op.actor_principal) is distinct from p_actor then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
   return op.receipt;
  end if;
  if (p_input->>'generation')::bigint is distinct from pol.generation then return jsonb_build_object('ok',false,'code','REVISION_CONFLICT');end if;
  update brain_reading_private.learning_config set enabled=(p_input->>'enabled')::boolean,disabled_reason=case when (p_input->>'enabled')::boolean then null else 'operator_disabled' end where user_id=p_user;
  update brain_reading_private.policy set generation=generation+1 where user_id=p_user;
  receipt:=jsonb_build_object('ok',true,'generation',pol.generation+1,'learning_enabled',(p_input->>'enabled')::boolean);
  insert into brain_reading_private.policy_operation(actor_user,actor_principal,user_id,runtime_generation,id,request,receipt,created_at)
   values((auth->>'actor_user')::uuid,(auth->>'actor_principal')::uuid,p_user,pol.runtime_generation,rid,p_input,receipt,now());
  perform brain_reading_private.audit_policy(auth,p_user,'learning_configure',rid);
  return receipt;
 end if;
 if not cfg or pol.traffic_class is distinct from 'personal' or not pol.enabled or acct.state#>>'{profile,personalization_enabled}' is distinct from 'true' then return jsonb_build_object('ok',false,'code','LEARNING_DISABLED');end if;
 delete from brain_reading_private.exposure where user_id=p_user and (epoch<acct.epoch or observed_at<now()-interval '30 days');
 if p_action='exposure' then
  if (p_input->>'epoch')::bigint is distinct from acct.epoch then return jsonb_build_object('ok',false,'code','EPOCH_STALE');end if;
  select * into pl from brain_reading_private.plan where user_id=p_user and epoch=acct.epoch and id=(p_input->>'plan_id')::uuid;
  if pl.id is null or pl.served_at<now()-interval '30 days' or pl.result->>'expired'='true' then return jsonb_build_object('ok',false,'code','PERSONAL_CONTEXT_GONE');end if;
  if not exists(select 1 from jsonb_array_elements(pl.result->'selected') x where x->>'body_hash'=p_input->>'body_hash') then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
  select x into pin from jsonb_array_elements(pl.pins) x where x->>'body_hash'=p_input->>'body_hash' limit 1;
  if pin is null or brain_reading_private.source_authorized(p_user,pin) is null then return jsonb_build_object('ok',false,'code','SOURCE_UNAVAILABLE');end if;
  insert into brain_reading_private.exposure(user_id,epoch,plan_id,body_hash) values(p_user,acct.epoch,pl.id,p_input->>'body_hash') on conflict do nothing;
  return jsonb_build_object('ok',true);
 end if;
 if p_action='evaluate' and (jsonb_typeof(p_input->'bundled_artifacts') is distinct from 'array' or not coalesce((p_input->'bundled_artifacts') ? baseline and (p_input->'bundled_artifacts') ? candidate,false)) then return jsonb_build_object('ok',false,'code','POLICY_NOT_BUNDLED');end if;
 if p_action<>'evaluate' then return jsonb_build_object('ok',false,'code','INVALID_INPUT');end if;
 rid:=(p_input->>'request_id')::uuid;
 select * into op from brain_reading_private.policy_operation where user_id=p_user and runtime_generation=pol.runtime_generation and id=rid;
 if op.id is not null then
  if op.request<>p_input or coalesce(op.actor_user,op.actor_principal) is distinct from p_actor then return jsonb_build_object('ok',false,'code','EVENT_CONFLICT');end if;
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
  where x.user_id=p_user and x.epoch=acct.epoch and x.observed_at>now()-interval '30 days'
   and rp.result->>'expired' is distinct from 'true'
   and exists(select 1 from jsonb_array_elements(rp.pins) source_pin where source_pin->>'body_hash'=x.body_hash and brain_reading_private.source_authorized(p_user,source_pin) is not null)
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
 -- Recommend only (knowledge loop item 9): the learner never writes the policy. An operator applies a
 -- recommendation through brain_policy_access activate/rollback, which check the bundle and record
 -- the operator's reason. The receipt is the durable record (non-hold receipts are never pruned).
 receipt:=jsonb_build_object('ok',true,'request_id',rid,'decision',decision,'applied',false,'recommended',target,'stats',stats,'criteria_version','explicit-outcomes/1','generation',pol.generation,'active',pol.artifact,'causal_claim',false);
 insert into brain_reading_private.policy_operation(actor_user,actor_principal,user_id,runtime_generation,id,request,receipt,created_at)
  values((auth->>'actor_user')::uuid,(auth->>'actor_principal')::uuid,p_user,pol.runtime_generation,rid,p_input,receipt,now());
 perform brain_reading_private.audit_policy(auth,p_user,'learning_evaluate',rid);
 return receipt;
end $b$
$f$,
$f$
CREATE OR REPLACE FUNCTION @SCHEMA@.brain_tenant_init(p_user uuid)
 RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'pg_catalog', 'pg_temp' AS $b$
begin
 perform set_config('lock_timeout','5s',true);
 return brain_reading_private.tenant_init(p_user);
end $b$
$f$
  ];
  v_inner integer; v_old_pub regprocedure; v_old_inner regprocedure; f text; t text; i integer;
BEGIN
  SELECT count(*) INTO v_inner FROM unnest(v_fns) x WHERE to_regprocedure('account_erase_inner.' || x) IS NOT NULL;
  IF v_inner = cardinality(v_fns) THEN
    FOREACH t IN ARRAY v_src LOOP EXECUTE replace(t, '@SCHEMA@', 'account_erase_inner'); END LOOP;
    RAISE NOTICE 'brain tenancy RPCs already installed behind their deletion-hold wrappers; implementations refreshed';
    RETURN;
  END IF;
  IF v_inner > 0 THEN RAISE EXCEPTION 'BRAIN_TENANCY_PARTIALLY_WRAPPED'; END IF;
  FOREACH f IN ARRAY v_fns LOOP
    IF to_regprocedure('public.' || f) IS NOT NULL THEN RAISE EXCEPTION 'BRAIN_TENANCY_UNWRAPPED_FUNCTION_PRESENT %', f; END IF;
  END LOOP;
  -- Retire the single-tenant overloads together with their wrappers (a stale 3-argument entry point would
  -- keep the operator_id gate semantics out of the registry and out of the tests).
  FOREACH f IN ARRAY ARRAY['brain_policy_access(uuid,text,jsonb)', 'brain_learning_access(uuid,text,jsonb)'] LOOP
    v_old_pub := to_regprocedure('public.' || f); v_old_inner := to_regprocedure('account_erase_inner.' || f);
    IF v_old_pub IS NOT NULL OR v_old_inner IS NOT NULL THEN
      DELETE FROM account_erase_private.wrapped w WHERE w.public_fn = v_old_pub OR w.inner_fn = v_old_inner;
      IF v_old_pub IS NOT NULL THEN EXECUTE 'DROP FUNCTION public.' || f; END IF;
      IF v_old_inner IS NOT NULL THEN EXECUTE 'DROP FUNCTION account_erase_inner.' || f; END IF;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY v_src LOOP EXECUTE replace(t, '@SCHEMA@', 'public'); END LOOP;
  FOREACH f IN ARRAY v_fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
    PERFORM account_erase_private.wrap(('public.' || f)::regprocedure, 'user', NULL);
  END LOOP;
END $m$;

-- ── invite trigger: initialise the Brain tenant when brain_reading is granted ───────────────────
-- 20261020120000_user_invite.sql handle_new_user_invite(), plus the marked P3-e block. No exception handler
-- on purpose: a failure aborts the auth.users insert exactly like a failed grant write.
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
  -- P3-e: the Brain reading tenant (policy + learning_config defaults, nothing enabled).
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_inv.grants) AS g(f) WHERE g.f = 'brain_reading') THEN
    PERFORM account_erase_inner.brain_tenant_init(NEW.id);
  END IF;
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

-- ── back-fill: every current brain_reading holder gets its tenant rows (A's carried-over rows are kept) ──
SELECT brain_reading_private.tenant_init(g.user_id)
  FROM public.feature_grant g JOIN auth.users u ON u.id = g.user_id
 WHERE g.feature = 'brain_reading'
 ORDER BY g.user_id;

-- ── deletion registry: by target user ───────────────────────────────────────────────────────────
-- Plan rows are upserted (the account-deletion migration rebuilds the plan only when it is itself
-- re-applied). The global-policy exclusion is gone: policy and learning_config hold per-user state.
INSERT INTO account_erase_private.plan (ord, relation, predicate) VALUES
  (270, 'brain_reading_private.policy_operation'::regclass, 'user_id = $1'),
  (271, 'brain_reading_private.policy'::regclass, 'user_id = $1'),
  (272, 'brain_reading_private.learning_config'::regclass, 'user_id = $1')
ON CONFLICT (ord) DO UPDATE SET relation = excluded.relation, predicate = excluded.predicate;
DELETE FROM account_erase_private.exclusion WHERE relation = 'brain_reading_private.policy'::regclass;

-- ── post-conditions ─────────────────────────────────────────────────────────────────────────────
DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT w.public_fn FROM account_erase_private.wrapped w LOOP
    IF NOT account_erase_private.wrapped_pair_ok(r.public_fn) THEN RAISE EXCEPTION 'BRAIN_TENANCY_WRAPPED_PAIR_INVALID %', r.public_fn; END IF;
  END LOOP;
  IF to_regprocedure('public.brain_policy_access(uuid,text,jsonb)') IS NOT NULL OR to_regprocedure('public.brain_learning_access(uuid,text,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'BRAIN_TENANCY_OLD_OVERLOAD_PRESENT';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'brain_reading_private'::regnamespace, 'account_erase_inner'::regnamespace)
               AND p.prokind = 'f' AND p.prosrc ~ 'where singleton|\ysingleton\y|operator_id') THEN
    RAISE EXCEPTION 'BRAIN_TENANCY_SINGLETON_REFERENCE_LEFT';
  END IF;
END $post$;
COMMIT;
