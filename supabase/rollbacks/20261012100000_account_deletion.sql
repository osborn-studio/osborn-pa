-- Rollback of 20261012100000_account_deletion. Refuses while any deletion record exists (a rollback must
-- never forget that an account was erased or is being erased). Restores every wrapped function to public
-- with the wrapper's grants, the original bodies of the patched functions, and removes the fence.
BEGIN;

DO $guard$
BEGIN
  IF to_regclass('public.user_deletion') IS NOT NULL AND EXISTS (SELECT 1 FROM public.user_deletion) THEN
    RAISE EXCEPTION 'P6A_ROLLBACK_REFUSED: user_deletion has rows';
  END IF;
END $guard$;

DO $prerequest$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticator') THEN
    EXECUTE 'ALTER ROLE authenticator RESET pgrst.db_pre_request';
    PERFORM pg_catalog.pg_notify('pgrst', 'reload config');
  END IF;
END $prerequest$;

DO $policies$
DECLARE p record;
BEGIN
  FOR p IN SELECT schemaname, tablename FROM pg_catalog.pg_policies WHERE policyname = 'account_deletion_fence' LOOP
    EXECUTE pg_catalog.format('DROP POLICY account_deletion_fence ON %I.%I', p.schemaname, p.tablename);
  END LOOP;
END $policies$;

DO $unwrap$
DECLARE w record; v_grants text[]; r text; v_name text; v_ident text;
BEGIN
  IF to_regclass('account_erase_private.wrapped') IS NULL THEN RETURN; END IF;
  FOR w IN SELECT public_fn, inner_fn FROM account_erase_private.wrapped LOOP
    SELECT p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid) INTO v_name, v_ident FROM pg_catalog.pg_proc p WHERE p.oid = w.public_fn;
    v_grants := '{}';
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
      IF pg_catalog.has_function_privilege(r, w.public_fn, 'EXECUTE') THEN v_grants := v_grants || r; END IF;
    END LOOP;
    EXECUTE pg_catalog.format('DROP FUNCTION public.%I(%s)', v_name, v_ident);
    EXECUTE pg_catalog.format('ALTER FUNCTION account_erase_inner.%I(%s) SET SCHEMA public', v_name, v_ident);
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated, service_role', v_name, v_ident);
    FOREACH r IN ARRAY v_grants LOOP
      EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO %I', v_name, v_ident, r);
    END LOOP;
  END LOOP;
END $unwrap$;

DROP FUNCTION IF EXISTS public.account_erase_begin(uuid, uuid);
DROP FUNCTION IF EXISTS public.account_erase_step(uuid, text);
DROP FUNCTION IF EXISTS public.account_erase_status(uuid);
DROP FUNCTION IF EXISTS public.account_erase_ledger_intent(uuid, bigint);
DROP FUNCTION IF EXISTS public.account_erase_record_ledger(uuid, bigint);

-- Original definitions of the patched functions (before the P6-a lines).
CREATE OR REPLACE FUNCTION brain_machine_private.immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
begin raise exception 'BRAIN_IMMUTABLE'; end $function$;

CREATE OR REPLACE FUNCTION public.pa_bridge_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin raise exception 'immutable_record'; end $function$;

CREATE OR REPLACE FUNCTION app_state_fence_private.guard_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_user uuid;
  v_key text;
  v_protected boolean;
  v_authorized boolean := false;
BEGIN
  -- TRUNCATE has no per-row boundary. Deny this whole-table operation rather
  -- than leave a service-role bypass (no change to existing grants).
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'app_state requires cas-v2' USING ERRCODE = 'PAF01';
  END IF;
  -- Moves must check both the source and destination, even moves to/from an
  -- unrelated key. Shared locks never serialize competing writers with each
  -- other, avoiding the UPSERT BEFORE INSERT vs UPDATE row-lock inversion.
  IF TG_OP <> 'INSERT' AND OLD.key IN ('milestones', 'project-priority-v2') THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'app_state fence requires read committed' USING ERRCODE = '0A000';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
      pg_catalog.jsonb_build_array('app-state-write-fence', OLD.user_id, OLD.key)::text, 0));
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.key IN ('milestones', 'project-priority-v2') THEN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'app_state fence requires read committed' USING ERRCODE = '0A000';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
      pg_catalog.jsonb_build_array('app-state-write-fence', NEW.user_id, NEW.key)::text, 0));
  END IF;
  -- VOLATILE is essential: this query gets a fresh READ COMMITTED snapshot
  -- after waiting for activation. Missing/unreadable policy storage raises;
  -- only a successful absence query means compatibility mode.
  SELECT EXISTS (
    SELECT 1 FROM public.app_state_write_policies p
    WHERE (TG_OP <> 'INSERT' AND p.user_id = OLD.user_id AND p.key = OLD.key)
       OR (TG_OP <> 'DELETE' AND p.user_id = NEW.user_id AND p.key = NEW.key)
  ) INTO v_protected;

  IF TG_OP <> 'DELETE' THEN
    v_user := NEW.user_id;
    v_key := NEW.key;
    IF TG_OP = 'INSERT' THEN
      DELETE FROM app_state_fence_private.write_context c
      WHERE c.transaction_id = pg_catalog.pg_current_xact_id()
        AND c.user_id = v_user AND c.key = v_key
        AND c.request = pg_catalog.jsonb_build_object(
          'create_only', true, 'expected_revision', NULL, 'value', NEW.value)
        AND NEW.updated_at = pg_catalog.now();
      v_authorized := FOUND;
    ELSIF OLD.user_id = NEW.user_id AND OLD.key = NEW.key THEN
      DELETE FROM app_state_fence_private.write_context c
      WHERE c.transaction_id = pg_catalog.pg_current_xact_id()
        AND c.user_id = v_user AND c.key = v_key
        AND c.request = pg_catalog.jsonb_build_object(
          'create_only', false, 'expected_revision', OLD.state_revision, 'value', NEW.value)
        AND NEW.updated_at = pg_catalog.now();
      v_authorized := FOUND;
    END IF;
  END IF;
  IF v_protected AND NOT v_authorized THEN
    RAISE EXCEPTION 'app_state requires cas-v2' USING ERRCODE = 'PAF01';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION app_state_fence_private.guard_policy()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'app_state policy is immutable' USING ERRCODE = 'PAF02';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'app_state fence requires read committed' USING ERRCODE = '0A000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Never lock app_state rows here. Writers hold row locks in some paths and
    -- key locks first in others (UPSERT BEFORE INSERT); an inverse would cycle.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      pg_catalog.jsonb_build_array('app-state-write-fence', NEW.user_id, NEW.key)::text, 0));
    RETURN NEW;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array('app-state-write-fence', OLD.user_id, OLD.key)::text, 0));
  -- Preserve auth.users cascades for policy-only accounts. Canonical 0012's
  -- app_state FK is NO ACTION and still blocks deletion while state exists.
  -- This is an absent-parent check, never a broad trigger-depth/owner bypass.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.user_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'app_state policy is immutable' USING ERRCODE = 'PAF02';
