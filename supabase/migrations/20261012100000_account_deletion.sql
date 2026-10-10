-- P6-a: account deletion, PA side (second-user design docs/superpowers/specs/2026-10-09-second-user-design.md
-- §8 / I7; plan docs/superpowers/plans/2026-10-10-second-user-p6a.md, 16 Codex audit rounds). Without a
-- row in public.user_deletion every new branch is inert: nobody's behavior changes until an admin begins
-- erasing a specific (non-admin) account.
--   * public.user_deletion            — resumable progress record, kept forever (no FK, no content).
--   * account_erase_private.*         — deletion plan (FK-ordered), exclusions, service exceptions,
--                                       wrapper metadata, settings; never reachable through the API.
--   * account_erase_private.permits   — the narrow deletion channel: the immutable/fence triggers allow a
--                                       DELETE only when pa.erasure_user names the row's owner AND that
--                                       owner is in an erasing step (only account_erase_step sets both).
--   * account_erase_inner.hold(user)  — shared per-user deletion lock + state check, called first by every
--                                       service RPC that takes a user (generic wrappers below) and by the
--                                       credential issuers; account_erase_begin takes the same lock
--                                       exclusively, so issuance and fencing serialize without deadlock.
--   * RESTRICTIVE account_deletion_fence policy on every authenticated-writable table, and a PostgREST
--     pre-request guard (HTTP 410) for the user being erased.
--   * account_erase_begin / _step / _status / _ledger_intent / _record_ledger.
-- Idempotent (safe to apply twice); rollback in supabase/rollbacks/20261012100000_account_deletion.sql.
-- Patched function bodies are the definitions current after 20261011120000 plus the lines marked P6-a (and the
-- erasure branch in the trigger functions); the rollback restores those original definitions verbatim.
BEGIN;

DO $pre$
BEGIN
  IF to_regprocedure('public.access_admin_actor(uuid)') IS NULL OR to_regclass('public.channel_binding') IS NULL
     OR to_regclass('llm_private.usage') IS NULL OR to_regclass('public.knowledge_grain_job') IS NULL
     OR to_regclass('pa_materializer_private.device_grant') IS NULL OR to_regclass('public.audit_log') IS NULL THEN
    RAISE EXCEPTION 'P6A_PREREQUISITES_MISSING: apply the P0-a/P0-d/P0-e migrations first';
  END IF;
END $pre$;

CREATE SCHEMA IF NOT EXISTS account_erase_private;
CREATE SCHEMA IF NOT EXISTS account_erase_inner;   -- never added to PostgREST's exposed schemas
REVOKE ALL ON SCHEMA account_erase_private FROM PUBLIC;
REVOKE ALL ON SCHEMA account_erase_inner FROM PUBLIC;
-- USAGE only so the SECURITY INVOKER wrappers (and every wrapper's hold call) can resolve objects here
-- under the caller's identity; the schema is not exposed, so nothing in it is callable over the API.
GRANT USAGE ON SCHEMA account_erase_inner TO anon, authenticated, service_role;

-- ── progress record ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.user_deletion (
  user_id uuid PRIMARY KEY,                                   -- no FK: the record outlives auth.users
  requested_at timestamptz NOT NULL DEFAULT now(),
  requested_by uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('fenced','drained','brain_cleared','pa_erased','auth_erased','ledger_tombstoned','completed')),
  brain_state text NOT NULL DEFAULT 'unknown' CHECK (brain_state IN ('unknown','never_enrolled','erase_required')),
  ledger_target_epoch bigint CHECK (ledger_target_epoch IS NULL OR ledger_target_epoch >= 1),
  ledger_operation_id uuid,
  ledger_epoch bigint,
  completed_at timestamptz,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  CHECK ((ledger_target_epoch IS NULL) = (ledger_operation_id IS NULL)),
  CHECK (ledger_epoch IS NULL OR ledger_epoch = ledger_target_epoch),
  CHECK ((step = 'completed') = (completed_at IS NOT NULL))
);
ALTER TABLE public.user_deletion ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_deletion FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS account_erase_private.settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  drain_floor interval NOT NULL DEFAULT interval '15 minutes' CHECK (drain_floor >= interval '0')
);
INSERT INTO account_erase_private.settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
CREATE TABLE IF NOT EXISTS account_erase_private.plan (
  ord integer PRIMARY KEY, relation regclass NOT NULL UNIQUE, predicate text NOT NULL CHECK (predicate LIKE '%$1%'));
CREATE TABLE IF NOT EXISTS account_erase_private.exclusion (relation regclass PRIMARY KEY, reason text NOT NULL);
CREATE TABLE IF NOT EXISTS account_erase_private.service_exception (fn regprocedure PRIMARY KEY, reason text NOT NULL);
CREATE TABLE IF NOT EXISTS account_erase_private.wrapped (
  public_fn regprocedure PRIMARY KEY, inner_fn regprocedure NOT NULL UNIQUE,
  security text NOT NULL CHECK (security IN ('definer','invoker')), hold_args text[] NOT NULL, hold_kind text NOT NULL CHECK (hold_kind IN ('user','job')),
  grants text[] NOT NULL);   -- API roles that could execute the original; the wrapper gets exactly these
REVOKE ALL ON ALL TABLES IN SCHEMA account_erase_private FROM PUBLIC, anon, authenticated, service_role;

-- ── the narrow deletion channel ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION account_erase_private.permits(p_owner uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_owner IS NOT NULL
     AND pg_catalog.current_setting('pa.erasure_user', true) = p_owner::text
     AND EXISTS (SELECT 1 FROM public.user_deletion d
                 WHERE d.user_id = p_owner AND d.step IN ('brain_cleared','pa_erased','auth_erased','ledger_tombstoned'))
$$;
-- Owner of a brain_machine_private row; rows owned only through a parent resolve through it. Unknown
-- tables return NULL, which never permits.
CREATE OR REPLACE FUNCTION account_erase_private.brain_row_owner(p_table text, p_row jsonb)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  CASE p_table
  WHEN 'job', 'claim', 'authorization_request', 'feedback', 'jev_grant' THEN RETURN (p_row ->> 'user_id')::uuid;
  WHEN 'result', 'execution' THEN
    RETURN (SELECT j.user_id FROM brain_machine_private.job j WHERE j.id = (p_row ->> 'job_id')::uuid);
  WHEN 'feedback_receipt' THEN
    RETURN (SELECT f.user_id FROM brain_machine_private.feedback f WHERE f.event_id = (p_row ->> 'event_id')::uuid);
  WHEN 'jev_revocation' THEN
    RETURN (SELECT g.user_id FROM brain_machine_private.jev_grant g WHERE g.id = (p_row ->> 'grant_id')::uuid);
  ELSE RETURN NULL;
  END CASE;
END $$;
REVOKE ALL ON FUNCTION account_erase_private.permits(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.brain_row_owner(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ── the per-user deletion hold ──────────────────────────────────────────────────────────────────
-- Always takes the user's deletion lock in SHARE mode (account_erase_begin takes it exclusively first
-- thing), then reports ACCOUNT_DELETION_PENDING only to callers entitled to know the target's state:
-- service_role or a direct database session, the user themselves, or an admin. A plain API caller naming
-- someone else only takes the lock; the wrapped function's own authorization or RLS then answers exactly
-- as for any inaccessible uuid, so this is never a deletion-status oracle. Inside an erase step (GUC set
-- by account_erase_step for this user) it returns without raising so triggers fired by the erase work.
CREATE OR REPLACE FUNCTION account_erase_inner.hold(p_user uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_role text := coalesce(nullif(pg_catalog.current_setting('role', true), 'none'), '');
  v_uid uuid := auth.uid();
BEGIN
  IF p_user IS NULL THEN RETURN; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('account-erase:' || p_user::text, 0));
  IF pg_catalog.current_setting('pa.erasure_user', true) = p_user::text THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = p_user) THEN RETURN; END IF;
  IF v_role NOT IN ('anon', 'authenticated') OR v_uid = p_user
     OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_uid AND p.role = 'admin') THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_PENDING' USING errcode = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION account_erase_inner.hold(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_erase_inner.hold(uuid) TO anon, authenticated, service_role;

