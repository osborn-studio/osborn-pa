-- Second-user Phase 1 §4.1: admin-invited registration while public sign-up stays closed
-- (docs/superpowers/specs/2026-10-09-second-user-design.md §4.1, §3.1, §9).
--   * public.user_invite         — one row per invitation; RLS on, no policies, no API-role grants (service
--                                  RPCs only). email is stored trimmed + lower case. At most one active
--                                  (pending|created) invite per email.
--   * on_auth_user_profile_invite — AFTER INSERT on auth.users, fires after on_auth_user_profile_created
--                                  (trigger names order alphabetically) and leaves handle_new_profile as it
--                                  is. It matches the new user's email to a pending, unexpired invite, writes
--                                  feature_grant rows from invite.grants (granted_by = the inviting admin),
--                                  writes the §9 user_spend_limit rows (llm_text 2 CNY/day, embedding 1
--                                  CNY/day, brain_analysis 50 CNY total), and sets status = created. It also
--                                  stamps linked_user_id on every invite row for that email (consumed or not),
--                                  so erasure follows the account after an email change. It has no
--                                  exception handler: a failed grant write fails the auth.users insert, so
--                                  the account is not created and the invite stays pending.
--   * admin_invite_create / _resend / _revoke / _list (p_actor: an admin, checked by access_admin_actor)
--     and invite_mark_accepted(p_user) — service_role only. invite_mark_accepted refuses PASSWORD_NOT_SET
--     until auth.users.encrypted_password is non-empty (GoTrue sets it on updateUser({password})), so the
--     invite-link session alone never ends onboarding. Every one takes a uuid user argument, so each is
--     moved behind the P6-a deletion-hold wrapper (account_erase_private.wrap), as the account-deletion
--     migration requires of every new service function that takes a user.
--   * on_auth_user_invite_erased — AFTER DELETE on auth.users removes every invite to the deleted account's
--                                  email, the one it consumed and every row linked to it (linked_user_id,
--                                  which also cascades), so the account-deletion auth_erased step
--                                  leaves no invite row behind. user_invite is therefore registered as a
--                                  reviewed exclusion of the P6-a plan rather than a plan row: the P6-a
--                                  migration rebuilds the plan with DELETE + INSERT on every application,
--                                  which would silently drop a plan row added here, while exclusions upsert.
-- Business refusals return {ok:false, code}: INVITE_EXISTS, INVITE_EMAIL_EXISTS, INVITE_ACCEPTED,
-- INVITE_REVOKED, NOT_FOUND, PASSWORD_NOT_SET, ACCOUNT_ACTIVE (resend/revoke of a consumed invite whose
-- account already has a password: the invite is reconciled to accepted, and grants are never stripped).
-- admin_invite_list reconciles the same way, so acceptance does not depend on the browser. Invalid input raises INVALID_INPUT (22023); authorization ACCESS_* (42501).
-- Idempotent: once the wrapper pairs exist a re-application replaces only the implementations behind them
-- (account_erase_inner.*); a plain CREATE OR REPLACE in public would overwrite a wrapper with its body. Rollback: supabase/rollbacks/20261020120000_user_invite.sql.
BEGIN;
DO $pre$
BEGIN
  IF to_regprocedure('public.access_admin_actor(uuid)') IS NULL OR to_regclass('public.feature_grant') IS NULL
     OR to_regclass('public.user_spend_limit') IS NULL OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.audit_log') IS NULL
     OR to_regprocedure('account_erase_private.wrap(regprocedure,text,regclass)') IS NULL THEN
    RAISE EXCEPTION 'USER_INVITE_PREREQUISITES_MISSING: apply the P0-a and P6-a migrations first';
  END IF;
END $pre$;