END;
$function$;

CREATE OR REPLACE FUNCTION knowledge_fence_private.guard_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE protected boolean; accepted boolean; u uuid; pk uuid; old_json jsonb; new_json jsonb;
BEGIN
  IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'KNOWLEDGE_CANONICAL_WRITE_REQUIRED' USING ERRCODE='PAK01'; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_READ_COMMITTED_REQUIRED' USING ERRCODE='0A000'; END IF;
  IF TG_OP<>'INSERT' THEN
    old_json:=to_jsonb(OLD);
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('knowledge-write-fence:'||OLD.user_id::text,0));
  END IF;
  IF TG_OP<>'DELETE' THEN
    new_json:=to_jsonb(NEW);
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('knowledge-write-fence:'||NEW.user_id::text,0));
  END IF;
  -- VOLATILE gives a fresh READ COMMITTED policy snapshot after lock wait.
  SELECT EXISTS(SELECT 1 FROM public.knowledge_legacy_write_policies p
    WHERE p.user_id=(old_json->>'user_id')::uuid OR p.user_id=(new_json->>'user_id')::uuid) INTO protected;
  IF TG_OP<>'DELETE' THEN
    u:=NEW.user_id; pk:=NEW.id;
    WITH candidate AS (
      SELECT c.permit_id FROM knowledge_fence_private.write_context c
      WHERE c.transaction_id=pg_current_xact_id() AND c.user_id=u AND c.relation_name=TG_TABLE_NAME AND c.operation=TG_OP
        AND (TG_OP='INSERT' OR c.row_id=pk)
        AND knowledge_fence_private.matches(TG_OP,TG_TABLE_NAME,old_json,new_json,c.expected)
      ORDER BY c.permit_id LIMIT 1
    ) DELETE FROM knowledge_fence_private.write_context c USING candidate x
      WHERE c.transaction_id=pg_current_xact_id() AND c.permit_id=x.permit_id;
    accepted:=FOUND;
    IF accepted THEN RETURN NEW; END IF;
  END IF;
  IF NOT protected THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  -- No public metadata allowlist yet: derived writers must be reviewed/migrated
  -- before activation. No current_user, GUC or trigger-depth shortcut.
  IF TG_OP='DELETE' THEN
    IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=OLD.user_id) THEN RETURN OLD; END IF;
    IF TG_TABLE_NAME='articles_queue' AND (old_json->>'canonical_item_id') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.content_item WHERE user_id=OLD.user_id AND id=(old_json->>'canonical_item_id')::uuid) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'KNOWLEDGE_CANONICAL_WRITE_REQUIRED' USING ERRCODE='PAK01';
END $function$;