-- ── zero-argument predicates for RLS and the PostgREST pre-request hook ─────────────────────────
CREATE OR REPLACE FUNCTION public.account_deletion_self_pending()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = auth.uid())
$$;
CREATE OR REPLACE FUNCTION public.account_deletion_request_guard()
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.account_deletion_self_pending() THEN
    RAISE SQLSTATE 'PT410' USING message = 'ACCOUNT_DELETION_PENDING';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.account_deletion_self_pending() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.account_deletion_request_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.account_deletion_self_pending() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.account_deletion_request_guard() TO anon, authenticated, service_role;

-- ── patched existing functions (bodies are the current definitions plus the marked P6-a lines) ──
CREATE OR REPLACE FUNCTION brain_machine_private.immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
begin
  IF TG_OP = 'DELETE' AND nullif(pg_catalog.current_setting('pa.erasure_user', true), '') IS NOT NULL THEN
    IF account_erase_private.permits(account_erase_private.brain_row_owner(TG_TABLE_NAME, to_jsonb(OLD))) THEN RETURN OLD; END IF;
  END IF;
  raise exception 'BRAIN_IMMUTABLE';
end $function$;

CREATE OR REPLACE FUNCTION public.pa_bridge_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  IF TG_OP = 'DELETE' AND nullif(pg_catalog.current_setting('pa.erasure_user', true), '') IS NOT NULL THEN
    IF account_erase_private.permits(OLD.user_id) THEN RETURN OLD; END IF;
  END IF;
  raise exception 'immutable_record';
end $function$;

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
  IF TG_OP = 'DELETE' AND nullif(pg_catalog.current_setting('pa.erasure_user', true), '') IS NOT NULL THEN
    IF account_erase_private.permits(OLD.user_id) THEN RETURN OLD; END IF;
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
  IF TG_OP = 'DELETE' AND nullif(pg_catalog.current_setting('pa.erasure_user', true), '') IS NOT NULL THEN
    IF account_erase_private.permits(OLD.user_id) THEN RETURN OLD; END IF;
  END IF;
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
  IF TG_OP = 'DELETE' AND nullif(pg_catalog.current_setting('pa.erasure_user', true), '') IS NOT NULL THEN
    IF account_erase_private.permits(OLD.user_id) THEN RETURN OLD; END IF;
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
  IF TG_OP = 'DELETE' AND nullif(pg_catalog.current_setting('pa.erasure_user', true), '') IS NOT NULL THEN
    IF account_erase_private.permits(u) THEN RETURN OLD; END IF;
  END IF;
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
  -- P6-a: the shared deletion hold comes before every other lock (account_erase_begin holds it exclusively).
  PERFORM account_erase_inner.hold(v_uid);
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
  PERFORM account_erase_inner.hold(v_uid); -- P6-a: before channel_binding_lock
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
  PERFORM account_erase_inner.hold(v_user); -- P6-a: resolved without a lock, held before channel_binding_lock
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
declare g pa_materializer_private.device_grant; keys text[]; expected text[]; v_owner uuid;
begin
 -- P6-a: resolve the grant's user without a lock, take the shared deletion hold, then lock and revalidate
 -- the grant row (the wrapped list/snapshot/ack re-take the same shared hold, re-entrantly).
 select user_id into v_owner from pa_materializer_private.device_grant where token_hash=p_token_hash;
 if v_owner is not null then perform account_erase_inner.hold(v_owner); end if;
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
  -- P6-a: the target users live inside tenant_scope.users; every one must be an existing account and is held
  -- (shared, ascending) before the insert, so a principal can never be registered for an account being erased.
  IF p_tenant_scope ? 'users' THEN
    IF jsonb_typeof(p_tenant_scope -> 'users') <> 'array' THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_tenant_scope -> 'users') e
               WHERE jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
    END IF;
    PERFORM account_erase_inner.hold(u) FROM (
      SELECT DISTINCT (e #>> '{}')::uuid AS u FROM jsonb_array_elements(p_tenant_scope -> 'users') e) t ORDER BY u;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_tenant_scope -> 'users') e
               WHERE NOT EXISTS (SELECT 1 FROM auth.users a WHERE a.id = e::uuid)
                  OR EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = e::uuid)) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_DELETION_PENDING');
    END IF;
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
  SELECT * INTO v_row FROM public.api_tokens t WHERE t.token_hash = p_hash AND t.revoked_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = t.user_id);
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
  SELECT * INTO v_row FROM public.service_principal s WHERE s.token_hash = p_hash AND s.revoked_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.user_deletion d WHERE s.tenant_scope -> 'users' ? d.user_id::text);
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
DECLARE n integer; total integer;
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
    unit_price_output bigint, price_version integer, cost_micro_cny bigint, latency_ms integer, user_id uuid)
  -- P6-a: a late write-back for an account being (or already) erased is dropped, never recreated.
  WHERE r.user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = r.user_id);
  GET DIAGNOSTICS n = ROW_COUNT;
  total := jsonb_array_length(p_rows);
  RETURN jsonb_build_object('ok', true, 'inserted', n, 'dropped_deleted', total - n);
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
  IF EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = p_user) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_DELETION_PENDING');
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
    WHERE ((state = 'queued' AND next_run_at <= clock_timestamp()) OR (state = 'leased' AND lease_until <= clock_timestamp()))
      AND NOT EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = knowledge_grain_job.user_id) -- P6-a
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
      and not exists(select 1 from public.user_deletion d where d.user_id=j.user_id) -- P6-a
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
      and not exists(select 1 from public.user_deletion d where d.user_id=j.user_id) -- P6-a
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
      and not exists(select 1 from public.user_deletion d where d.user_id=j.user_id) -- P6-a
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
  -- P6-a: called from a trigger while the caller holds row locks, so check only (never take the hold here);
  -- a row slipping in is removed by the erase sweeps.
  if exists(select 1 from public.user_deletion d where d.user_id=p_user) then return false; end if;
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


