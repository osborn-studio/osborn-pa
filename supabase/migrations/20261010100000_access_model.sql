-- Second-user access model, P0-a1 (docs/superpowers/specs/2026-10-09-second-user-design.md §3.1,
-- plan docs/superpowers/plans/2026-10-09-second-user-p0a.md). Adds the database side of per-user
-- access without changing any route's authorization today:
--   * feature_grant       — the feature allow-list lives in the database (I4); RPC-only.
--   * has_feature         — service-only check used by featureEnabled() and later RESTRICTIVE policies.
--   * service_principal   — hashed credentials for services with an explicit tenant scope (I3); RPC-only.
--   * api_tokens          — clients lose direct writes and the token_hash column; issue/revoke go
--                           through SECURITY DEFINER RPCs that return the plaintext exactly once.
--   * admin_*             — admin actions gated by profiles.role = 'admin', every one audited.
--   * bootstrap           — the owner becomes the only admin and receives the reviewed 18 grants.
-- Idempotent (safe to apply twice); rollback in supabase/rollbacks/20261010100000_access_model.sql.
-- Error codes are stable strings: ACCESS_* / TOKEN_* / INVALID_INPUT / NOT_FOUND.
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.api_tokens') IS NULL OR to_regclass('public.audit_log') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'ACCESS_MODEL_SCHEMA_REQUIRED';
  END IF;
END $$;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── feature_grant ──────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.feature_grant (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  feature text NOT NULL CHECK (feature ~ '^[a-z][a-z0-9_]{1,39}$'),
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by uuid,
  PRIMARY KEY (user_id, feature)
);
ALTER TABLE public.feature_grant ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.feature_grant FROM PUBLIC, anon, authenticated, service_role;

-- ── service_principal ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.service_principal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('owner_integration', 'brain_worker', 'materializer_device', 'scheduler')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  tenant_scope jsonb NOT NULL CHECK (jsonb_typeof(tenant_scope) = 'object'),
  label text CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 80),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);
ALTER TABLE public.service_principal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.service_principal FROM PUBLIC, anon, authenticated, service_role;