CREATE OR REPLACE FUNCTION knowledge_fence_private.guard_policy()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE u uuid; epoch bigint;
BEGIN
  IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_POLICY_IMMUTABLE' USING ERRCODE='PAK02'; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_READ_COMMITTED_REQUIRED' USING ERRCODE='0A000'; END IF;
  u:=CASE WHEN TG_OP='INSERT' THEN NEW.user_id ELSE OLD.user_id END;
  -- Match canonical capture's account-row-first order. Do not lock saved/queue
  -- rows during validation; an in-flight legacy writer may already hold them.
  SELECT capture_epoch INTO epoch FROM public.knowledge_capture_account WHERE user_id=u FOR UPDATE;
  IF NOT FOUND AND TG_OP='INSERT' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_ACCOUNT_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-write-fence:'||u::text,0));
  IF TG_OP='DELETE' AND NOT EXISTS(SELECT 1 FROM auth.users WHERE id=u) THEN RETURN OLD; END IF;
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_POLICY_IMMUTABLE' USING ERRCODE='PAK02'; END IF;
  IF NEW.activated_capture_epoch IS DISTINCT FROM epoch THEN RAISE EXCEPTION 'KNOWLEDGE_FENCE_EPOCH_CHANGED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.knowledge_legacy_write_policies WHERE user_id=u) THEN
    IF EXISTS(SELECT 1 FROM public.saved_urls s WHERE s.user_id=u AND
      (SELECT count(*) FROM public.content_item i WHERE i.user_id=u AND i.saved_url_id=s.id)<>1) THEN
      RAISE EXCEPTION 'KNOWLEDGE_FENCE_IMPORT_INCOMPLETE'; END IF;
    IF EXISTS(SELECT 1 FROM public.knowledge_legacy_import m JOIN public.saved_urls s ON s.id=m.saved_url_id AND s.user_id=m.user_id
      WHERE m.user_id=u AND (m.source_hash<>encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex')
        OR NOT EXISTS(SELECT 1 FROM public.content_item i WHERE i.user_id=u AND i.id=m.item_id AND i.saved_url_id=s.id))) THEN
      RAISE EXCEPTION 'KNOWLEDGE_FENCE_IMPORTED_ROW_CHANGED'; END IF;
    IF EXISTS(SELECT 1 FROM public.articles_queue q WHERE q.user_id=u AND
      (q.status IN ('pending','processing','failed') OR (q.status='waiting_for_body' AND q.canonical_item_id IS NULL))) THEN
      RAISE EXCEPTION 'KNOWLEDGE_FENCE_QUEUE_RECONCILIATION_REQUIRED'; END IF;
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.issue_api_token(p_kind text, p_label text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_random text;
  v_bytes bytea;
  v_token text;
  v_row public.api_tokens;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'ACCESS_AUTH_REQUIRED' USING errcode = '42501'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('clipper', 'ima_connector', 'bot') THEN RAISE EXCEPTION 'TOKEN_KIND_INVALID' USING errcode = '22023'; END IF;
  IF v_label IS NOT NULL AND char_length(v_label) > 80 THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  -- gen_random_bytes lives in the pgcrypto extension (schema extensions on Supabase, public on a
  -- plain PostgreSQL). Resolve it by extension membership, never by search path.
  SELECT format('%I.%I', n.nspname, p.proname) INTO v_random
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
    JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid AND e.extname = 'pgcrypto'
   WHERE p.proname = 'gen_random_bytes' AND p.pronargs = 1
   LIMIT 1;
  IF v_random IS NULL THEN RAISE EXCEPTION 'TOKEN_RANDOM_UNAVAILABLE'; END IF;
  -- One issuance per user at a time so the limit cannot be raced.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('issue_api_token:' || v_uid::text, 0));
  IF (SELECT count(*) FROM public.api_tokens t WHERE t.user_id = v_uid AND t.kind = p_kind AND t.revoked_at IS NULL) >= 10 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TOKEN_LIMIT');
  END IF;
  EXECUTE format('SELECT %s(32)', v_random) INTO v_bytes;
  v_token := rtrim(translate(encode(v_bytes, 'base64'), '+/', '-_'), '=');
  INSERT INTO public.api_tokens (user_id, name, token_hash, kind, label)
    VALUES (v_uid, coalesce(v_label, p_kind), encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), p_kind, v_label)
    RETURNING * INTO v_row;
  INSERT INTO public.audit_log (user_id, event, payload)
    VALUES (v_uid, 'token.issued', jsonb_build_object('id', v_row.id, 'kind', v_row.kind, 'label', v_row.label));
  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'token', v_token, 'kind', v_row.kind, 'label', v_row.label, 'created_at', v_row.created_at);
END $function$;

CREATE OR REPLACE FUNCTION public.channel_link_begin(p_channel text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_random text;
  v_bytes bytea;
  v_nonce text;
  v_hash text;
  v_expires timestamptz := now() + interval '10 minutes';
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'ACCESS_AUTH_REQUIRED' USING errcode = '42501'; END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('telegram') THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  -- gen_random_bytes lives in the pgcrypto extension (schema extensions on Supabase, public on a
  -- plain PostgreSQL). Resolve it by extension membership, never by search path.
  SELECT format('%I.%I', n.nspname, p.proname) INTO v_random
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
    JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid AND e.extname = 'pgcrypto'
   WHERE p.proname = 'gen_random_bytes' AND p.pronargs = 1
   LIMIT 1;
  IF v_random IS NULL THEN RAISE EXCEPTION 'CHANNEL_RANDOM_UNAVAILABLE'; END IF;
  -- One code per user and channel at a time: a new code retires every earlier unused one.
  PERFORM public.channel_binding_lock(v_uid, p_channel);
  DELETE FROM public.channel_link_nonce n WHERE n.user_id = v_uid AND n.channel = p_channel AND n.used_at IS NULL;
  DELETE FROM public.channel_link_nonce n WHERE n.expires_at < now() - interval '1 day';
  EXECUTE format('SELECT %s(32)', v_random) INTO v_bytes; -- 256 bits
  v_nonce := rtrim(translate(encode(v_bytes, 'base64'), '+/', '-_'), '=');
  v_hash := encode(sha256(convert_to(v_nonce, 'UTF8')), 'hex');
  INSERT INTO public.channel_link_nonce (nonce_hash, user_id, channel, expires_at) VALUES (v_hash, v_uid, p_channel, v_expires);
  INSERT INTO public.audit_log (user_id, event, payload)
    VALUES (v_uid, 'channel.link_begun', jsonb_build_object('channel', p_channel, 'expires_at', v_expires));
  RETURN jsonb_build_object('ok', true, 'channel', p_channel, 'nonce', v_nonce, 'expires_at', v_expires);
END $function$;

CREATE OR REPLACE FUNCTION public.channel_link_complete(p_channel text, p_nonce text, p_external_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_hash text;
  v_user uuid;
  v_result jsonb;
BEGIN
  IF p_channel IS NULL OR p_channel NOT IN ('telegram') OR p_nonce IS NULL OR p_nonce !~ '^[A-Za-z0-9_-]{16,128}$'
     OR p_external_id IS NULL OR p_external_id !~ '^[A-Za-z0-9_:.-]{1,64}$' THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  v_hash := encode(sha256(convert_to(p_nonce, 'UTF8')), 'hex');
  -- Lock order: the (user, channel) lock before touching the code, same as channel_unbind, so a
  -- concurrent unbind either removes the code first (this fails) or revokes the new binding after.
  SELECT n.user_id INTO v_user FROM public.channel_link_nonce n WHERE n.nonce_hash = v_hash AND n.channel = p_channel;
  IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'CHANNEL_LINK_INVALID'); END IF;
  PERFORM public.channel_binding_lock(v_user, p_channel);
  v_user := NULL;
  UPDATE public.channel_link_nonce n SET used_at = now()
   WHERE n.nonce_hash = v_hash AND n.channel = p_channel AND n.used_at IS NULL AND n.expires_at > now()
   RETURNING n.user_id INTO v_user;
  IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'CHANNEL_LINK_INVALID'); END IF;
  v_result := public.channel_binding_write(v_user, p_channel, p_external_id, v_hash);
  IF (v_result ->> 'ok')::boolean THEN
    INSERT INTO public.audit_log (user_id, event, payload)
      VALUES (v_user, 'channel.linked', jsonb_build_object('channel', p_channel, 'external_id', p_external_id, 'via', 'link'));
  END IF;
  RETURN v_result;