-- ── deletion plan (child before parent; same-table edges and DEFERRABLE INITIALLY DEFERRED edges are
--    not ordering constraints: content_item.current_revision_id → knowledge_content_revision and
--    knowledge_legacy_import → content_item are deferred; goals and pa_source_version self-references
--    are deleted by one statement per table) ───────────────────────────────────────────────────────
DELETE FROM account_erase_private.plan;
INSERT INTO account_erase_private.plan (ord, relation, predicate) VALUES
  (10, 'public.activity_events'::regclass, 'user_id = $1'),
  (20, 'public.api_tokens'::regclass, 'user_id = $1'),
  (30, 'public.app_state'::regclass, 'user_id = $1'),
  (40, 'app_state_fence_private.write_context'::regclass, 'user_id = $1'),
  (50, 'public.app_state_operation_receipts'::regclass, 'user_id = $1'),
  (60, 'public.app_state_write_policies'::regclass, 'user_id = $1'),
  (70, 'article_personal_private.note'::regclass, 'user_id = $1'),
  (80, 'public.articles_queue'::regclass, 'user_id = $1'),
  (90, 'public.audit_log'::regclass, 'user_id = $1'),
  (100, 'brain_machine_private.authorization_request'::regclass, 'user_id = $1'),
  (110, 'brain_machine_private.claim'::regclass, 'user_id = $1'),
  (120, 'brain_machine_private.execution'::regclass, 'job_id IN (SELECT j.id FROM brain_machine_private.job j WHERE j.user_id = $1)'),
  (130, 'brain_machine_private.feedback_receipt'::regclass, 'event_id IN (SELECT f.event_id FROM brain_machine_private.feedback f WHERE f.user_id = $1)'),
  (140, 'brain_machine_private.feedback'::regclass, 'user_id = $1'),
  (150, 'brain_machine_private.jev_revocation'::regclass, 'grant_id IN (SELECT g.id FROM brain_machine_private.jev_grant g WHERE g.user_id = $1)'),
  (160, 'brain_machine_private.jev_grant'::regclass, 'user_id = $1'),
  (170, 'brain_machine_private.result'::regclass, 'job_id IN (SELECT j.id FROM brain_machine_private.job j WHERE j.user_id = $1)'),
  (180, 'brain_machine_private.job'::regclass, 'user_id = $1'),
  (190, 'brain_machine_private.runtime_model'::regclass, 'user_id = $1'),
  (200, 'brain_reading_private.account'::regclass, 'user_id = $1'),
  (210, 'brain_reading_private.action_draft'::regclass, 'user_id = $1'),
  (220, 'brain_reading_private.action_receipt'::regclass, 'user_id = $1'),
  (230, 'brain_reading_private.daily_run'::regclass, 'user_id = $1'),
  (240, 'brain_reading_private.event'::regclass, 'user_id = $1'),
  (250, 'brain_reading_private.exposure'::regclass, 'user_id = $1'),
  (260, 'brain_reading_private.plan'::regclass, 'user_id = $1'),
  (270, 'brain_reading_private.policy_operation'::regclass, 'actor = $1'),
  (280, 'brain_reading_private.policy_shadow'::regclass, 'user_id = $1'),
  (290, 'brain_reading_private.reading_action'::regclass, 'user_id = $1'),
  (300, 'public.channel_binding'::regclass, 'user_id = $1'),
  (310, 'public.channel_identities'::regclass, 'user_id = $1'),
  (320, 'public.channel_link_nonce'::regclass, 'user_id = $1'),
  (330, 'public.energy_entries'::regclass, 'user_id = $1'),
  (340, 'public.feature_grant'::regclass, 'user_id = $1'),
  (350, 'public.goal_event_links'::regclass, 'user_id = $1'),
  (360, 'public.goal_task_links'::regclass, 'user_id = $1'),
  (370, 'public.grain'::regclass, 'user_id = $1'),
  (380, 'public.journal_entries'::regclass, 'user_id = $1'),
  (390, 'public.knowledge_action_links'::regclass, 'user_id = $1'),
  (400, 'public.knowledge_capture_account'::regclass, 'user_id = $1'),
  (410, 'public.knowledge_collection_event'::regclass, 'user_id = $1'),
  (420, 'public.knowledge_capture_receipt'::regclass, 'user_id = $1'),
  (430, 'public.knowledge_digest_artifact'::regclass, 'user_id = $1'),
  (440, 'knowledge_digest_private.claim'::regclass, 'user_id = $1'),
  (450, 'knowledge_fence_private.write_context'::regclass, 'user_id = $1'),
  (460, 'public.knowledge_goal_receipt'::regclass, 'user_id = $1'),
  (470, 'public.knowledge_grain_attempt'::regclass, 'user_id = $1'),
  (480, 'public.knowledge_grain_job'::regclass, 'user_id = $1'),
  (490, 'public.knowledge_identity_alias'::regclass, 'user_id = $1'),
  (500, 'public.knowledge_job'::regclass, 'user_id = $1'),
  (510, 'public.knowledge_legacy_cutover_receipt'::regclass, 'user_id = $1'),
  (520, 'public.knowledge_legacy_import'::regclass, 'user_id = $1'),
  (530, 'public.knowledge_legacy_reader_receipt'::regclass, 'user_id = $1'),
  (540, 'public.knowledge_legacy_write_policies'::regclass, 'user_id = $1'),
  (550, 'public.knowledge_materialization_receipt'::regclass, 'user_id = $1'),
  (560, 'public.knowledge_read_policy'::regclass, 'user_id = $1'),
  (570, 'public.knowledge_read_policy_event'::regclass, 'user_id = $1'),
  (580, 'public.knowledge_reader_event'::regclass, 'user_id = $1'),
  (590, 'public.knowledge_reader_state'::regclass, 'user_id = $1'),
  (600, 'public.knowledge_reading_outcome'::regclass, 'user_id = $1'),
  (610, 'public.knowledge_rule_score'::regclass, 'user_id = $1'),
  (620, 'public.knowledge_source_reservation'::regclass, 'user_id = $1'),
  (630, 'public.knowledge_source_month'::regclass, 'user_id = $1'),
  (640, 'public.knowledge_source_policy'::regclass, 'user_id = $1'),
  (650, 'public.knowledge_translation_artifact'::regclass, 'user_id = $1'),
  (660, 'public.knowledge_value_feedback'::regclass, 'user_id = $1'),
  (670, 'public.knowledge_content_revision'::regclass, 'user_id = $1'),
  (680, 'public.life_completion_commands'::regclass, 'user_id = $1'),
  (690, 'public.calendar_events'::regclass, 'user_id = $1'),
  (700, 'public.goals'::regclass, 'user_id = $1'),
  (710, 'llm_private.test_reservation'::regclass, 'actor = $1'),
  (720, 'llm_private.usage'::regclass, 'user_id = $1'),
  (730, 'public.pa_brain_cursor'::regclass, 'user_id = $1'),
  (740, 'public.pa_brain_delivery'::regclass, 'user_id = $1'),
  (750, 'public.pa_brain_result'::regclass, 'user_id = $1'),
  (760, 'public.pa_bridge_grant'::regclass, 'user_id = $1'),
  (770, 'public.pa_bridge_outbox'::regclass, 'user_id = $1'),
  (780, 'public.pa_bridge_rejection'::regclass, 'user_id = $1'),
  (790, 'public.pa_bridge_scope'::regclass, 'user_id = $1'),
  (800, 'pa_lh_private.decision'::regclass, 'user_id = $1'),
  (810, 'pa_lh_private.feedback_event'::regclass, 'user_id = $1'),
  (820, 'pa_lh_private.feedback_state'::regclass, 'user_id = $1'),
  (830, 'pa_lh_private.generation'::regclass, 'user_id = $1'),
  (840, 'pa_lh_private.account'::regclass, 'user_id = $1'),
  (850, 'pa_materializer_private.device_grant'::regclass, 'user_id = $1'),
  (860, 'public.pa_source_link'::regclass, 'user_id = $1'),
  (870, 'public.pa_source_version'::regclass, 'user_id = $1'),
  (880, 'public.profiles'::regclass, 'id = $1'),
  (890, 'public.review_items'::regclass, 'user_id = $1'),
  (900, 'public.review_sessions'::regclass, 'user_id = $1'),
  (910, 'public.reviews'::regclass, 'user_id = $1'),
  (920, 'public.saved_urls'::regclass, 'user_id = $1'),
  (930, 'public.source_asset'::regclass, 'user_id = $1'),
  (940, 'public.content_item'::regclass, 'user_id = $1'),
  (950, 'public.strategic_radar_corpus_documents'::regclass, 'user_id = $1'),
  (960, 'public.strategic_radar_corpus_links'::regclass, 'user_id = $1'),
  (970, 'public.strategic_radar_decisions'::regclass, 'user_id = $1'),
  (980, 'public.strategic_radar_insights'::regclass, 'user_id = $1'),
  (990, 'public.strategic_radar_runs'::regclass, 'user_id = $1'),
  (1000, 'public.strategic_radar_signals'::regclass, 'user_id = $1'),
  (1010, 'public.strategic_radar_snapshots'::regclass, 'user_id = $1'),
  (1020, 'public.tasks'::regclass, 'user_id = $1'),
  (1030, 'public.user_settings'::regclass, 'user_id = $1'),
  (1040, 'public.user_spend_ledger'::regclass, 'user_id = $1'),
  (1050, 'public.user_spend_limit'::regclass, 'user_id = $1'),
  (1060, 'public.workspace_member'::regclass, 'user_id = $1'),
  (1070, 'public.workspace'::regclass, 'owner_id = $1')
