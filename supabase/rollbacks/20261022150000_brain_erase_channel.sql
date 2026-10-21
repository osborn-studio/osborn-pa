-- Rollback of 20261022150000_brain_erase_channel.sql. Refuses while any Brain erase is in flight or done
-- (the old brain_state check cannot represent erase_pending / erased). The shared defensive objects
-- (job.spend_reservation_id, job.attempt, brain_machine_private.usage, the 'tenant_erasing' error code, the
-- brain_row_owner usage branch) belong to the Phase 3 chain as a whole and are left in place.
BEGIN;
DO $g$
BEGIN
  IF EXISTS (SELECT 1 FROM public.user_deletion WHERE brain_state IN ('erase_pending', 'erased')) OR EXISTS (SELECT 1 FROM public.brain_erase_op) THEN
    RAISE EXCEPTION 'P3D_ROLLBACK_REFUSED: Brain erase operations exist; their state cannot be represented by the previous schema';
  END IF;
END $g$;
DELETE FROM account_erase_private.service_exception WHERE fn IN (
  SELECT to_regprocedure(x) FROM (VALUES ('public.brain_erase_pending(uuid)'), ('public.brain_erase_receipt(uuid,uuid,uuid,bigint,text,text,jsonb)')) v(x) WHERE to_regprocedure(x) IS NOT NULL);
DROP FUNCTION IF EXISTS public.brain_erase_receipt(uuid, uuid, uuid, bigint, text, text, jsonb);
DROP FUNCTION IF EXISTS public.brain_erase_pending(uuid);
DELETE FROM account_erase_private.plan WHERE relation = 'brain_machine_private.usage'::regclass;
DELETE FROM account_erase_private.exclusion WHERE relation IN ('public.brain_enrollment'::regclass, 'public.brain_erase_op'::regclass);
DROP TRIGGER IF EXISTS brain_enrollment_track ON public.service_principal;
DROP TRIGGER IF EXISTS brain_state_no_downgrade ON public.user_deletion;
DROP TABLE IF EXISTS public.brain_erase_op;
DROP TABLE IF EXISTS public.brain_enrollment;
DROP FUNCTION IF EXISTS account_erase_private.brain_enrollment_track();
DROP FUNCTION IF EXISTS account_erase_private.brain_state_no_downgrade();
DROP FUNCTION IF EXISTS account_erase_private.brain_erase_op_guard();
DROP FUNCTION IF EXISTS account_erase_private.scope_users(jsonb);
DROP FUNCTION IF EXISTS account_erase_private.usage_valid(jsonb);
DROP FUNCTION IF EXISTS account_erase_private.usage_digest(jsonb);
DROP FUNCTION IF EXISTS account_erase_private.canonical_json(jsonb);
ALTER TABLE public.user_deletion DROP CONSTRAINT IF EXISTS user_deletion_brain_erased_seq;
ALTER TABLE public.user_deletion DROP CONSTRAINT IF EXISTS user_deletion_brain_state_values;
ALTER TABLE public.user_deletion DROP COLUMN IF EXISTS brain_tombstone_seq;
ALTER TABLE public.user_deletion ADD CONSTRAINT user_deletion_brain_state_check CHECK (brain_state IN ('unknown','never_enrolled','erase_required'));

-- account_erase_step as of 20261012100000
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
COMMIT;