END $function$;

CREATE OR REPLACE FUNCTION public.knowledge_materialization_device_access(p_token_hash text, p_operation text, p_params jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare g pa_materializer_private.device_grant; keys text[]; expected text[];
begin
 select * into g from pa_materializer_private.device_grant where token_hash=p_token_hash for share;
 if not found or g.revoked_at is not null or g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp() then
  raise exception 'MATERIALIZATION_GRANT_INACTIVE' using errcode='42501';
 end if;
 if jsonb_typeof(p_params) is distinct from 'object' then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
 select array_agg(k order by k) into keys from jsonb_object_keys(p_params) k;
 case p_operation
 when 'list' then expected:=array['p_after','p_epoch','p_limit','p_user'];
 when 'list_pending' then expected:=array['p_after','p_device','p_epoch','p_limit','p_user'];
 when 'snapshot' then expected:=array['p_epoch','p_item','p_user'];
 when 'ack' then expected:=array['p_device','p_document_hash','p_epoch','p_item','p_snapshot_token','p_user'];
 else raise exception 'MATERIALIZATION_INPUT_INVALID'; end case;
 if keys is distinct from expected then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
 if (p_params->>'p_user')::uuid is distinct from g.user_id or (p_params->>'p_epoch')::bigint is distinct from g.capture_epoch
   or (p_operation in ('ack','list_pending') and (p_params->>'p_device')::uuid is distinct from g.device_id) then
  raise exception 'MATERIALIZATION_SCOPE_MISMATCH' using errcode='42501';
 end if;
 case p_operation
 when 'list' then
  if jsonb_typeof(p_params->'p_limit') is distinct from 'number' or (p_params->>'p_limit')::integer not between 1 and 100 then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
  return public.knowledge_materialization_list(g.user_id,g.capture_epoch,(p_params->>'p_after')::uuid,(p_params->>'p_limit')::integer);
 when 'list_pending' then
  if jsonb_typeof(p_params->'p_limit') is distinct from 'number' or (p_params->>'p_limit')::integer not between 1 and 100 then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
  return public.knowledge_materialization_list_pending(g.user_id,g.capture_epoch,g.device_id,(p_params->>'p_after')::uuid,(p_params->>'p_limit')::integer);
 when 'snapshot' then
  return public.knowledge_materialization_snapshot(g.user_id,g.capture_epoch,(p_params->>'p_item')::uuid);
 when 'ack' then
  return public.knowledge_materialization_ack(g.user_id,g.capture_epoch,g.device_id,(p_params->>'p_item')::uuid,p_params->>'p_snapshot_token',p_params->>'p_document_hash');
 end case;
end $function$;

CREATE OR REPLACE FUNCTION public.admin_register_service_principal(p_kind text, p_token_hash text, p_tenant_scope jsonb, p_label text, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_actor uuid := public.access_admin_actor(p_actor);
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_row public.service_principal;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('owner_integration', 'brain_worker', 'materializer_device', 'scheduler')
     OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_tenant_scope IS NULL OR jsonb_typeof(p_tenant_scope) <> 'object'
     OR (v_label IS NOT NULL AND char_length(v_label) > 80) THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.service_principal s WHERE s.token_hash = p_token_hash) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACCESS_PRINCIPAL_EXISTS');
  END IF;
  INSERT INTO public.service_principal (kind, token_hash, tenant_scope, label, created_by)
    VALUES (p_kind, p_token_hash, p_tenant_scope, v_label, v_actor)
    RETURNING * INTO v_row;
  INSERT INTO public.audit_log (user_id, event, payload)
    VALUES (v_actor, 'access.principal_registered',
            jsonb_build_object('id', v_row.id, 'kind', v_row.kind, 'label', v_row.label, 'tenant_scope', v_row.tenant_scope));
  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'kind', v_row.kind, 'label', v_row.label, 'tenant_scope', v_row.tenant_scope, 'created_at', v_row.created_at);
END $function$;

CREATE OR REPLACE FUNCTION public.resolve_api_token(p_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_row public.api_tokens;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  SELECT * INTO v_row FROM public.api_tokens t WHERE t.token_hash = p_hash AND t.revoked_at IS NULL;
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.last_used_at IS NULL OR v_row.last_used_at < now() - interval '1 minute' THEN
    UPDATE public.api_tokens SET last_used_at = now() WHERE id = v_row.id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'user_id', v_row.user_id, 'kind', v_row.kind);