;
INSERT INTO account_erase_private.exclusion (relation, reason) VALUES
  ('public.user_deletion'::regclass, 'the deletion record itself; kept forever, no content'),
  ('brain_reading_private.policy'::regclass, 'global policy row; operator_id is ON DELETE SET NULL, not user content'),
  ('llm_private.config_version'::regclass, 'global LLM configuration history (append-only); actor is the admin who saved it')
ON CONFLICT (relation) DO UPDATE SET reason = excluded.reason;

-- ── service functions that must keep working for an account being erased, or handle it themselves ──
INSERT INTO account_erase_private.service_exception (fn, reason)
SELECT f::regprocedure, r FROM (VALUES
  ('public.has_feature(uuid,text)', 'read-only; begin deletes the grants, so it returns false'),
  ('public.spend_status(uuid,text)', 'read-only; begin deletes the limits'),
  ('public.spend_reserve(uuid,text,bigint,uuid,integer)', 'returns ACCOUNT_DELETION_PENDING itself before taking the limit row lock'),
  ('public.knowledge_coverage_enqueue(uuid,uuid)', 'called from a trigger while the caller holds row locks: checks user_deletion without the hold; sweeps remove strays'),
  ('public.admin_register_service_principal(text,text,jsonb,text,uuid)', 'holds every tenant_scope.users target itself before inserting')
) v(f, r)
ON CONFLICT (fn) DO UPDATE SET reason = excluded.reason;

-- ── generic hold wrappers ───────────────────────────────────────────────────────────────────────
-- Every public function that service_role can execute and that takes a uuid user argument
-- (p_user / p_actor / p_user_id / p_owner, the trust-boundary USER_PARAMS) is moved to the unexposed
-- account_erase_inner schema and replaced by a same-signature wrapper that holds each user argument
-- (ascending) before calling it. DEFINER inners lose every API grant (the wrapper has the same owner);
-- INVOKER inners keep theirs so the INVOKER wrapper can call them under the caller's RLS. Already
-- wrapped pairs (account_erase_private.wrapped) are validated and skipped, so a re-run moves nothing.
CREATE OR REPLACE FUNCTION account_erase_private.wrap(p_fn regprocedure, p_hold_kind text, p_job_table regclass)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record; v_names text[]; v_modes "char"[]; v_types oid[]; v_in text[] := '{}'; v_users text[] := '{}';
  v_call text; v_hold text; v_body text; v_grants text[] := '{}'; r text; v_sec text; v_vol text; i integer; v_path text; v_set text := '';
