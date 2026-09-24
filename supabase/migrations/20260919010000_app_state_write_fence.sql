-- R42: default-off, per-account/key legacy writer fence. Requires revision and
-- operation-receipt migrations. Apply as the existing RPC's migration owner.
-- Rollback retains this fence, the v2 RPC, revisions, and immutable receipts.
BEGIN;

-- CREATE OR REPLACE preserves ownership. A mismatched migration role must fail
-- rather than install a definer unable to access its private context table.
DO $$
BEGIN
  IF (SELECT proowner FROM pg_catalog.pg_proc
      WHERE oid = 'public.app_state_apply_operation(uuid,text,uuid,uuid,boolean,jsonb)'::regprocedure)
      <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
    OR current_user IN ('anon', 'authenticated', 'service_role') THEN
    RAISE EXCEPTION 'app_state fence requires the operation RPC migration owner' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS app_state_fence_private;
REVOKE ALL ON SCHEMA app_state_fence_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.app_state_write_policies (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key IN ('project-priority-v2', 'milestones')),
  minimum_protocol text NOT NULL DEFAULT 'cas-v2' CHECK (minimum_protocol = 'cas-v2'),
  policy_version integer NOT NULL DEFAULT 1 CHECK (policy_version = 1),
  activated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, key)
);
ALTER TABLE public.app_state_write_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_state_write_policies FROM PUBLIC, anon, authenticated, service_role;

-- No function for setting context is exposed. Only the existing v2 operation
-- RPC inserts it, immediately around state DML. Neither GUCs nor current_user
-- prove that a state write came from v2: other definer RPCs also run as owner.
CREATE TABLE IF NOT EXISTS app_state_fence_private.write_context (
  transaction_id xid8 NOT NULL,
  user_id uuid NOT NULL,
  key text NOT NULL CHECK (key IN ('project-priority-v2', 'milestones')),
  operation_id uuid NOT NULL,
  request jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(request) = 'object'),
  PRIMARY KEY (transaction_id, user_id, key)
);
ALTER TABLE app_state_fence_private.write_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_state_fence_private.write_context FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_state_fence_private.guard_policy()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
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
$$;
REVOKE ALL ON FUNCTION app_state_fence_private.guard_policy() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER app_state_write_policy_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.app_state_write_policies
FOR EACH ROW EXECUTE FUNCTION app_state_fence_private.guard_policy();
CREATE OR REPLACE TRIGGER app_state_write_policy_no_truncate
BEFORE TRUNCATE ON public.app_state_write_policies
FOR EACH STATEMENT EXECUTE FUNCTION app_state_fence_private.guard_policy();