END $function$;

CREATE OR REPLACE FUNCTION public.resolve_service_principal(p_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_row public.service_principal;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  SELECT * INTO v_row FROM public.service_principal s WHERE s.token_hash = p_hash AND s.revoked_at IS NULL;
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.last_used_at IS NULL OR v_row.last_used_at < now() - interval '1 minute' THEN
    UPDATE public.service_principal SET last_used_at = now() WHERE id = v_row.id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'kind', v_row.kind, 'tenant_scope', v_row.tenant_scope);
END $function$;

CREATE OR REPLACE FUNCTION public.llm_usage_record(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE n integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows)<>'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode='22023';
  END IF;
  INSERT INTO llm_private.usage(call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms, user_id)
  SELECT call_id, attempt, task, config_version, provider_id, model, response_model, ok, error_class,
    input_tokens, output_tokens, unit_price_input, unit_price_output, price_version, cost_micro_cny, latency_ms, user_id
  FROM jsonb_to_recordset(p_rows) AS r(call_id uuid, attempt smallint, task text, config_version bigint, provider_id text, model text,
    response_model text, ok boolean, error_class text, input_tokens integer, output_tokens integer, unit_price_input bigint,
    unit_price_output bigint, price_version integer, cost_micro_cny bigint, latency_ms integer, user_id uuid);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'inserted', n);
END $function$;

CREATE OR REPLACE FUNCTION public.spend_reserve(p_user uuid, p_meter text, p_upper_bound_micro_cny bigint, p_request_id uuid, p_attempt_no integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_limit public.user_spend_limit;
  v_existing public.user_spend_ledger;
  v_window date;
  v_used bigint;
  v_outstanding bigint;
  v_remaining bigint;
  v_id uuid;
BEGIN
  IF p_user IS NULL OR p_meter IS NULL OR p_meter NOT IN ('llm_text', 'embedding', 'brain_analysis')
     OR p_upper_bound_micro_cny IS NULL OR p_upper_bound_micro_cny < 0
     OR p_request_id IS NULL OR p_attempt_no IS NULL OR p_attempt_no < 1 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  -- The lock lives on the limit row, not on the ledger, so two first reservations for one user and
  -- meter serialize here even when the ledger is still empty. No row: refuse (I8), never unlimited.
  SELECT * INTO v_limit FROM public.user_spend_limit l WHERE l.user_id = p_user AND l.meter = p_meter FOR UPDATE;
  IF v_limit.user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'SPEND_LIMIT_MISSING'); END IF;
  v_window := public.spend_window_start(v_limit."window");
  -- Idempotent accounting for one provider attempt: replay rather than reserve twice. The same
  -- attempt key for another tenant or meter is a caller bug, refused without touching the ledger.
  SELECT * INTO v_existing FROM public.user_spend_ledger g WHERE g.request_id = p_request_id AND g.attempt_no = p_attempt_no;
  IF v_existing.reservation_id IS NOT NULL AND (v_existing.user_id <> p_user OR v_existing.meter <> p_meter) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SPEND_REQUEST_CONFLICT');
  END IF;
  SELECT coalesce(sum(g.settled_micro_cny) FILTER (WHERE g.state IN ('settled', 'overrun')), 0),
         coalesce(sum(g.reserved_micro_cny) FILTER (WHERE g.state = 'reserved'), 0)
    INTO v_used, v_outstanding
    FROM public.user_spend_ledger g
   WHERE g.user_id = p_user AND g.meter = p_meter AND g.window_start = v_window;
  v_remaining := greatest(v_limit.limit_micro_cny - v_used - v_outstanding, 0);
  IF v_existing.reservation_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'reservation_id', v_existing.reservation_id, 'remaining', v_remaining,
                              'state', v_existing.state, 'replayed', true);
  END IF;
  IF v_used + v_outstanding + p_upper_bound_micro_cny > v_limit.limit_micro_cny THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SPEND_LIMIT', 'remaining', v_remaining);
  END IF;
  INSERT INTO public.user_spend_ledger (user_id, meter, request_id, attempt_no, reserved_micro_cny, state, window_start)
    VALUES (p_user, p_meter, p_request_id, p_attempt_no, p_upper_bound_micro_cny, 'reserved', v_window)
    RETURNING reservation_id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'reservation_id', v_id, 'remaining', v_remaining - p_upper_bound_micro_cny,
                            'state', 'reserved', 'replayed', false);
END $function$;

