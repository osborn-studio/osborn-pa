-- Verified channel bindings and per-feature scheduling, P0-e (docs/superpowers/specs/
-- 2026-10-09-second-user-design.md §3.4, I6). Adds the database side of "deliver only to a
-- channel the user proved they own" without changing who any request resolves to:
--   * channel_identities  — clients lose INSERT/UPDATE/DELETE (SELECT of own rows stays); writes
--                           only through the RPCs below.
--   * channel_binding     — the server-only verified binding (RLS on, no policies, RPC-only).
--   * channel_link_nonce  — one-time link codes; the plaintext is returned exactly once, only the
--                           sha256 is stored, 10-minute expiry, consumed atomically.
--   * channel_link_begin / channel_link_complete / channel_binding_for / channel_binding_status /
--     channel_unbind / admin_bind_channel / feature_grant_users.
--   * trigger             — any change to channel_identities.external_id (update or delete) clears
--                           the matching channel_binding.verified_at.
-- No owner bootstrap: the migration cannot know the owner's Telegram id, so the operator binds it
-- once with admin_bind_channel after deploy. Until then the webhook and digest keep using the
-- TELEGRAM_* env allowlist for the owner only (transition fallback in channel-binding.js).
-- Idempotent (safe to apply twice); rollback in supabase/rollbacks/20261011120000_channel_binding.sql.
-- Error codes are stable strings: ACCESS_* / CHANNEL_* / INVALID_INPUT.
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.channel_identities') IS NULL OR to_regclass('public.audit_log') IS NULL
     OR to_regclass('public.profiles') IS NULL OR to_regclass('public.feature_grant') IS NULL
     OR to_regprocedure('public.access_admin_actor(uuid)') IS NULL THEN
    RAISE EXCEPTION 'CHANNEL_BINDING_SCHEMA_REQUIRED';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── channel_identities: clients read their own rows, never write ──────────────────────────────
ALTER TABLE public.channel_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_identities FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.channel_identities FROM authenticated;
GRANT SELECT ON public.channel_identities TO authenticated;

-- ── channel_binding ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.channel_binding (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('telegram')),
  external_id text NOT NULL CHECK (external_id ~ '^[A-Za-z0-9_:.-]{1,64}$'),
  verified_at timestamptz,
  verified_by_nonce text CHECK (verified_by_nonce IS NULL OR verified_by_nonce ~ '^[0-9a-f]{64}$'),
  -- Explicit revocation (channel_unbind). The row is kept so "the owner once bound and then
  -- unbound" is distinguishable from "never bound": the env transition fallback applies only to
  -- the latter. A revoked row never verifies and never blocks another user from the same id.
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel),
  CHECK (revoked_at IS NULL OR verified_at IS NULL)
);
-- One external identity belongs to at most one live binding (mirrors uq_channel_identities).
CREATE UNIQUE INDEX IF NOT EXISTS uq_channel_binding_external ON public.channel_binding(channel, external_id) WHERE revoked_at IS NULL;
ALTER TABLE public.channel_binding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_binding FROM PUBLIC, anon, authenticated, service_role;

