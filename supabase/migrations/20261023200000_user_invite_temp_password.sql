-- Admin-issued temporary password for an invited account (docs/superpowers/specs/2026-10-23-admin-temp-password-design.md §3.2).
-- Two service-only RPCs around the Auth Admin write that /api/admin/invite {action:'temporary_password'} performs:
--   admin_invite_password_begin(p_actor, p_invite)  — the checks (admin actor, invite exists, not revoked, has an account,
--                                                    account not being erased) and the audit row
--                                                    invite.temporary_password_started; returns {ok, user_id}.
--   admin_invite_password_issued(p_actor, p_invite) — after the password is written: invite → accepted (an admin who hands
--                                                    out a working password reports the account usable, the same "report,
--                                                    never inferred from auth.users" rule as 20261023100000), audit row
--                                                    invite.temporary_password; returns the invite row.
-- Neither sees, stores or audits the password. Both take p_actor, so both sit behind the P6-a deletion-hold wrapper;
-- the target account is held explicitly as well (like admin_invite_resend).
-- Idempotent: once the wrapper pairs exist the block is a no-op. Rollback: supabase/rollbacks/20261023200000_user_invite_temp_password.sql.
BEGIN;
DO $m$
BEGIN
  IF to_regclass('public.user_invite') IS NULL OR to_regprocedure('public.access_admin_actor(uuid)') IS NULL
     OR to_regprocedure('account_erase_inner.hold(uuid)') IS NULL THEN
    RAISE EXCEPTION 'USER_INVITE_TEMP_PASSWORD_SCHEMA_REQUIRED';
  END IF;
  IF to_regprocedure('account_erase_private.wrap(regprocedure,text,regclass)') IS NULL THEN
    RAISE EXCEPTION 'USER_INVITE_TEMP_PASSWORD_DELETION_GUARD_REQUIRED';
  END IF;
  IF to_regprocedure('account_erase_inner.admin_invite_password_begin(uuid,uuid)') IS NOT NULL
     AND to_regprocedure('account_erase_inner.admin_invite_password_issued(uuid,uuid)') IS NOT NULL THEN
    RAISE NOTICE 'admin_invite_password_* already installed behind their deletion-hold wrappers; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('account_erase_inner.admin_invite_password_begin(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('account_erase_inner.admin_invite_password_issued(uuid,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'USER_INVITE_TEMP_PASSWORD_PARTIALLY_WRAPPED';
  END IF;
  IF to_regprocedure('public.admin_invite_password_begin(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public.admin_invite_password_issued(uuid,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'USER_INVITE_TEMP_PASSWORD_UNWRAPPED_FUNCTION_PRESENT';
  END IF;

  EXECUTE $f$
    CREATE FUNCTION public.admin_invite_password_begin(p_actor uuid, p_invite uuid)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $b$
    DECLARE
      v_actor uuid := public.access_admin_actor(p_actor);
      r public.user_invite;
    BEGIN
      IF p_invite IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      SELECT * INTO r FROM public.user_invite i WHERE i.id = p_invite FOR UPDATE;
      IF r.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
      IF r.status = 'revoked' THEN RETURN jsonb_build_object('ok', false, 'code', 'INVITE_REVOKED'); END IF;
      IF r.created_user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'INVITE_NO_ACCOUNT'); END IF;
      -- Never touch an account that is being erased (raises ACCOUNT_DELETION_PENDING).
      PERFORM account_erase_inner.hold(r.created_user_id);
      INSERT INTO public.audit_log (user_id, event, payload)
        VALUES (v_actor, 'invite.temporary_password_started', jsonb_build_object('invite_id', r.id, 'user_id', r.created_user_id));
      RETURN jsonb_build_object('ok', true, 'user_id', r.created_user_id);
    END $b$
  $f$;
  EXECUTE $f$
    CREATE FUNCTION public.admin_invite_password_issued(p_actor uuid, p_invite uuid)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $b$
    DECLARE
      v_actor uuid := public.access_admin_actor(p_actor);
      r public.user_invite;
    BEGIN
      IF p_invite IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      SELECT * INTO r FROM public.user_invite i WHERE i.id = p_invite FOR UPDATE;
      IF r.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
      IF r.status = 'revoked' THEN RETURN jsonb_build_object('ok', false, 'code', 'INVITE_REVOKED'); END IF;
      IF r.created_user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'INVITE_NO_ACCOUNT'); END IF;
      PERFORM account_erase_inner.hold(r.created_user_id);
      -- expired is fine (the account exists); an already accepted invite keeps its accepted_at.
      IF r.status <> 'accepted' THEN
        UPDATE public.user_invite SET status = 'accepted', accepted_at = now() WHERE id = r.id RETURNING * INTO r;
      END IF;
      INSERT INTO public.audit_log (user_id, event, payload)
        VALUES (v_actor, 'invite.temporary_password', jsonb_build_object('invite_id', r.id, 'user_id', r.created_user_id));
      RETURN jsonb_build_object('ok', true, 'invite', jsonb_build_object('id', r.id, 'email', r.email, 'status', r.status,
        'invited_at', r.invited_at, 'expires_at', r.expires_at, 'user_created_at', r.user_created_at,
        'accepted_at', r.accepted_at, 'grants', r.grants));
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.admin_invite_password_begin(uuid,uuid) FROM PUBLIC, anon, authenticated';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.admin_invite_password_begin(uuid,uuid) TO service_role';
  EXECUTE 'REVOKE ALL ON FUNCTION public.admin_invite_password_issued(uuid,uuid) FROM PUBLIC, anon, authenticated';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.admin_invite_password_issued(uuid,uuid) TO service_role';
  -- Deletion hold (P6-a): every service function taking a user/actor is moved behind the generic wrapper.
  PERFORM account_erase_private.wrap('public.admin_invite_password_begin(uuid,uuid)'::regprocedure, 'user', NULL);
  PERFORM account_erase_private.wrap('public.admin_invite_password_issued(uuid,uuid)'::regprocedure, 'user', NULL);
END $m$;

DO $post$
BEGIN
  IF NOT (account_erase_private.wrapped_pair_ok('public.admin_invite_password_begin(uuid,uuid)'::regprocedure)
          AND account_erase_private.wrapped_pair_ok('public.admin_invite_password_issued(uuid,uuid)'::regprocedure)) THEN
    RAISE EXCEPTION 'USER_INVITE_TEMP_PASSWORD_WRAPPER_PAIR_BROKEN';
  END IF;
END $post$;
COMMIT;