CREATE OR REPLACE FUNCTION public.knowledge_grain_jobs_claim(p_limit integer, p_lease_seconds integer, p_daily_cap integer, p_user_daily_cap integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE
  v_limit integer := least(10, greatest(1, coalesce(p_limit, 1)));
  v_lease integer := least(300, greatest(10, coalesce(p_lease_seconds, 60)));
  v_cap integer := least(5000, greatest(0, coalesce(p_daily_cap, 0)));
  v_user_cap integer := CASE WHEN p_user_daily_cap IS NULL THEN NULL ELSE least(5000, greatest(0, p_user_daily_cap)) END;
  v_day timestamptz := date_trunc('day', clock_timestamp());
  v_used integer;
  v_cand record;
  v_job public.knowledge_grain_job;
  v_item public.content_item;
  v_body text;
  v_title text;
  v_token uuid;
  v_out jsonb := '[]';
  v_claimed integer := 0;
  v_discarded integer := 0;
  v_user_used jsonb := '{}';   -- user_id → attempts claimed today
  v_users uuid[] := '{}';      -- users with due work, under their cap, with quota on both meters
  v_skipped_users integer := 0;
  v_u_used integer;
  v_ok boolean;
  v_status jsonb;
  v_meter text;
  v_key text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('knowledge-grain-claim', 0));
  -- Caps count paid attempts only: an unpaid deferral (SPEND_DEFERRED) stays for scheduling history.
  SELECT count(*) INTO v_used FROM public.knowledge_grain_attempt WHERE claimed_at >= v_day AND error_code IS DISTINCT FROM 'SPEND_DEFERRED';
  -- Eligibility pass over the users with due work: a user at the per-user cap, or whose llm_text or
  -- embedding quota is exhausted or missing (§3.5), is skipped whole. Doing this before the candidate
  -- window means blocked users can never crowd eligible ones out of it.
  FOR v_cand IN
    SELECT DISTINCT user_id FROM public.knowledge_grain_job
    WHERE (state = 'queued' AND next_run_at <= clock_timestamp()) OR (state = 'leased' AND lease_until <= clock_timestamp())
  LOOP
    v_key := v_cand.user_id::text;
    IF v_user_cap IS NOT NULL THEN
      SELECT count(*) INTO v_u_used FROM public.knowledge_grain_attempt WHERE user_id = v_cand.user_id AND claimed_at >= v_day AND error_code IS DISTINCT FROM 'SPEND_DEFERRED';
      v_user_used := v_user_used || jsonb_build_object(v_key, v_u_used);
      IF v_u_used >= v_user_cap THEN CONTINUE; END IF;
    END IF;
    v_ok := true;
    FOREACH v_meter IN ARRAY ARRAY['llm_text', 'embedding'] LOOP
      v_status := public.spend_status(v_cand.user_id, v_meter);
      IF (v_status ->> 'ok')::boolean IS DISTINCT FROM true OR coalesce((v_status ->> 'remaining')::bigint, 0) <= 0 THEN v_ok := false; END IF;
    END LOOP;
    IF NOT v_ok THEN v_skipped_users := v_skipped_users + 1; CONTINUE; END IF;
    v_users := v_users || v_cand.user_id;
  END LOOP;
  -- Round-robin among eligible users: each user's earliest due job first, then everyone's second, and
  -- so on; users are ordered by their most recent claim (least recently served first) so fairness
  -- also holds across a worker's incremental one-slot claims. Rows are locked one at a time below
  -- (a locking clause cannot sit on the window query).
  FOR v_cand IN
    SELECT j.user_id, j.item_id FROM (
      SELECT g.user_id, g.item_id, g.next_run_at,
             row_number() OVER (PARTITION BY g.user_id ORDER BY g.next_run_at, g.item_id) AS turn,
             (SELECT max(a.claimed_at) FROM public.knowledge_grain_attempt a WHERE a.user_id = g.user_id) AS last_claim
      FROM public.knowledge_grain_job g
      WHERE g.user_id = ANY (v_users)
        AND ((g.state = 'queued' AND g.next_run_at <= clock_timestamp()) OR (g.state = 'leased' AND g.lease_until <= clock_timestamp()))
    ) j
    -- Scan past discarded candidates (bounded) so they cannot hide valid due jobs.
    ORDER BY j.turn, j.last_claim NULLS FIRST, j.next_run_at, j.item_id LIMIT v_limit + 100
  LOOP
    EXIT WHEN v_used >= v_cap OR v_claimed >= v_limit;
    v_key := v_cand.user_id::text;
    IF v_user_cap IS NOT NULL AND (v_user_used ->> v_key)::integer >= v_user_cap THEN CONTINUE; END IF;
    SELECT * INTO v_job FROM public.knowledge_grain_job
      WHERE user_id = v_cand.user_id AND item_id = v_cand.item_id
        AND ((state = 'queued' AND next_run_at <= clock_timestamp()) OR (state = 'leased' AND lease_until <= clock_timestamp()))
      FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    SELECT * INTO v_item FROM public.content_item WHERE user_id = v_job.user_id AND id = v_job.item_id;
    IF NOT FOUND OR v_item.removed_at IS NOT NULL OR v_item.current_revision_id IS NULL THEN
      UPDATE public.knowledge_grain_job SET state = 'failed', lease_token = NULL, lease_until = NULL,
        error_code = 'GRAIN_TARGET_UNAVAILABLE', updated_at = now() WHERE user_id = v_job.user_id AND item_id = v_job.item_id;
      v_discarded := v_discarded + 1;
      CONTINUE;
    END IF;
    IF v_item.current_revision_id <> v_job.revision_id THEN
      -- Missed transition (should not happen with the trigger): retarget with a fresh budget.
      v_job.revision_id := v_item.current_revision_id; v_job.attempts := 0;
      UPDATE public.knowledge_grain_job SET revision_id = v_job.revision_id, attempts = 0, updated_at = now()
        WHERE user_id = v_job.user_id AND item_id = v_job.item_id;
    END IF;
    IF v_job.attempts >= 5 THEN
      UPDATE public.knowledge_grain_job SET state = 'failed', lease_token = NULL, lease_until = NULL,
        error_code = 'GRAIN_ATTEMPTS_EXHAUSTED', updated_at = now() WHERE user_id = v_job.user_id AND item_id = v_job.item_id;
      v_discarded := v_discarded + 1;
      CONTINUE;
    END IF;
    SELECT left(r.body_text, 8000) INTO v_body FROM public.knowledge_content_revision r
      WHERE r.user_id = v_item.user_id AND r.item_id = v_item.id AND r.id = v_job.revision_id;
    v_title := coalesce((SELECT s.title FROM public.saved_urls s WHERE s.user_id = v_item.user_id AND s.id = v_item.saved_url_id), v_item.title_norm);
    v_token := gen_random_uuid();
    UPDATE public.knowledge_grain_job SET state = 'leased', attempts = attempts + 1, lease_token = v_token,
      lease_until = clock_timestamp() + make_interval(secs => v_lease), error_code = NULL, updated_at = now()
      WHERE user_id = v_job.user_id AND item_id = v_job.item_id;
    INSERT INTO public.knowledge_grain_attempt (user_id, item_id, revision_id, lease_token)
      VALUES (v_job.user_id, v_job.item_id, v_job.revision_id, v_token);
    v_used := v_used + 1;
    v_claimed := v_claimed + 1;
    IF v_user_cap IS NOT NULL THEN
      v_user_used := v_user_used || jsonb_build_object(v_key, (v_user_used ->> v_key)::integer + 1);
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('user_id', v_job.user_id, 'item_id', v_job.item_id,
      'revision_id', v_job.revision_id, 'lease_token', v_token, 'title', coalesce(v_title, ''), 'body', coalesce(v_body, '')));
  END LOOP;
  RETURN jsonb_build_object('jobs', v_out, 'discarded', v_discarded, 'used_today', v_used, 'cap', v_cap,
                            'user_cap', v_user_cap, 'skipped_users', v_skipped_users);
