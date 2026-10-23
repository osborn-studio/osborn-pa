-- Rollback of 20261023100000_user_invite_password_signal.sql: reinstall the 20261020120000 implementations
-- (hash-based reconciliation, ACCOUNT_ACTIVE, PASSWORD_NOT_SET) behind the unchanged deletion-hold wrappers.
BEGIN;
    CREATE OR REPLACE FUNCTION account_erase_inner.admin_invite_resend(p_actor uuid, p_invite uuid)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $b$
    DECLARE
      v_actor uuid := public.access_admin_actor(p_actor);
      v_email text;
      r public.user_invite;
    BEGIN
      IF p_invite IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      -- Same lock order as create: the email lock first, then the rows.
      SELECT i.email INTO v_email FROM public.user_invite i WHERE i.id = p_invite;
      IF v_email IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('user_invite:' || v_email, 0));
      SELECT * INTO r FROM public.user_invite i WHERE i.id = p_invite FOR UPDATE;
      -- Never re-send a link to an account that is being erased (raises ACCOUNT_DELETION_PENDING).
      IF r.created_user_id IS NOT NULL THEN PERFORM account_erase_inner.hold(r.created_user_id); END IF;
      IF r.status = 'accepted' THEN RETURN jsonb_build_object('ok', false, 'code', 'INVITE_ACCEPTED'); END IF;
      IF r.status = 'revoked' THEN RETURN jsonb_build_object('ok', false, 'code', 'INVITE_REVOKED'); END IF;
      IF r.created_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = r.created_user_id AND coalesce(u.encrypted_password, '') <> '') THEN
        -- The account already has a password: onboarding is over even if the browser never reported it.
        UPDATE public.user_invite SET status = 'accepted', accepted_at = now() WHERE id = r.id;
        INSERT INTO public.audit_log (user_id, event, payload)
          VALUES (r.created_user_id, 'invite.accepted', jsonb_build_object('invite_id', r.id, 'reconciled', true));
        RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_ACTIVE');
      END IF;
      -- An account that exists without having consumed this invite never receives its grants.
      IF r.created_user_id IS NULL AND EXISTS (SELECT 1 FROM auth.users u WHERE lower(btrim(u.email)) = r.email) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVITE_EMAIL_EXISTS');
      END IF;
      UPDATE public.user_invite SET status = 'expired'
       WHERE email = r.email AND id <> r.id AND status IN ('pending', 'created') AND expires_at <= now();
      IF EXISTS (SELECT 1 FROM public.user_invite i WHERE i.email = r.email AND i.id <> r.id AND i.status IN ('pending', 'created')) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVITE_EXISTS');
      END IF;
      UPDATE public.user_invite
         SET status = CASE WHEN created_user_id IS NULL THEN 'pending' ELSE 'created' END,
             expires_at = now() + interval '24 hours'
       WHERE id = r.id RETURNING * INTO r;
      INSERT INTO public.audit_log (user_id, event, payload)
        VALUES (v_actor, 'invite.resent', jsonb_build_object('invite_id', r.id));
      RETURN jsonb_build_object('ok', true, 'invite', jsonb_build_object('id', r.id, 'email', r.email, 'status', r.status,
        'invited_at', r.invited_at, 'expires_at', r.expires_at, 'user_created_at', r.user_created_at,
        'accepted_at', r.accepted_at, 'grants', r.grants));
    END $b$;
    CREATE OR REPLACE FUNCTION account_erase_inner.admin_invite_revoke(p_actor uuid, p_invite uuid)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $b$
    DECLARE
      v_actor uuid := public.access_admin_actor(p_actor);
      r public.user_invite;
    BEGIN
      IF p_invite IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      SELECT * INTO r FROM public.user_invite i WHERE i.id = p_invite FOR UPDATE;
      IF r.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
      IF r.status = 'accepted' THEN RETURN jsonb_build_object('ok', false, 'code', 'INVITE_ACCEPTED'); END IF;
      -- Safety net: never strip an onboarded account, even if its acceptance was not recorded.
      IF r.status <> 'revoked' AND r.created_user_id IS NOT NULL AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = r.created_user_id AND coalesce(u.encrypted_password, '') <> '') THEN
        -- The account already has a password: onboarding is over even if the browser never reported it.
        UPDATE public.user_invite SET status = 'accepted', accepted_at = now() WHERE id = r.id;
        INSERT INTO public.audit_log (user_id, event, payload)
          VALUES (r.created_user_id, 'invite.accepted', jsonb_build_object('invite_id', r.id, 'reconciled', true));
        RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_ACTIVE');
      END IF;
      IF r.status <> 'revoked' THEN
        -- A created-but-unaccepted account keeps existing (removal is the account-deletion flow) but loses
        -- every grant, so it can never reach a feature even if the link is still used.
        IF r.created_user_id IS NOT NULL THEN
          PERFORM account_erase_inner.hold(r.created_user_id);
          DELETE FROM public.feature_grant WHERE user_id = r.created_user_id;
        END IF;
        UPDATE public.user_invite SET status = 'revoked' WHERE id = r.id RETURNING * INTO r;
        INSERT INTO public.audit_log (user_id, event, payload)
          VALUES (v_actor, 'invite.revoked', jsonb_build_object('invite_id', r.id, 'had_account', r.created_user_id IS NOT NULL));
      END IF;
      RETURN jsonb_build_object('ok', true, 'invite', jsonb_build_object('id', r.id, 'email', r.email, 'status', r.status,
        'invited_at', r.invited_at, 'expires_at', r.expires_at, 'user_created_at', r.user_created_at,
        'accepted_at', r.accepted_at, 'grants', r.grants));
    END $b$;
    CREATE OR REPLACE FUNCTION account_erase_inner.admin_invite_list(p_actor uuid)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $b$
    DECLARE
      v_actor uuid := public.access_admin_actor(p_actor);
    BEGIN
      -- Server-side reconciliation: a consumed invite whose account has a password is accepted, whatever the
      -- browser reported (the set-password page's accept call is not the only path to a durable state).
      WITH done AS (
        UPDATE public.user_invite i SET status = 'accepted', accepted_at = now()
          FROM auth.users u
         WHERE i.status IN ('created', 'expired') AND i.created_user_id = u.id AND coalesce(u.encrypted_password, '') <> ''
        RETURNING i.id, i.created_user_id)
      INSERT INTO public.audit_log (user_id, event, payload)
        SELECT d.created_user_id, 'invite.accepted', jsonb_build_object('invite_id', d.id, 'reconciled', true) FROM done d;
      UPDATE public.user_invite SET status = 'expired' WHERE status IN ('pending', 'created') AND expires_at <= now();
      RETURN jsonb_build_object('ok', true, 'invites', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', r.id, 'email', r.email, 'status', r.status,
                 'invited_at', r.invited_at, 'expires_at', r.expires_at, 'user_created_at', r.user_created_at,
                 'accepted_at', r.accepted_at, 'grants', r.grants) ORDER BY r.invited_at DESC, r.id)
          FROM (SELECT * FROM public.user_invite ORDER BY invited_at DESC, id LIMIT 200) r), '[]'::jsonb));
    END $b$;
    CREATE OR REPLACE FUNCTION account_erase_inner.invite_mark_accepted(p_user uuid)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $b$
    DECLARE
      r public.user_invite;
    BEGIN
      IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      SELECT * INTO r FROM public.user_invite i WHERE i.created_user_id = p_user
       ORDER BY i.invited_at DESC, i.id LIMIT 1 FOR UPDATE;
      IF r.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
      IF r.status = 'revoked' THEN RETURN jsonb_build_object('ok', false, 'code', 'INVITE_REVOKED'); END IF;
      IF r.status = 'accepted' THEN
        RETURN jsonb_build_object('ok', true, 'status', r.status, 'accepted_at', r.accepted_at, 'already', true);
      END IF;
      -- Onboarding ends with a password, not with the invite-link session.
      IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user AND coalesce(u.encrypted_password, '') <> '') THEN
        RETURN jsonb_build_object('ok', false, 'code', 'PASSWORD_NOT_SET');
      END IF;
      UPDATE public.user_invite SET status = 'accepted', accepted_at = now() WHERE id = r.id RETURNING * INTO r;
      INSERT INTO public.audit_log (user_id, event, payload)
        VALUES (p_user, 'invite.accepted', jsonb_build_object('invite_id', r.id));
      RETURN jsonb_build_object('ok', true, 'status', r.status, 'accepted_at', r.accepted_at, 'already', false);
    END $b$;
COMMIT;
