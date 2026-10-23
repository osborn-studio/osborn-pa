-- Invite flow: "password set" is reported by the user, never inferred from auth.users
-- (docs/superpowers/specs/2026-10-23-user-invite-password-signal-design.md).
-- GoTrue stores a random bcrypt hash for every inviteUserByEmail account, so "encrypted_password <> ''" never
-- meant "the invitee chose a password". 20261020120000 used that test in four places; on 2026-10-22 it turned two
-- created invites into accepted (ACCOUNT_ACTIVE) the moment the admin pressed resend, locking out two users who
-- had only clicked the link. This migration replaces the four implementations behind their unchanged P6-a
-- deletion-hold wrappers:
--   * admin_invite_resend   — no reconciliation; a created invite is always resendable (the route delivers a
--                             recovery link when GoTrue refuses to re-invite a confirmed address) and reports
--                             invite.account_exists so the route can choose.
--   * admin_invite_revoke   — no "safety net": revoking a created invite strips its grants (as before for
--                             accounts without a hash); the admin decides.
--   * admin_invite_list     — no reconciliation; only expiry marking.
--   * invite_mark_accepted  — no PASSWORD_NOT_SET: the authenticated user's own call after updateUser is the
--                             only path to accepted (§4.1 step 4).
-- Idempotent (CREATE OR REPLACE of the inner functions only). Re-applying 20261020120000 reinstalls the old
-- bodies ("implementations refreshed"); production never replays it, and the harness re-applies this file after.
-- Rollback: supabase/rollbacks/20261023100000_user_invite_password_signal.sql.
BEGIN;
DO $pre$
BEGIN
  IF to_regprocedure('account_erase_inner.admin_invite_resend(uuid,uuid)') IS NULL
     OR to_regprocedure('account_erase_inner.admin_invite_revoke(uuid,uuid)') IS NULL
     OR to_regprocedure('account_erase_inner.admin_invite_list(uuid)') IS NULL
     OR to_regprocedure('account_erase_inner.invite_mark_accepted(uuid)') IS NULL
     OR to_regprocedure('account_erase_inner.admin_invite_create(uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'USER_INVITE_WRAPPERS_REQUIRED';
  END IF;
END $pre$;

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
    VALUES (v_actor, 'invite.resent', jsonb_build_object('invite_id', r.id, 'account_exists', r.created_user_id IS NOT NULL));
  RETURN jsonb_build_object('ok', true, 'invite', jsonb_build_object('id', r.id, 'email', r.email, 'status', r.status,
    'invited_at', r.invited_at, 'expires_at', r.expires_at, 'user_created_at', r.user_created_at,
    'accepted_at', r.accepted_at, 'grants', r.grants, 'account_exists', r.created_user_id IS NOT NULL));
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
  IF r.status <> 'revoked' THEN
    -- A created-but-unaccepted account keeps existing (removal is the account-deletion flow) but loses
    -- every grant, so it can never reach a feature even if the link is still used. Whether the invitee
    -- chose a password is unknown to the database (GoTrue stores a hash for every invited account); the
    -- admin decides. Grants come back through the admin grant API (/settings/users); a fresh invite to the
    -- same address is refused (INVITE_EMAIL_EXISTS: the account exists).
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
  -- The caller is the session user who just set a password (/auth/set-password → /api/invite/accept); that
  -- report is the signal. auth.users carries no usable one (see the header).
  UPDATE public.user_invite SET status = 'accepted', accepted_at = now() WHERE id = r.id RETURNING * INTO r;
  INSERT INTO public.audit_log (user_id, event, payload)
    VALUES (p_user, 'invite.accepted', jsonb_build_object('invite_id', r.id));
  RETURN jsonb_build_object('ok', true, 'status', r.status, 'accepted_at', r.accepted_at, 'already', false);
END $b$;

DO $post$
BEGIN
  IF NOT (account_erase_private.wrapped_pair_ok('public.admin_invite_resend(uuid,uuid)'::regprocedure)
          AND account_erase_private.wrapped_pair_ok('public.admin_invite_revoke(uuid,uuid)'::regprocedure)
          AND account_erase_private.wrapped_pair_ok('public.admin_invite_list(uuid)'::regprocedure)
          AND account_erase_private.wrapped_pair_ok('public.invite_mark_accepted(uuid)'::regprocedure)) THEN
    RAISE EXCEPTION 'USER_INVITE_WRAPPER_PAIR_BROKEN';
  END IF;
END $post$;
COMMIT;