END $function$;

CREATE OR REPLACE FUNCTION public.knowledge_extract_jobs_claim(p_batch_size integer DEFAULT 5, p_lease_seconds integer DEFAULT 120)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job public.knowledge_job; v_token uuid; v_result jsonb:='[]'; v_epoch bigint; v_item public.content_item;
  v_size integer:=least(5,greatest(1,coalesce(p_batch_size,5)));
  v_lease integer:=least(300,greatest(1,coalesce(p_lease_seconds,120)));
begin
  for v_job in
    select j.* from public.knowledge_job j
    where j.kind='extract' and (
      (j.state in ('ready','retry_wait') and j.next_run_at<=clock_timestamp())
      or (j.state='leased' and j.lease_until<=clock_timestamp()))
      and exists(select 1 from public.content_item i where i.user_id=j.user_id and i.id=j.item_id
        and i.url_norm is not null and i.identity_state='resolved')
    order by j.next_run_at,j.id limit v_size for update of j skip locked
  loop
    select * into v_item from public.content_item where user_id=v_job.user_id and id=v_job.item_id;
    select capture_epoch into v_epoch from public.knowledge_capture_account where user_id=v_job.user_id;
    if v_item.id is null or v_item.removed_at is not null or v_epoch is null
      or (v_job.payload->>'candidate_revision_id' is not null and not exists(
        select 1 from public.knowledge_content_revision r where r.user_id=v_job.user_id and r.item_id=v_job.item_id
          and r.id::text=v_job.payload->>'candidate_revision_id'))
    then
      update public.knowledge_job set state='cancelled',lease_token=null,lease_until=null,error_code='EXTRACT_TARGET_UNAVAILABLE'
        where id=v_job.id;
    elsif jsonb_typeof(v_job.payload->'capture_epoch') is distinct from 'number'
      or (v_job.payload->>'capture_epoch') !~ '^(0|[1-9][0-9]{0,15})$' or v_job.payload_version<>1 then
      update public.knowledge_job set state='dead',lease_token=null,lease_until=null,error_code='EXTRACT_PAYLOAD_UNSUPPORTED'
        where id=v_job.id;
    elsif (v_job.payload->>'capture_epoch')::bigint<>v_epoch then
      update public.knowledge_job set state='cancelled',lease_token=null,lease_until=null,error_code='EXTRACT_EPOCH_CHANGED'
        where id=v_job.id;
    elsif v_job.attempts>=5 then
      update public.knowledge_job set state='dead',lease_token=null,lease_until=null,error_code='EXTRACT_ATTEMPTS_EXHAUSTED'
        where id=v_job.id;
    else
      v_token:=gen_random_uuid();
      update public.knowledge_job set state='leased',attempts=attempts+1,
        lease_token=v_token,lease_until=clock_timestamp()+make_interval(secs=>v_lease),error_code=null,
        extract_input_row_version=v_item.row_version,extract_deadline=clock_timestamp()+interval '5 minutes',
        extract_completed_token=null,extract_completed_until=null,extract_published_revision_id=null,extract_result=null
        where id=v_job.id;
      v_result:=v_result||jsonb_build_array(jsonb_build_object('job_id',v_job.id,'lease_token',v_token,'kind','extract'));
    end if;
  end loop;
  return v_result;
end $function$;

