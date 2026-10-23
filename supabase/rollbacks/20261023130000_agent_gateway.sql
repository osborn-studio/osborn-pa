-- Rollback of 20261023130000_agent_gateway: removes the call / idempotency / rate tables, every agent_* function (wrapper and
-- implementation), the helper schema and the erase-plan rows; restores the two-parameter issue_api_token and the previous
-- resolve_api_token (20261012100000_account_deletion); removes the `agent` kind, its constraints and the expires_at column.
-- Agent tokens are credentials of the feature being removed: they are deleted (they could not satisfy the restored kind
-- check anyway). Re-runnable: every step is guarded.
BEGIN;

-- Registry rows first (they hold regclass / regprocedure values that must not outlive their objects).
DELETE FROM account_erase_private.plan
 WHERE relation IN (SELECT c FROM unnest(ARRAY[to_regclass('public.agent_call_log'), to_regclass('public.agent_idempotency'), to_regclass('public.agent_rate_bucket')]) c WHERE c IS NOT NULL);
DELETE FROM account_erase_private.wrapped w
 WHERE w.public_fn IN (SELECT f FROM unnest(ARRAY[
   to_regprocedure('public.agent_call_observe(uuid,uuid,text,boolean,text,integer)'),
   to_regprocedure('public.agent_rate_take(uuid,uuid,text,timestamptz,integer)'),
   to_regprocedure('public.agent_capture(uuid,uuid,text,text,jsonb,jsonb)'),
   to_regprocedure('public.agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text)'),
   to_regprocedure('public.agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb)'),
   to_regprocedure('public.agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz)'),
   to_regprocedure('public.agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean)'),
   to_regprocedure('public.agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb)')]) f WHERE f IS NOT NULL);

DROP FUNCTION IF EXISTS public.agent_call_observe(uuid,uuid,text,boolean,text,integer);
DROP FUNCTION IF EXISTS public.agent_rate_take(uuid,uuid,text,timestamptz,integer);
DROP FUNCTION IF EXISTS public.agent_capture(uuid,uuid,text,text,jsonb,jsonb);
DROP FUNCTION IF EXISTS public.agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text);
DROP FUNCTION IF EXISTS public.agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb);
DROP FUNCTION IF EXISTS public.agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz);
DROP FUNCTION IF EXISTS public.agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean);
DROP FUNCTION IF EXISTS public.agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb);
DROP FUNCTION IF EXISTS account_erase_inner.agent_call_observe(uuid,uuid,text,boolean,text,integer);
DROP FUNCTION IF EXISTS account_erase_inner.agent_rate_take(uuid,uuid,text,timestamptz,integer);
DROP FUNCTION IF EXISTS account_erase_inner.agent_capture(uuid,uuid,text,text,jsonb,jsonb);
DROP FUNCTION IF EXISTS account_erase_inner.agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text);
DROP FUNCTION IF EXISTS account_erase_inner.agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb);
DROP FUNCTION IF EXISTS account_erase_inner.agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz);
DROP FUNCTION IF EXISTS account_erase_inner.agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean);
DROP FUNCTION IF EXISTS account_erase_inner.agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb);
DROP FUNCTION IF EXISTS public.agent_gateway_prune();
DROP SCHEMA IF EXISTS agent_gateway_private CASCADE;
DROP TABLE IF EXISTS public.agent_call_log, public.agent_idempotency, public.agent_rate_bucket;

-- Credentials: no agent token survives, the kind and its constraints go, the column goes.
DELETE FROM public.api_tokens WHERE kind = 'agent';
ALTER TABLE public.api_tokens DROP CONSTRAINT IF EXISTS api_tokens_agent_scopes_check;
ALTER TABLE public.api_tokens DROP CONSTRAINT IF EXISTS api_tokens_agent_expiry_check;
DO $c$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.api_tokens'::regclass AND conname = 'api_tokens_kind_check'
             AND pg_get_constraintdef(oid) LIKE '%''agent''%') THEN
    ALTER TABLE public.api_tokens DROP CONSTRAINT api_tokens_kind_check;
    ALTER TABLE public.api_tokens ADD CONSTRAINT api_tokens_kind_check CHECK (kind IS NULL OR kind IN ('clipper', 'ima_connector', 'bot'));
  END IF;
END $c$;
DROP INDEX IF EXISTS public.uq_api_tokens_user_id;
ALTER TABLE public.api_tokens DROP COLUMN IF EXISTS expires_at;   -- drops its column grant with it

-- issue_api_token: the two-parameter function of 20261012100000 (and its grants, access_model.sql:145).
DROP FUNCTION IF EXISTS public.issue_api_token(text, text, text[], integer);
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
END $$;
REVOKE ALL ON FUNCTION public.issue_api_token(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_api_token(text, text) TO authenticated;

-- resolve_api_token: the body of 20261012100000 (no expiry, {ok, id, user_id, kind}).
CREATE OR REPLACE FUNCTION public.resolve_api_token(p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.resolve_api_token(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_api_token(text) TO service_role;

COMMIT;