-- ── channel_link_nonce ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.channel_link_nonce (
  nonce_hash text PRIMARY KEY CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('telegram')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_channel_link_nonce_user ON public.channel_link_nonce(user_id, channel);
ALTER TABLE public.channel_link_nonce ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_link_nonce FROM PUBLIC, anon, authenticated, service_role;

-- ── trigger: an external_id change or removal un-verifies the binding ─────────────────────────
CREATE OR REPLACE FUNCTION public.channel_identities_unverify()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.external_id IS DISTINCT FROM OLD.external_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.channel IS DISTINCT FROM OLD.channel THEN
    UPDATE public.channel_binding
       SET verified_at = NULL, verified_by_nonce = NULL, updated_at = now()
     WHERE user_id = OLD.user_id AND channel = OLD.channel AND external_id = OLD.external_id AND verified_at IS NOT NULL;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.channel_identities_unverify() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_channel_identities_unverify ON public.channel_identities;
CREATE TRIGGER trg_channel_identities_unverify
  AFTER UPDATE OR DELETE ON public.channel_identities
  FOR EACH ROW EXECUTE FUNCTION public.channel_identities_unverify();

-- ── private helper: one lock per (user, channel) for every binding mutation ─────────────────
-- channel_link_begin, channel_link_complete, channel_unbind and admin_bind_channel all take this
-- transaction-scoped advisory lock first, so an unbind that overlaps a link completion either runs
-- before it (the code is removed, completion fails) or after it (the new binding is revoked).
-- Never a success that leaves a verified binding behind.
CREATE OR REPLACE FUNCTION public.channel_binding_lock(p_user uuid, p_channel text)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('channel_binding:' || p_user::text || ':' || p_channel, 0))
$$;
REVOKE ALL ON FUNCTION public.channel_binding_lock(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- ── private helper: write identity + verified binding for one user ────────────────────────────
-- Returns the binding as jsonb, or {ok:false, code:'CHANNEL_BINDING_CONFLICT'} when another user
-- already holds (channel, external_id). Not callable by any client role.
CREATE OR REPLACE FUNCTION public.channel_binding_write(p_user uuid, p_channel text, p_external_id text, p_nonce_hash text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row public.channel_binding;
BEGIN
  PERFORM public.channel_binding_lock(p_user, p_channel);
  IF EXISTS (SELECT 1 FROM public.channel_binding b WHERE b.channel = p_channel AND b.external_id = p_external_id AND b.user_id <> p_user AND b.revoked_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.channel_identities i WHERE i.channel = p_channel AND i.external_id = p_external_id AND i.user_id <> p_user) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CHANNEL_BINDING_CONFLICT');
  END IF;
  -- Identity first: deleting a stale row fires the un-verify trigger, which the upsert below overrides.
  DELETE FROM public.channel_identities i WHERE i.user_id = p_user AND i.channel = p_channel AND i.external_id <> p_external_id;
  INSERT INTO public.channel_identities (user_id, channel, external_id)
    VALUES (p_user, p_channel, p_external_id)
    ON CONFLICT (channel, external_id) DO NOTHING;
  INSERT INTO public.channel_binding (user_id, channel, external_id, verified_at, verified_by_nonce, revoked_at, updated_at)
    VALUES (p_user, p_channel, p_external_id, now(), p_nonce_hash, NULL, now())
    ON CONFLICT (user_id, channel) DO UPDATE
      SET external_id = EXCLUDED.external_id, verified_at = EXCLUDED.verified_at,
          verified_by_nonce = EXCLUDED.verified_by_nonce, revoked_at = NULL, updated_at = now()
    RETURNING * INTO v_row;
  RETURN jsonb_build_object('ok', true, 'user_id', v_row.user_id, 'channel', v_row.channel,
                            'external_id', v_row.external_id, 'verified_at', v_row.verified_at);
END $$;
REVOKE ALL ON FUNCTION public.channel_binding_write(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- ── channel_link_begin (signed-in user): one-time code, plaintext returned once ───────────────
CREATE OR REPLACE FUNCTION public.channel_link_begin(p_channel text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.channel_link_begin(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.channel_link_begin(text) TO authenticated;

-- ── channel_link_complete (service, from the webhook): consume the code atomically ───────────
CREATE OR REPLACE FUNCTION public.channel_link_complete(p_channel text, p_nonce text, p_external_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.channel_link_complete(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.channel_link_complete(text, text, text) TO service_role;

-- ── channel_binding_for (service): the binding row or SQL NULL ────────────────────────────────
-- Returns {external_id, verified_at, revoked_at} even when verified_at is NULL (un-verified by
-- the trigger, or revoked by channel_unbind): callers must require verified_at. NULL means no
-- row at all, i.e. the user never bound this channel.
CREATE OR REPLACE FUNCTION public.channel_binding_for(p_user uuid, p_channel text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('external_id', b.external_id, 'verified_at', b.verified_at, 'revoked_at', b.revoked_at)
    FROM public.channel_binding b
   WHERE p_user IS NOT NULL AND p_channel IS NOT NULL AND b.user_id = p_user AND b.channel = p_channel
$$;
REVOKE ALL ON FUNCTION public.channel_binding_for(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.channel_binding_for(uuid, text) TO service_role;

-- ── channel_binding_status (signed-in user): own binding for the settings page ───────────────
CREATE OR REPLACE FUNCTION public.channel_binding_status(p_channel text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'ACCESS_AUTH_REQUIRED' USING errcode = '42501'; END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('telegram') THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  RETURN (SELECT jsonb_build_object('external_id', b.external_id, 'verified_at', b.verified_at)
            FROM public.channel_binding b WHERE b.user_id = v_uid AND b.channel = p_channel AND b.revoked_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION public.channel_binding_status(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.channel_binding_status(text) TO authenticated;

-- ── channel_unbind (signed-in user): explicit revocation, the row is kept ────────────────────
CREATE OR REPLACE FUNCTION public.channel_unbind(p_channel text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_bindings integer;
  v_identities integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'ACCESS_AUTH_REQUIRED' USING errcode = '42501'; END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('telegram') THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  PERFORM public.channel_binding_lock(v_uid, p_channel);
  UPDATE public.channel_binding b
     SET verified_at = NULL, verified_by_nonce = NULL, revoked_at = now(), updated_at = now()
   WHERE b.user_id = v_uid AND b.channel = p_channel AND b.revoked_at IS NULL;
  GET DIAGNOSTICS v_bindings = ROW_COUNT;
  DELETE FROM public.channel_identities i WHERE i.user_id = v_uid AND i.channel = p_channel;
  GET DIAGNOSTICS v_identities = ROW_COUNT;
  DELETE FROM public.channel_link_nonce n WHERE n.user_id = v_uid AND n.channel = p_channel AND n.used_at IS NULL;
  IF v_bindings + v_identities > 0 THEN
    INSERT INTO public.audit_log (user_id, event, payload) VALUES (v_uid, 'channel.unlinked', jsonb_build_object('channel', p_channel));
  END IF;
  RETURN jsonb_build_object('ok', true, 'channel', p_channel, 'removed', v_bindings + v_identities > 0);
END $$;
REVOKE ALL ON FUNCTION public.channel_unbind(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.channel_unbind(text) TO authenticated;

-- ── admin_bind_channel (admin only, audited): operator bootstrap for the owner ───────────────
-- Signed-in admin, or the service acting for an admin named in p_actor (access_admin_actor).
CREATE OR REPLACE FUNCTION public.admin_bind_channel(p_user uuid, p_channel text, p_external_id text, p_actor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := public.access_admin_actor(p_actor);
  v_result jsonb;
BEGIN
  IF p_user IS NULL OR p_channel IS NULL OR p_channel NOT IN ('telegram')
     OR p_external_id IS NULL OR p_external_id !~ '^[A-Za-z0-9_:.-]{1,64}$' THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CHANNEL_USER_NOT_FOUND');
  END IF;
  v_result := public.channel_binding_write(p_user, p_channel, p_external_id, NULL);
  IF (v_result ->> 'ok')::boolean THEN
    INSERT INTO public.audit_log (user_id, event, payload)
      VALUES (v_actor, 'channel.admin_bound', jsonb_build_object('user_id', p_user, 'channel', p_channel, 'external_id', p_external_id));
  END IF;
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.admin_bind_channel(uuid, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_bind_channel(uuid, text, text, uuid) TO authenticated, service_role;

-- ── feature_grant_users (service): who the scheduler iterates for a feature (I6) ─────────────
CREATE OR REPLACE FUNCTION public.feature_grant_users(p_feature text)
RETURNS TABLE (user_id uuid, granted_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT g.user_id, g.granted_at
    FROM public.feature_grant g
   WHERE p_feature IS NOT NULL AND g.feature = p_feature
   ORDER BY g.granted_at, g.user_id
$$;
REVOKE ALL ON FUNCTION public.feature_grant_users(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.feature_grant_users(text) TO service_role;
COMMIT;