CREATE OR REPLACE FUNCTION public.knowledge_score_jobs_claim(p_batch_size integer DEFAULT 5, p_lease_seconds integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job public.knowledge_job; v_token uuid; v_result jsonb:='[]';
  v_size integer:=least(5,greatest(1,coalesce(p_batch_size,5)));
  v_lease integer:=least(60,greatest(1,coalesce(p_lease_seconds,60)));
begin
  for v_job in
    select j.* from public.knowledge_job j
    where j.kind='score' and j.score_recipe='pa-article-quality-2' and (
      (j.state in ('ready','retry_wait') and j.next_run_at<=clock_timestamp())
      or (j.state='leased' and j.lease_until<=clock_timestamp()))
    order by j.next_run_at,j.id limit v_size for update of j skip locked
  loop
    if v_job.revision_id is null or not exists(
      select 1 from public.content_item i join public.knowledge_content_revision r
        on r.user_id=i.user_id and r.item_id=i.id
      where i.user_id=v_job.user_id and i.id=v_job.item_id and i.removed_at is null and r.id=v_job.revision_id
    ) then
      update public.knowledge_job set state='cancelled',lease_token=null,lease_until=null,error_code='SCORE_TARGET_UNAVAILABLE'
        where id=v_job.id;
    elsif v_job.attempts>=5 or v_job.payload_version<>1 then
      update public.knowledge_job set state='dead',lease_token=null,lease_until=null,
        error_code=case when v_job.attempts>=5 then 'SCORE_ATTEMPTS_EXHAUSTED' else 'SCORE_PAYLOAD_UNSUPPORTED' end
        where id=v_job.id;
    else
      v_token:=gen_random_uuid();
      update public.knowledge_job set state='leased',attempts=attempts+1,
        lease_token=v_token,lease_until=clock_timestamp()+make_interval(secs=>v_lease),error_code=null,
        score_completed_token=null,score_completed_until=null,score_result_id=null
        where id=v_job.id;
      v_result:=v_result||jsonb_build_array(jsonb_build_object('job_id',v_job.id,'lease_token',v_token,'kind','score'));
    end if;
  end loop;
  return v_result;
end $function$;

CREATE OR REPLACE FUNCTION public.knowledge_coverage_jobs_claim(p_batch_size integer DEFAULT 5, p_lease_seconds integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_job public.knowledge_job; v_token uuid; v_result jsonb:='[]';
  v_size integer:=least(5,greatest(1,coalesce(p_batch_size,5)));
  v_lease integer:=least(60,greatest(1,coalesce(p_lease_seconds,60)));
begin
  for v_job in
    select j.* from public.knowledge_job j
    where j.kind='score' and j.score_recipe='pa-article-quality-3'
      and exists(select 1 from public.knowledge_capture_account a where a.user_id=j.user_id and a.coverage_enabled) and (
      (j.state in ('ready','retry_wait') and j.next_run_at<=clock_timestamp())
      or (j.state='leased' and j.lease_until<=clock_timestamp()))
    order by j.next_run_at,j.id limit v_size for update of j skip locked
  loop
    if v_job.revision_id is null or not exists(
      select 1 from public.content_item i join public.knowledge_content_revision r
        on r.user_id=i.user_id and r.item_id=i.id
      where i.user_id=v_job.user_id and i.id=v_job.item_id and i.removed_at is null and r.id=v_job.revision_id and i.current_revision_id=r.id
    ) then
      update public.knowledge_job set state='cancelled',lease_token=null,lease_until=null,error_code='SCORE_TARGET_UNAVAILABLE'
        where id=v_job.id;
    elsif v_job.attempts>=5 or v_job.payload_version<>1 then
      update public.knowledge_job set state='dead',lease_token=null,lease_until=null,
        error_code=case when v_job.attempts>=5 then 'SCORE_ATTEMPTS_EXHAUSTED' else 'SCORE_PAYLOAD_UNSUPPORTED' end
        where id=v_job.id;
    else
      v_token:=gen_random_uuid();
      update public.knowledge_job set state='leased',attempts=attempts+1,
        lease_token=v_token,lease_until=clock_timestamp()+make_interval(secs=>v_lease),error_code=null,
        score_completed_token=null,score_completed_until=null,score_result_id=null
        where id=v_job.id;
      v_result:=v_result||jsonb_build_array(jsonb_build_object('job_id',v_job.id,'lease_token',v_token,'kind','score','score_recipe','pa-article-quality-3'));
    end if;
  end loop;
  return v_result;
end $function$;

CREATE OR REPLACE FUNCTION public.knowledge_coverage_enqueue(p_user uuid, p_item uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i public.content_item; changed uuid;
begin
  select * into i from public.content_item where user_id=p_user and id=p_item
    and removed_at is null and current_revision_id is not null for share;
  if not found or not exists(select 1 from public.knowledge_capture_account where user_id=p_user and coverage_enabled)
    then return false; end if;
  if exists(select 1 from public.knowledge_rule_score where user_id=p_user and revision_id=i.current_revision_id
      and normalization_version='available-text-utf8-identity-1'
      and engine_hash='bd3efa3c0b47ff7bce4004d3cd43002d739d85492368f362afe6fcb9d8a64c13'
      and config_hash='19407c7e19a1476addbeeebc6fe21a3fa0a2a8ac021689d3f0f30ba53bcdd700') then return false; end if;
  insert into public.knowledge_job(user_id,item_id,revision_id,kind,score_recipe,dedupe_key)
    values(p_user,p_item,i.current_revision_id,'score','pa-article-quality-3',
      'coverage:pa-article-quality-3:'||i.current_revision_id::text)
    on conflict(user_id,dedupe_key) do update set state='ready',attempts=0,next_run_at=now(),error_code=null
      where knowledge_job.state='cancelled' and knowledge_job.score_recipe='pa-article-quality-3'
        and knowledge_job.revision_id=excluded.revision_id and knowledge_job.item_id=excluded.item_id
    returning id into changed;
  return changed is not null;
end $function$;


DROP FUNCTION IF EXISTS public.account_erase_status_row(public.user_deletion);
DROP FUNCTION IF EXISTS public.account_deletion_request_guard();
DROP FUNCTION IF EXISTS public.account_deletion_self_pending();
DROP TABLE IF EXISTS public.user_deletion;
DROP SCHEMA IF EXISTS account_erase_inner CASCADE;
DROP SCHEMA IF EXISTS account_erase_private CASCADE;

COMMIT;