BEGIN
  SELECT p.oid, p.proname, p.prosecdef, p.provolatile, p.provariadic, p.proretset, p.proargnames, p.proargmodes, p.proconfig,
         coalesce(p.proallargtypes, p.proargtypes::oid[]) AS types,
         pg_catalog.pg_get_function_identity_arguments(p.oid) AS ident, pg_catalog.oidvectortypes(p.proargtypes) AS types_only,
         pg_catalog.pg_get_function_arguments(p.oid) AS args,
         pg_catalog.pg_get_function_result(p.oid) AS result
    INTO f FROM pg_catalog.pg_proc p WHERE p.oid = p_fn;
  IF f.provariadic <> 0 THEN RAISE EXCEPTION 'P6A_WRAP_UNSUPPORTED variadic %', p_fn; END IF;
  -- oidvector→oid[] starts at index 0; rebuild 1-based so it lines up with proargnames/proargmodes.
  v_names := f.proargnames; v_types := ARRAY(SELECT pg_catalog.unnest(f.types));
  v_modes := coalesce(f.proargmodes, pg_catalog.array_fill('i'::"char", ARRAY[pg_catalog.cardinality(v_types)]));
  FOR i IN 1 .. coalesce(pg_catalog.cardinality(v_types), 0) LOOP
    IF v_modes[i] IN ('i', 'b') THEN
      IF v_names IS NULL OR coalesce(v_names[i], '') = '' THEN RAISE EXCEPTION 'P6A_WRAP_UNSUPPORTED unnamed argument %', p_fn; END IF;
      v_in := v_in || pg_catalog.quote_ident(v_names[i]);
      IF v_types[i] = 'uuid'::regtype AND v_names[i] IN ('p_user', 'p_actor', 'p_user_id', 'p_owner') THEN
        v_users := v_users || pg_catalog.quote_ident(v_names[i]);
      END IF;
    END IF;
  END LOOP;
  v_call := pg_catalog.format('account_erase_inner.%I(%s)', f.proname, pg_catalog.array_to_string(v_in, ', '));
  IF p_hold_kind = 'user' THEN
    IF pg_catalog.cardinality(v_users) = 0 THEN RAISE EXCEPTION 'P6A_WRAP_NO_USER_ARGUMENT %', p_fn; END IF;
    v_hold := pg_catalog.format('PERFORM account_erase_inner.hold(u) FROM pg_catalog.unnest(ARRAY[%s]::uuid[]) u WHERE u IS NOT NULL ORDER BY u;',
                                pg_catalog.array_to_string(v_users, ', '));
  ELSE
    -- Job-keyed completion: resolve the owner without a lock, hold, then the inner locks and revalidates.
    v_users := ARRAY['p_job_id'];
    v_hold := pg_catalog.format('PERFORM account_erase_inner.hold((SELECT j.user_id FROM %s j WHERE j.id = p_job_id));', p_job_table);
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF pg_catalog.has_function_privilege(r, f.oid, 'EXECUTE') THEN v_grants := v_grants || r; END IF;
  END LOOP;
  EXECUTE pg_catalog.format('ALTER FUNCTION public.%I(%s) SET SCHEMA account_erase_inner', f.proname, f.ident);
  IF f.prosecdef THEN
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION account_erase_inner.%I(%s) FROM PUBLIC, anon, authenticated, service_role', f.proname, f.ident);
  END IF;
  v_sec := CASE WHEN f.prosecdef THEN 'SECURITY DEFINER' ELSE 'SECURITY INVOKER' END;
  -- The wrapper keeps the inner's search_path semantics exactly: a function-level SET on the wrapper would be
  -- inherited by an inner that has none (some rely on the caller's path), so copy the inner's own setting
  -- when it has one and otherwise set nothing. The wrapper body itself names only qualified objects.
  SELECT substr(c, 13) INTO v_path FROM pg_catalog.unnest(f.proconfig) c WHERE c LIKE 'search\_path=%' LIMIT 1;
  IF v_path IS NOT NULL THEN
    v_set := 'SET search_path = ' || CASE WHEN v_path = '""' THEN '''''' ELSE v_path END;
  END IF;
  v_vol := CASE f.provolatile WHEN 's' THEN 'STABLE' WHEN 'i' THEN 'STABLE' ELSE 'VOLATILE' END;
  v_body := CASE WHEN f.proretset THEN pg_catalog.format('RETURN QUERY SELECT * FROM %s;', v_call)
                 ELSE pg_catalog.format('RETURN %s;', v_call) END;
  EXECUTE pg_catalog.format(
    'CREATE FUNCTION public.%I(%s) RETURNS %s LANGUAGE plpgsql %s %s %s AS $w$ BEGIN %s %s END $w$',
    f.proname, f.args, f.result, v_vol, v_sec, v_set, v_hold, v_body);
  -- Supabase default privileges grant EXECUTE on every new function to anon/authenticated/service_role
  -- directly (not through PUBLIC): revoke all of them, then grant back exactly what the original had.
  EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated, service_role', f.proname, f.ident);
  FOREACH r IN ARRAY v_grants LOOP
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION public.%I(%s) TO %I', f.proname, f.ident, r);
  END LOOP;
  EXECUTE pg_catalog.format('COMMENT ON FUNCTION public.%I(%s) IS %L', f.proname, f.ident,
    'P6-a deletion hold wrapper (account_erase_private.wrapped); implementation: account_erase_inner.' || f.proname);
  INSERT INTO account_erase_private.wrapped (public_fn, inner_fn, security, hold_args, hold_kind, grants)
  VALUES (pg_catalog.format('public.%I(%s)', f.proname, f.types_only)::regprocedure,
          f.oid::regprocedure,
          CASE WHEN f.prosecdef THEN 'definer' ELSE 'invoker' END, v_users, p_hold_kind, v_grants);
END $$;
REVOKE ALL ON FUNCTION account_erase_private.wrap(regprocedure, text, regclass) FROM PUBLIC, anon, authenticated, service_role;

-- Validation of an existing pair: the inner exists with the same identity, the wrapper's security mode
-- matches the record and its body calls the hold.
CREATE OR REPLACE FUNCTION account_erase_private.wrapped_pair_ok(p_public regprocedure)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM account_erase_private.wrapped w
      JOIN pg_catalog.pg_proc o ON o.oid = w.public_fn
      JOIN pg_catalog.pg_proc i ON i.oid = w.inner_fn
     WHERE w.public_fn = p_public
       AND i.pronamespace = 'account_erase_inner'::regnamespace AND o.pronamespace = 'public'::regnamespace
       AND o.proname = i.proname
       AND pg_catalog.pg_get_function_identity_arguments(o.oid) = pg_catalog.pg_get_function_identity_arguments(i.oid)
       AND o.prosecdef = (w.security = 'definer') AND i.prosecdef = o.prosecdef
       AND pg_catalog.strpos(o.prosrc, 'account_erase_inner.hold(') > 0
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(ARRAY['anon', 'authenticated', 'service_role']) r
                        WHERE pg_catalog.has_function_privilege(r, o.oid, 'EXECUTE') <> (r = ANY (w.grants)))
       AND (w.security = 'invoker' OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(ARRAY['anon', 'authenticated', 'service_role']) r
                        WHERE pg_catalog.has_function_privilege(r, i.oid, 'EXECUTE'))))
$$;
REVOKE ALL ON FUNCTION account_erase_private.wrapped_pair_ok(regprocedure) FROM PUBLIC, anon, authenticated, service_role;

DO $wrap$
DECLARE f record;
BEGIN
  FOR f IN SELECT w.public_fn FROM account_erase_private.wrapped w LOOP
    IF NOT account_erase_private.wrapped_pair_ok(f.public_fn) THEN RAISE EXCEPTION 'P6A_WRAPPED_PAIR_INVALID %', f.public_fn; END IF;
  END LOOP;
  FOR f IN
    SELECT p.oid::regprocedure AS fn FROM pg_catalog.pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
       AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
       AND EXISTS (SELECT 1 FROM pg_catalog.generate_subscripts(p.proargtypes::oid[], 1) k
                    WHERE p.proargnames[k + 1] IN ('p_user', 'p_actor', 'p_user_id', 'p_owner') AND (p.proargtypes::oid[])[k] = 'uuid'::regtype)
       AND NOT EXISTS (SELECT 1 FROM account_erase_private.service_exception e WHERE e.fn = p.oid)
       AND NOT EXISTS (SELECT 1 FROM account_erase_private.wrapped w WHERE w.public_fn = p.oid)
       AND p.proname NOT LIKE 'account\_%'
     ORDER BY p.oid
  LOOP
    PERFORM account_erase_private.wrap(f.fn, 'user', NULL);
  END LOOP;
  -- Worker completions keyed by job id (no user argument): same wrapper, owner resolved from the job.
  FOR f IN
    SELECT v.fn::regprocedure AS fn FROM (VALUES
      ('public.knowledge_extract_job_complete(uuid,uuid,jsonb)'),
      ('public.knowledge_score_job_complete(uuid,uuid,jsonb)'),
      ('public.knowledge_coverage_job_complete(uuid,uuid,jsonb)')) v(fn)
     WHERE NOT EXISTS (SELECT 1 FROM account_erase_private.wrapped w WHERE w.public_fn = v.fn::regprocedure)
  LOOP
    PERFORM account_erase_private.wrap(f.fn, 'job', 'public.knowledge_job'::regclass);
  END LOOP;