-- Admin-only convenience entrypoint. INVOKER and no application execute/table
-- grants: even service_role cannot activate. Direct admin INSERT is guarded too.
CREATE OR REPLACE FUNCTION public.activate_app_state_write_fence(p_user_id uuid, p_key text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog
AS $$
BEGIN
  IF p_user_id IS NULL OR p_key IS NULL OR p_key NOT IN ('milestones', 'project-priority-v2') THEN
    RAISE EXCEPTION 'invalid app_state policy arguments' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.app_state_write_policies(user_id, key) VALUES (p_user_id, p_key)
    ON CONFLICT (user_id, key) DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.activate_app_state_write_fence(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION app_state_fence_private.guard_write()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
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
$$;
REVOKE ALL ON FUNCTION app_state_fence_private.guard_write() FROM PUBLIC, anon, authenticated, service_role;
-- Sort before refresh_revision so matching the original UPDATE revision is
-- explicit; revision generation and its grants/ownership are unchanged.
CREATE OR REPLACE TRIGGER app_state_00_write_fence
BEFORE INSERT OR UPDATE OR DELETE ON public.app_state
FOR EACH ROW EXECUTE FUNCTION app_state_fence_private.guard_write();
CREATE OR REPLACE TRIGGER app_state_write_fence_no_truncate
BEFORE TRUNCATE ON public.app_state
FOR EACH STATEMENT EXECUTE FUNCTION app_state_fence_private.guard_write();

CREATE OR REPLACE FUNCTION public.app_state_apply_operation(
  p_user_id uuid, p_key text, p_operation_id uuid,
  p_expected_revision uuid, p_create_only boolean, p_value jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  v_request jsonb;
  v_receipt public.app_state_operation_receipts%ROWTYPE;
  v_state public.app_state%ROWTYPE;
  v_result jsonb;
  v_outcome text;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'app_state fence requires read committed' USING ERRCODE = '0A000';
  END IF;
  IF p_user_id IS NULL OR p_operation_id IS NULL OR p_key IS NULL
    OR p_key NOT IN ('project-priority-v2', 'milestones')
    OR p_create_only IS NULL
    OR (p_create_only AND p_expected_revision IS NOT NULL)
    OR (NOT p_create_only AND p_expected_revision IS NULL)
    OR p_value IS NULL OR p_value = 'null'::jsonb THEN
    RAISE EXCEPTION 'invalid app_state operation arguments' USING ERRCODE = '22023';
  END IF;
  v_request := pg_catalog.jsonb_build_object(
    'create_only', p_create_only, 'expected_revision', p_expected_revision, 'value', p_value);

  -- Hash collisions only serialize distinct operations. Full PK and JSONB
  -- equality below determine identity; caller hashes/timestamps are not used.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array(p_user_id, p_key, p_operation_id)::text, 0));
  SELECT * INTO v_receipt FROM public.app_state_operation_receipts
    WHERE user_id = p_user_id AND key = p_key AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_receipt.request = v_request THEN
      RETURN pg_catalog.jsonb_build_object('outcome', v_receipt.outcome, 'replayed', true, 'state', v_receipt.result);
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'operation_conflict', 'replayed', false, 'state', NULL);
  END IF;

  -- This row is private and transaction-bound, not a service-role GUC. The
  -- row trigger consumes it only for the exact request. No callable setter.
  INSERT INTO app_state_fence_private.write_context(transaction_id, user_id, key, operation_id, request)
    VALUES (pg_catalog.pg_current_xact_id(), p_user_id, p_key, p_operation_id, v_request);

  IF p_create_only THEN
    -- Catch only the target key collision, never unrelated constraint failures.
    INSERT INTO public.app_state(user_id, key, value, updated_at)
      VALUES (p_user_id, p_key, p_value, pg_catalog.now())
      ON CONFLICT (user_id, key) DO NOTHING RETURNING * INTO v_state;
  ELSE
    UPDATE public.app_state SET value = p_value, updated_at = pg_catalog.now()
      WHERE user_id = p_user_id AND key = p_key AND state_revision = p_expected_revision
      RETURNING * INTO v_state;
  END IF;
  IF FOUND THEN
    v_outcome := 'applied';
    v_result := pg_catalog.to_jsonb(v_state);
  ELSE
    v_outcome := 'state_conflict';
    v_result := NULL;
  END IF;
  -- Clean up no-match UPDATE / ON CONFLICT DO NOTHING as well as applied
  -- writes. Preserve the state-DML FOUND result above before issuing DELETE.
  DELETE FROM app_state_fence_private.write_context
    WHERE transaction_id = pg_catalog.pg_current_xact_id()
      AND user_id = p_user_id AND key = p_key AND operation_id = p_operation_id;
  -- No exception handler: a receipt failure rolls back the state write too.
  INSERT INTO public.app_state_operation_receipts(user_id, key, operation_id, request, outcome, result)
    VALUES (p_user_id, p_key, p_operation_id, v_request, v_outcome, v_result);
  RETURN pg_catalog.jsonb_build_object('outcome', v_outcome, 'replayed', false, 'state', v_result);
END;
$$;
REVOKE ALL ON FUNCTION public.app_state_apply_operation(uuid, text, uuid, uuid, boolean, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.app_state_apply_operation(uuid, text, uuid, uuid, boolean, jsonb) TO service_role;
COMMIT;