-- ── table ───────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.user_invite (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  invited_by uuid NOT NULL REFERENCES auth.users(id),
  invited_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  user_created_at timestamptz,
  created_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  -- The account that held this email when it was created (set on every row for the email, consumed or not):
  -- erasure link only. created_user_id alone means "this invite was consumed by that account".
  linked_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  accepted_at timestamptz,
  grants jsonb NOT NULL CHECK (jsonb_typeof(grants) = 'array'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'created', 'accepted', 'expired', 'revoked')),
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL)),
  CHECK (status NOT IN ('created', 'accepted') OR user_created_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS user_invite_one_active_per_email ON public.user_invite (email) WHERE status IN ('pending', 'created');
ALTER TABLE public.user_invite ADD COLUMN IF NOT EXISTS linked_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_user_invite_linked_user ON public.user_invite (linked_user_id) WHERE linked_user_id IS NOT NULL;
-- Re-application backfill (no-op on a fresh table): link rows to the account that consumed them or holds the email.
UPDATE public.user_invite SET linked_user_id = created_user_id WHERE linked_user_id IS NULL AND created_user_id IS NOT NULL;
UPDATE public.user_invite i SET linked_user_id = u.id FROM auth.users u
 WHERE i.linked_user_id IS NULL AND u.email IS NOT NULL AND lower(btrim(u.email)) = i.email;
CREATE INDEX IF NOT EXISTS idx_user_invite_created_user ON public.user_invite (created_user_id) WHERE created_user_id IS NOT NULL;
ALTER TABLE public.user_invite ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_invite FROM PUBLIC, anon, authenticated, service_role;

-- ── trigger on auth.users ───────────────────────────────────────────────────────────────────────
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

DROP TRIGGER IF EXISTS on_auth_user_profile_invite ON auth.users;
CREATE TRIGGER on_auth_user_profile_invite
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user_invite();

-- ── service RPCs (created once, then wrapped) ───────────────────────────────────────────────────
DO $m$
DECLARE
  v_fns constant text[] := ARRAY['admin_invite_create(uuid,text,jsonb)', 'admin_invite_resend(uuid,uuid)',
    'admin_invite_revoke(uuid,uuid)', 'admin_invite_list(uuid)', 'invite_mark_accepted(uuid)'];
  -- Implementations, in v_fns order, with %I = the schema: public on first application (then wrapped), and
  -- account_erase_inner (behind the existing wrappers) on every re-application, so the current bodies land.
  v_src constant text[] := ARRAY[
    $f$
    CREATE OR REPLACE FUNCTION %I.admin_invite_create(p_actor uuid, p_email text, p_grants jsonb)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $b$
    DECLARE
      v_actor uuid := public.access_admin_actor(p_actor);
      v_email text := lower(btrim(coalesce(p_email, '')));
      -- §3.1 feature catalogue (the owner's reviewed grant list).
      v_catalogue constant text[] := ARRAY[
        'knowledge_reader', 'knowledge_capture', 'pa_shell_v3', 'knowledge_source_settings', 'life_completion',
        'brain_machine', 'brain_reading', 'brain_daily_loop', 'brain_daily_automation', 'brain_auto_analysis',
        'brain_policy_control', 'brain_jev_grants', 'knowledge_digest', 'semantic_search', 'workspaces',
        'article_quality', 'translate', 'digest'];
      v_grants jsonb;
      r public.user_invite;
    BEGIN
      IF char_length(v_email) > 254 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
      END IF;
      IF p_grants IS NULL OR jsonb_typeof(p_grants) <> 'array' OR jsonb_array_length(p_grants) > 32
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_grants) e
                     WHERE jsonb_typeof(e) <> 'string' OR NOT ((e #>> '{}') = ANY (v_catalogue))) THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
      END IF;
      SELECT coalesce(jsonb_agg(DISTINCT g.f ORDER BY g.f), '[]'::jsonb) INTO v_grants FROM jsonb_array_elements_text(p_grants) AS g(f);
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('user_invite:' || v_email, 0));
      IF EXISTS (SELECT 1 FROM auth.users u WHERE lower(btrim(u.email)) = v_email) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVITE_EMAIL_EXISTS');
      END IF;
      UPDATE public.user_invite SET status = 'expired'
       WHERE email = v_email AND status IN ('pending', 'created') AND expires_at <= now();
      IF EXISTS (SELECT 1 FROM public.user_invite i WHERE i.email = v_email AND i.status IN ('pending', 'created')) THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVITE_EXISTS');
      END IF;
      INSERT INTO public.user_invite (email, invited_by, grants) VALUES (v_email, v_actor, v_grants) RETURNING * INTO r;
      INSERT INTO public.audit_log (user_id, event, payload)
        VALUES (v_actor, 'invite.created', jsonb_build_object('invite_id', r.id, 'grants', r.grants));
      RETURN jsonb_build_object('ok', true, 'invite', jsonb_build_object('id', r.id, 'email', r.email, 'status', r.status,
        'invited_at', r.invited_at, 'expires_at', r.expires_at, 'user_created_at', r.user_created_at,
        'accepted_at', r.accepted_at, 'grants', r.grants));
    END $b$
    $f$,
    $f$
    CREATE OR REPLACE FUNCTION %I.admin_invite_resend(p_actor uuid, p_invite uuid)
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
    END $b$
    $f$,
    $f$
    CREATE OR REPLACE FUNCTION %I.admin_invite_revoke(p_actor uuid, p_invite uuid)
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
    END $b$
    $f$,
    $f$
    CREATE OR REPLACE FUNCTION %I.admin_invite_list(p_actor uuid)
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
    END $b$
    $f$,
    $f$
    CREATE OR REPLACE FUNCTION %I.invite_mark_accepted(p_user uuid)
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
    END $b$
    $f$
  ];
  v_inner integer;
  f text;
  t text;
BEGIN
  SELECT count(*) INTO v_inner FROM unnest(v_fns) x WHERE to_regprocedure('account_erase_inner.' || x) IS NOT NULL;
  IF v_inner = cardinality(v_fns) THEN
    FOREACH t IN ARRAY v_src LOOP EXECUTE format(t, 'account_erase_inner'); END LOOP;
    RAISE NOTICE 'user_invite RPCs already installed behind their deletion-hold wrappers; implementations refreshed';
    RETURN;
  END IF;
  IF v_inner > 0 THEN RAISE EXCEPTION 'USER_INVITE_PARTIALLY_WRAPPED'; END IF;
  FOREACH f IN ARRAY v_fns LOOP
    IF to_regprocedure('public.' || f) IS NOT NULL THEN RAISE EXCEPTION 'USER_INVITE_UNWRAPPED_FUNCTION_PRESENT %', f; END IF;
  END LOOP;
  FOREACH t IN ARRAY v_src LOOP EXECUTE format(t, 'public'); END LOOP;

  FOREACH f IN ARRAY v_fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
    -- Deletion hold (P6-a): every service function taking a user is moved behind the generic wrapper.
    PERFORM account_erase_private.wrap(('public.' || f)::regprocedure, 'user', NULL);
  END LOOP;
END $m$;

-- ── account deletion ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.handle_deleted_user_invite()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.user_invite i
   WHERE i.created_user_id = OLD.id OR i.linked_user_id = OLD.id OR (OLD.email IS NOT NULL AND i.email = lower(btrim(OLD.email)));
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.handle_deleted_user_invite() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS on_auth_user_invite_erased ON auth.users;
CREATE TRIGGER on_auth_user_invite_erased
  AFTER DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_deleted_user_invite();

INSERT INTO account_erase_private.exclusion (relation, reason)
VALUES ('public.user_invite'::regclass, 'admin invitation records; every invite to an account''s email is removed by the on_auth_user_invite_erased trigger when auth_erased deletes the auth.users row (created_user_id also cascades)')
ON CONFLICT (relation) DO UPDATE SET reason = excluded.reason;
COMMIT;