END $wrap$;

-- ── begin: fence the account (admin; one transaction; the exclusive deletion lock comes first) ──
CREATE OR REPLACE FUNCTION public.account_erase_begin(p_user uuid, p_actor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '10s' AS $$
DECLARE
  v_actor uuid := public.access_admin_actor(p_actor);
  v_row public.user_deletion;
  v_grants text[];
  v_counts jsonb := '{}'::jsonb;
  n integer;
BEGIN
  IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  IF p_user = v_actor THEN RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_ERASE_SELF_FORBIDDEN'); END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user AND p.role = 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_ERASE_OWNER_FORBIDDEN');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-erase:' || p_user::text, 0));
  SELECT * INTO v_row FROM public.user_deletion d WHERE d.user_id = p_user;
  IF FOUND THEN RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true, 'existing', true); END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user) THEN RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_NOT_FOUND'); END IF;
  -- Workspace relationships are out of scope (design §3.2: B never owns or joins one). Erasing one would
  -- cascade into other users' memberships and content, bypassing the per-row owner checks.
  IF EXISTS (SELECT 1 FROM public.workspace w WHERE w.owner_id = p_user)
     OR EXISTS (SELECT 1 FROM public.workspace_member m WHERE m.user_id = p_user)
     OR EXISTS (SELECT 1 FROM public.content_item i WHERE i.user_id = p_user AND i.workspace_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.grain g WHERE g.user_id = p_user AND g.workspace_id IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_ERASE_WORKSPACE_UNSUPPORTED');
  END IF;
  SELECT coalesce(array_agg(g.feature ORDER BY g.feature), '{}') INTO v_grants FROM public.feature_grant g WHERE g.user_id = p_user;
  INSERT INTO public.user_deletion (user_id, requested_by, step, detail)
    VALUES (p_user, v_actor, 'fenced', jsonb_build_object('grants_at_begin', to_jsonb(v_grants)))
    RETURNING * INTO v_row;
  INSERT INTO public.audit_log (user_id, event, payload) VALUES (v_actor, 'account.erase_begun', jsonb_build_object('user_id', p_user));
  -- Credentials and access, all at once.
  UPDATE public.api_tokens SET revoked_at = now() WHERE user_id = p_user AND revoked_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('api_tokens_revoked', n);
  UPDATE public.service_principal s
     SET tenant_scope = jsonb_set(s.tenant_scope, '{users}',
           coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(s.tenant_scope -> 'users') e WHERE e #>> '{}' <> p_user::text), '[]'::jsonb))
   WHERE s.tenant_scope -> 'users' ? p_user::text;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('principal_scopes_cleaned', n);
  -- A principal left with no tenant at all is revoked too (it can no longer act for anyone).
  UPDATE public.service_principal s SET revoked_at = now()
   WHERE s.revoked_at IS NULL AND jsonb_typeof(s.tenant_scope -> 'users') = 'array' AND jsonb_array_length(s.tenant_scope -> 'users') = 0;
  DELETE FROM public.feature_grant WHERE user_id = p_user;
  DELETE FROM public.user_spend_limit WHERE user_id = p_user;
  DELETE FROM public.channel_binding WHERE user_id = p_user;
  DELETE FROM public.channel_link_nonce WHERE user_id = p_user;
  UPDATE pa_materializer_private.device_grant SET revoked_at = now() WHERE user_id = p_user AND revoked_at IS NULL;
  INSERT INTO brain_machine_private.jev_revocation (grant_id, revoked_at)
    SELECT g.id, now() FROM brain_machine_private.jev_grant g
     WHERE g.user_id = p_user AND g.expires_at > now()
       AND NOT EXISTS (SELECT 1 FROM brain_machine_private.jev_revocation r WHERE r.grant_id = g.id);
  -- Auth: a finite ban (Supabase Auth reads banned_until as Go time.Time; infinity cannot be loaded) and
  -- every session/refresh token removed. Local harnesses without these objects skip them.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'banned_until') THEN
    EXECUTE 'UPDATE auth.users SET banned_until = now() + interval ''100 years'' WHERE id = $1' USING p_user;
  END IF;
  IF to_regclass('auth.refresh_tokens') IS NOT NULL THEN EXECUTE 'DELETE FROM auth.refresh_tokens WHERE user_id = $1::text' USING p_user; END IF;
  IF to_regclass('auth.sessions') IS NOT NULL THEN EXECUTE 'DELETE FROM auth.sessions WHERE user_id = $1' USING p_user; END IF;
  -- Leases: every leased/runnable job of this user stops; completions then lose their lease.
  -- Queued rows are retired too, not only leased ones: a claim whose eligibility pass ran before this
  -- commit then either finds the row already retired (its FOR UPDATE re-check fails) or holds the row
  -- lock first, in which case this UPDATE waits and re-checks the now-leased row and retires it.
  UPDATE public.knowledge_grain_job SET state = 'failed', lease_token = NULL, lease_until = NULL,
         error_code = 'ACCOUNT_DELETION', updated_at = now()
   WHERE user_id = p_user AND state IN ('queued', 'leased');
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('grain_jobs_retired', n);
  UPDATE public.knowledge_job SET state = 'cancelled', lease_token = NULL, lease_until = NULL, error_code = 'ACCOUNT_DELETION'
   WHERE user_id = p_user AND state IN ('ready', 'leased', 'retry_wait');
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('jobs_cancelled', n);
  UPDATE public.user_deletion SET detail = detail || jsonb_build_object('fence', v_counts) WHERE user_id = p_user RETURNING * INTO v_row;
  RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true, 'existing', false);