-- ── api_tokens: columns and client privileges ──────────────────────────────────────────────────
-- revoked_at and last_used_at already exist (20260703191700); scopes stays as it is.
ALTER TABLE public.api_tokens ADD COLUMN IF NOT EXISTS kind text;
ALTER TABLE public.api_tokens ADD COLUMN IF NOT EXISTS label text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.api_tokens'::regclass AND conname = 'api_tokens_kind_check') THEN
    ALTER TABLE public.api_tokens ADD CONSTRAINT api_tokens_kind_check CHECK (kind IS NULL OR kind IN ('clipper', 'ima_connector', 'bot'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.api_tokens'::regclass AND conname = 'api_tokens_label_check') THEN
    ALTER TABLE public.api_tokens ADD CONSTRAINT api_tokens_label_check CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 80);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_api_tokens_user_kind_active ON public.api_tokens(user_id, kind) WHERE revoked_at IS NULL;
ALTER TABLE public.api_tokens ENABLE ROW LEVEL SECURITY;
-- Clients keep reading their own rows (policy "own api_tokens" from 20260703191700) but never the
-- hash: table-level SELECT is replaced by a column list. Writes only through the RPCs below.
REVOKE ALL ON public.api_tokens FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.api_tokens FROM authenticated;
REVOKE SELECT ON public.api_tokens FROM authenticated;
GRANT SELECT (id, user_id, name, scopes, created_at, last_used_at, revoked_at, kind, label) ON public.api_tokens TO authenticated;

-- ── has_feature ────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.has_feature(p_user uuid, p_feature text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND p_feature IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.feature_grant g WHERE g.user_id = p_user AND g.feature = p_feature)
$$;
REVOKE ALL ON FUNCTION public.has_feature(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_feature(uuid, text) TO service_role;

-- ── access_admin_actor: who is acting, and are they an admin? ─────────────────────────────────
-- Signed-in caller: the actor is auth.uid(); p_actor may only repeat it. Service caller (no JWT
-- subject, database role service_role): p_actor names the admin on whose behalf the service acts.
CREATE OR REPLACE FUNCTION public.access_admin_actor(p_actor uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor uuid;
BEGIN
  IF v_uid IS NOT NULL THEN
    IF p_actor IS NOT NULL AND p_actor <> v_uid THEN RAISE EXCEPTION 'ACCESS_FORBIDDEN' USING errcode = '42501'; END IF;
    v_actor := v_uid;
  ELSE
    IF current_setting('role', true) IS DISTINCT FROM 'service_role'
       AND coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role') IS DISTINCT FROM 'service_role' THEN
      RAISE EXCEPTION 'ACCESS_FORBIDDEN' USING errcode = '42501';
    END IF;
    IF p_actor IS NULL THEN RAISE EXCEPTION 'ACCESS_AUTH_REQUIRED' USING errcode = '42501'; END IF;
    v_actor := p_actor;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND p.role = 'admin') THEN
    RAISE EXCEPTION 'ACCESS_ADMIN_REQUIRED' USING errcode = '42501';
  END IF;
  RETURN v_actor;
END $$;
REVOKE ALL ON FUNCTION public.access_admin_actor(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ── issue_api_token / revoke_api_token (signed-in users) ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.issue_api_token(p_kind text, p_label text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.issue_api_token(text, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.issue_api_token(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_api_token(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.api_tokens;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'ACCESS_AUTH_REQUIRED' USING errcode = '42501'; END IF;
  IF p_id IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  SELECT * INTO v_row FROM public.api_tokens t WHERE t.id = p_id AND t.user_id = v_uid FOR UPDATE;
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.revoked_at IS NULL THEN
    UPDATE public.api_tokens SET revoked_at = now() WHERE id = p_id RETURNING * INTO v_row;
    INSERT INTO public.audit_log (user_id, event, payload)
      VALUES (v_uid, 'token.revoked', jsonb_build_object('id', v_row.id, 'kind', v_row.kind));
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'revoked_at', v_row.revoked_at);
END $$;
REVOKE ALL ON FUNCTION public.revoke_api_token(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.revoke_api_token(uuid) TO authenticated;

-- ── resolve_api_token / resolve_service_principal (service only) ──────────────────────────────
CREATE OR REPLACE FUNCTION public.resolve_api_token(p_hash text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.resolve_api_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_api_token(text) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_service_principal(p_hash text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.resolve_service_principal(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_service_principal(text) TO service_role;

-- ── admin_* (authenticated may call; access_admin_actor decides) ──────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_grant_feature(p_user uuid, p_feature text, p_actor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := public.access_admin_actor(p_actor);
  v_granted boolean;
BEGIN
  IF p_user IS NULL OR p_feature IS NULL OR p_feature !~ '^[a-z][a-z0-9_]{1,39}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user) THEN RETURN jsonb_build_object('ok', false, 'code', 'ACCESS_USER_NOT_FOUND'); END IF;
  INSERT INTO public.feature_grant (user_id, feature, granted_by) VALUES (p_user, p_feature, v_actor)
    ON CONFLICT (user_id, feature) DO NOTHING;
  v_granted := FOUND;
  IF v_granted THEN
    INSERT INTO public.audit_log (user_id, event, payload)
      VALUES (v_actor, 'access.feature_granted', jsonb_build_object('user_id', p_user, 'feature', p_feature));
  END IF;
  RETURN jsonb_build_object('ok', true, 'user_id', p_user, 'feature', p_feature, 'granted', v_granted);
END $$;
REVOKE ALL ON FUNCTION public.admin_grant_feature(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_grant_feature(uuid, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_revoke_feature(p_user uuid, p_feature text, p_actor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := public.access_admin_actor(p_actor);
  v_revoked boolean;
BEGIN
  IF p_user IS NULL OR p_feature IS NULL OR p_feature !~ '^[a-z][a-z0-9_]{1,39}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  DELETE FROM public.feature_grant WHERE user_id = p_user AND feature = p_feature;
  v_revoked := FOUND;
  IF v_revoked THEN
    INSERT INTO public.audit_log (user_id, event, payload)
      VALUES (v_actor, 'access.feature_revoked', jsonb_build_object('user_id', p_user, 'feature', p_feature));
  END IF;
  RETURN jsonb_build_object('ok', true, 'user_id', p_user, 'feature', p_feature, 'revoked', v_revoked);
END $$;
REVOKE ALL ON FUNCTION public.admin_revoke_feature(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revoke_feature(uuid, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_register_service_principal(p_kind text, p_token_hash text, p_tenant_scope jsonb, p_label text, p_actor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.admin_register_service_principal(text, text, jsonb, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_register_service_principal(text, text, jsonb, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_revoke_service_principal(p_id uuid, p_actor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := public.access_admin_actor(p_actor);
  v_row public.service_principal;
BEGIN
  IF p_id IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  SELECT * INTO v_row FROM public.service_principal s WHERE s.id = p_id FOR UPDATE;
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.revoked_at IS NULL THEN
    UPDATE public.service_principal SET revoked_at = now() WHERE id = p_id RETURNING * INTO v_row;
    INSERT INTO public.audit_log (user_id, event, payload)
      VALUES (v_actor, 'access.principal_revoked', jsonb_build_object('id', v_row.id, 'kind', v_row.kind));
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'revoked_at', v_row.revoked_at);
END $$;
REVOKE ALL ON FUNCTION public.admin_revoke_service_principal(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revoke_service_principal(uuid, uuid) TO authenticated, service_role;

-- ── Bootstrap: the owner is the only admin and holds exactly the reviewed 18 grants ───────────
-- The owner constant is the one used by 20260703190800_articles_queue_user_id_part_a. On a database
-- without that user (fresh local instance) the bootstrap is skipped with a NOTICE.
DO $$
DECLARE
  v_owner constant uuid := '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
  v_features constant text[] := ARRAY[
    'knowledge_reader', 'knowledge_capture', 'pa_shell_v3', 'knowledge_source_settings', 'life_completion',
    'brain_machine', 'brain_reading', 'brain_daily_loop', 'brain_daily_automation', 'brain_auto_analysis',
    'brain_policy_control', 'brain_jev_grants', 'knowledge_digest', 'semantic_search', 'workspaces',
    'article_quality', 'translate', 'digest'];
  v_admins integer;
  v_actual text[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_owner) THEN
    RAISE NOTICE 'access_model: owner user % not present; skipping admin and grant bootstrap', v_owner;
    RETURN;
  END IF;
  UPDATE public.profiles SET role = 'admin', updated_at = now() WHERE id = v_owner AND role <> 'admin';
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_owner AND p.role = 'admin') THEN
    RAISE EXCEPTION 'ACCESS_OWNER_PROFILE_MISSING';
  END IF;
  SELECT count(*) INTO v_admins FROM public.profiles WHERE role = 'admin';
  IF v_admins <> 1 THEN RAISE EXCEPTION 'ACCESS_ADMIN_NOT_UNIQUE: % admin profiles', v_admins; END IF;
  INSERT INTO public.feature_grant (user_id, feature, granted_by)
    SELECT v_owner, f, v_owner FROM unnest(v_features) AS f
    ON CONFLICT (user_id, feature) DO NOTHING;
  SELECT coalesce(array_agg(feature ORDER BY feature), '{}') INTO v_actual FROM public.feature_grant WHERE user_id = v_owner;
  IF v_actual <> (SELECT array_agg(f ORDER BY f) FROM unnest(v_features) AS f) THEN
    RAISE EXCEPTION 'ACCESS_OWNER_GRANTS_MISMATCH: %', array_to_string(v_actual, ',');
  END IF;
END $$;
COMMIT;