END $$;
REVOKE ALL ON FUNCTION public.account_erase_begin(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.account_erase_begin(uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.account_erase_status_row(p_row public.user_deletion)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('user_id', p_row.user_id, 'step', p_row.step, 'brain_state', p_row.brain_state,
    'requested_at', p_row.requested_at, 'ledger_target_epoch', p_row.ledger_target_epoch,
    'ledger_operation_id', p_row.ledger_operation_id, 'ledger_epoch', p_row.ledger_epoch,
    'completed_at', p_row.completed_at, 'detail', p_row.detail)
$$;
REVOKE ALL ON FUNCTION public.account_erase_status_row(public.user_deletion) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.account_erase_status(p_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row public.user_deletion;
BEGIN
  SELECT * INTO v_row FROM public.user_deletion d WHERE d.user_id = p_user;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.account_erase_status(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_erase_status(uuid) TO service_role;

-- One sweep over the plan for p_user (caller has set pa.erasure_user). Returns {relation: deleted rows}.
CREATE OR REPLACE FUNCTION account_erase_private.sweep(p_user uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; n bigint; v_out jsonb := '{}'::jsonb;
BEGIN
  FOR r IN SELECT ord, relation, predicate FROM account_erase_private.plan ORDER BY ord LOOP
    EXECUTE pg_catalog.format('DELETE FROM %s WHERE %s', r.relation, r.predicate) USING p_user;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN v_out := v_out || jsonb_build_object(r.relation::text, n); END IF;
  END LOOP;
  RETURN v_out;
END $$;
-- Rows still matching the plan for p_user (0 everywhere after a complete sweep).
CREATE OR REPLACE FUNCTION account_erase_private.remaining(p_user uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; n bigint; v_out jsonb := '{}'::jsonb;
BEGIN
  FOR r IN SELECT relation, predicate FROM account_erase_private.plan ORDER BY ord LOOP
    EXECUTE pg_catalog.format('SELECT count(*) FROM %s WHERE %s', r.relation, r.predicate) INTO n USING p_user;
    IF n > 0 THEN v_out := v_out || jsonb_build_object(r.relation::text, n); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.service_principal s WHERE s.tenant_scope -> 'users' ? p_user::text) THEN
    v_out := v_out || jsonb_build_object('public.service_principal.tenant_scope', 1);
  END IF;
  RETURN v_out;
END $$;
-- Admin-owned audit rows that point at p_user: identifying fields replaced, scopes filtered. The
-- account.erase_begun row is the deletion record and keeps the uuid.
CREATE OR REPLACE FUNCTION account_erase_private.redact_audit(p_user uuid, p_external_ids text[])
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer;
BEGIN
  UPDATE public.audit_log a SET payload =
      CASE WHEN a.payload ? 'tenant_scope' AND a.payload -> 'tenant_scope' ? 'users' THEN
        jsonb_set(a.payload, '{tenant_scope,users}',
          coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(a.payload -> 'tenant_scope' -> 'users') e WHERE e #>> '{}' <> p_user::text), '[]'::jsonb))
      ELSE a.payload END
   WHERE a.user_id <> p_user AND a.event <> 'account.erase_begun' AND a.payload -> 'tenant_scope' -> 'users' ? p_user::text;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.audit_log a SET payload = a.payload
        || CASE WHEN a.payload ? 'user_id' THEN jsonb_build_object('user_id', 'erased') ELSE '{}'::jsonb END
        || CASE WHEN a.payload ? 'external_id' THEN jsonb_build_object('external_id', 'erased') ELSE '{}'::jsonb END
   WHERE a.user_id <> p_user AND a.event <> 'account.erase_begun'
     AND (a.payload ->> 'user_id' = p_user::text OR (a.payload ->> 'external_id') = ANY (coalesce(p_external_ids, '{}')));
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION account_erase_private.sweep(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.remaining(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.redact_audit(uuid, text[]) FROM PUBLIC, anon, authenticated, service_role;

-- ── step: advance to p_step (service only; idempotent; exclusive deletion lock) ─────────────────
CREATE OR REPLACE FUNCTION public.account_erase_step(p_user uuid, p_step text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '10s' AS $$
DECLARE
  v_row public.user_deletion;
  v_order text[] := ARRAY['fenced','drained','brain_cleared','pa_erased','auth_erased','ledger_tombstoned','completed'];
  v_cur integer; v_target integer;
  v_floor interval;
  v_deleted jsonb; v_late jsonb; v_left jsonb; v_ext text[]; v_redacted integer;
BEGIN
  IF p_user IS NULL OR p_step IS NULL OR NOT (p_step = ANY (v_order)) THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-erase:' || p_user::text, 0));
  SELECT * INTO v_row FROM public.user_deletion d WHERE d.user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  v_cur := array_position(v_order, v_row.step); v_target := array_position(v_order, p_step);
  IF v_target <= v_cur THEN RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true, 'already', true); END IF;
  IF v_target <> v_cur + 1 THEN
    RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'STEP_OUT_OF_ORDER');
  END IF;

  IF p_step = 'drained' THEN
    SELECT drain_floor INTO v_floor FROM account_erase_private.settings WHERE id;
    IF now() < v_row.requested_at + v_floor
       OR EXISTS (SELECT 1 FROM public.knowledge_grain_job WHERE user_id = p_user AND state = 'leased' AND lease_until > now())
       OR EXISTS (SELECT 1 FROM public.knowledge_job WHERE user_id = p_user AND state = 'leased' AND lease_until > now()) THEN
      RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'DRAIN_WAIT',
        'retry_after', greatest(1, ceil(extract(epoch FROM (v_row.requested_at + v_floor - now())))::integer));
    END IF;

  ELSIF p_step = 'brain_cleared' THEN
    -- Only durable evidence of "never enrolled" lets the erase continue (P6-b handles enrolled users).
    IF EXISTS (SELECT 1 FROM brain_machine_private.job WHERE user_id = p_user)
       OR EXISTS (SELECT 1 FROM brain_reading_private.account WHERE user_id = p_user)
       OR EXISTS (SELECT 1 FROM public.pa_bridge_grant WHERE user_id = p_user)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(v_row.detail -> 'grants_at_begin', '[]'::jsonb)) f WHERE f LIKE 'brain\_%')
       OR EXISTS (SELECT 1 FROM public.audit_log a WHERE a.event = 'access.feature_granted'
                    AND a.payload ->> 'user_id' = p_user::text AND a.payload ->> 'feature' LIKE 'brain\_%') THEN
      UPDATE public.user_deletion SET brain_state = 'erase_required' WHERE user_id = p_user RETURNING * INTO v_row;
      RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'BRAIN_ERASE_REQUIRED');
    END IF;
    UPDATE public.user_deletion SET brain_state = 'never_enrolled' WHERE user_id = p_user;

  ELSIF p_step = 'pa_erased' THEN
    IF v_row.brain_state <> 'never_enrolled' THEN
      RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'BRAIN_ERASE_REQUIRED');
    END IF;
    PERFORM pg_catalog.set_config('pa.erasure_user', p_user::text, true);
    -- The user's channel ids are read here, before the sweep deletes them, only to redact admin audit rows.
    SELECT coalesce(array_agg(DISTINCT c.external_id), '{}') INTO v_ext FROM public.channel_identities c WHERE c.user_id = p_user;
    v_deleted := account_erase_private.sweep(p_user);
    v_redacted := account_erase_private.redact_audit(p_user, v_ext);
    v_left := account_erase_private.remaining(p_user);
    IF v_left <> '{}'::jsonb THEN RAISE EXCEPTION 'ACCOUNT_ERASE_INCOMPLETE %', v_left; END IF;
    UPDATE public.user_deletion SET detail = detail || jsonb_build_object('pa_erased', v_deleted, 'audit_redacted', v_redacted,
           'external_id_count', cardinality(v_ext)) WHERE user_id = p_user;

  ELSIF p_step = 'auth_erased' THEN
    PERFORM pg_catalog.set_config('pa.erasure_user', p_user::text, true);
    v_late := account_erase_private.sweep(p_user);           -- rows written after pa_erased (NO ACTION children)
    DELETE FROM public.profiles WHERE id = p_user;
    DELETE FROM auth.users WHERE id = p_user;
    UPDATE public.user_deletion SET detail = detail || jsonb_build_object('late_rows_before_auth', v_late) WHERE user_id = p_user;

  ELSIF p_step = 'ledger_tombstoned' THEN
    RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'LEDGER_RECORD_REQUIRED');

  ELSIF p_step = 'completed' THEN
    PERFORM pg_catalog.set_config('pa.erasure_user', p_user::text, true);
    v_late := account_erase_private.sweep(p_user);
    PERFORM account_erase_private.redact_audit(p_user, '{}');
    UPDATE public.service_principal s
       SET tenant_scope = jsonb_set(s.tenant_scope, '{users}',
             coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(s.tenant_scope -> 'users') e WHERE e #>> '{}' <> p_user::text), '[]'::jsonb))
     WHERE s.tenant_scope -> 'users' ? p_user::text;
    v_left := account_erase_private.remaining(p_user);
    IF v_left <> '{}'::jsonb OR EXISTS (SELECT 1 FROM auth.users WHERE id = p_user) THEN
      RAISE EXCEPTION 'ACCOUNT_ERASE_INCOMPLETE %', v_left;
    END IF;
    UPDATE public.user_deletion SET completed_at = now(), step = 'completed',
           detail = detail || jsonb_build_object('late_rows_before_completion', v_late) WHERE user_id = p_user;
  END IF;

  UPDATE public.user_deletion SET step = p_step WHERE user_id = p_user RETURNING * INTO v_row;
  RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.account_erase_step(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_erase_step(uuid, text) TO service_role;

-- Ledger tombstone, two phases. The intent (target epoch + a fresh UUID operation id) is persisted once
-- and returned unchanged on every retry, so a lost acknowledgement replays the identical operation.
CREATE OR REPLACE FUNCTION public.account_erase_ledger_intent(p_user uuid, p_target_epoch bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row public.user_deletion;
BEGIN
  IF p_user IS NULL OR p_target_epoch IS NULL OR p_target_epoch < 1 THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-erase:' || p_user::text, 0));
  SELECT * INTO v_row FROM public.user_deletion d WHERE d.user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.step <> 'auth_erased' THEN RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'STEP_OUT_OF_ORDER'); END IF;
  IF v_row.ledger_target_epoch IS NULL THEN
    UPDATE public.user_deletion SET ledger_target_epoch = p_target_epoch, ledger_operation_id = gen_random_uuid()
     WHERE user_id = p_user RETURNING * INTO v_row;
  END IF;
  RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true);
END $$;
CREATE OR REPLACE FUNCTION public.account_erase_record_ledger(p_user uuid, p_epoch bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row public.user_deletion;
BEGIN
  IF p_user IS NULL OR p_epoch IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-erase:' || p_user::text, 0));
  SELECT * INTO v_row FROM public.user_deletion d WHERE d.user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.step IN ('ledger_tombstoned', 'completed') AND v_row.ledger_epoch = p_epoch THEN
    RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true, 'already', true);
  END IF;
  IF v_row.step <> 'auth_erased' OR v_row.ledger_target_epoch IS DISTINCT FROM p_epoch THEN
    RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'LEDGER_EPOCH_MISMATCH');
  END IF;
  UPDATE public.user_deletion SET ledger_epoch = p_epoch, step = 'ledger_tombstoned' WHERE user_id = p_user RETURNING * INTO v_row;
  RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.account_erase_ledger_intent(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.account_erase_record_ledger(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_erase_ledger_intent(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.account_erase_record_ledger(uuid, bigint) TO service_role;

INSERT INTO account_erase_private.service_exception (fn, reason)
SELECT f::regprocedure, 'the deletion process itself' FROM (VALUES
  ('public.account_erase_begin(uuid,uuid)'), ('public.account_erase_step(uuid,text)'), ('public.account_erase_status(uuid)'),
  ('public.account_erase_ledger_intent(uuid,bigint)'), ('public.account_erase_record_ledger(uuid,bigint)')) v(f)
ON CONFLICT (fn) DO UPDATE SET reason = excluded.reason;

-- ── direct-write fence: RESTRICTIVE policy on every authenticated-writable table ────────────────
DO $fence$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.oid::regclass AS rel, c.relrowsecurity FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'auth', 'storage', 'supabase_migrations')
       AND n.nspname NOT LIKE 'pg\_%'
       AND (pg_catalog.has_table_privilege('authenticated', c.oid, 'INSERT') OR pg_catalog.has_table_privilege('authenticated', c.oid, 'UPDATE')
            OR pg_catalog.has_table_privilege('authenticated', c.oid, 'DELETE'))
  LOOP
    IF NOT t.relrowsecurity THEN RAISE EXCEPTION 'P6A_AUTHENTICATED_WRITABLE_WITHOUT_RLS %', t.rel; END IF;
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS account_deletion_fence ON %s', t.rel);
    EXECUTE pg_catalog.format('CREATE POLICY account_deletion_fence ON %s AS RESTRICTIVE FOR ALL TO authenticated USING (NOT public.account_deletion_self_pending()) WITH CHECK (NOT public.account_deletion_self_pending())', t.rel);
  END LOOP;
END $fence$;

-- ── PostgREST pre-request guard (HTTP 410 for the account being erased) ─────────────────────────
DO $prerequest$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticator') THEN
    EXECUTE 'ALTER ROLE authenticator SET pgrst.db_pre_request = ''public.account_deletion_request_guard''';
    PERFORM pg_catalog.pg_notify('pgrst', 'reload config');
  END IF;
END $prerequest$;

-- ── post-checks ─────────────────────────────────────────────────────────────────────────────────
DO $post$
DECLARE n integer;
BEGIN
  IF (SELECT count(*) FROM account_erase_private.plan) < 100 THEN RAISE EXCEPTION 'P6A_POST: plan too small'; END IF;
  SELECT count(*) INTO n FROM account_erase_private.wrapped w WHERE NOT account_erase_private.wrapped_pair_ok(w.public_fn);
  IF n > 0 THEN RAISE EXCEPTION 'P6A_POST: % invalid wrapper pairs', n; END IF;
  IF pg_catalog.has_function_privilege('anon', 'account_erase_private.permits(uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role', 'account_erase_private.permits(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'P6A_POST: permits is executable by an API role';
  END IF;
  IF pg_catalog.has_function_privilege('authenticated', 'public.account_erase_step(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'P6A_POST: account_erase_step executable by authenticated';
  END IF;
END $post$;

COMMIT;
