-- OSBORN PA Agent Gateway, package G-a: credentials, call tables and idempotent write RPCs
-- (docs/superpowers/specs/2026-10-23-pa-agent-gateway-mcp-design.md §3.1, §3.5, §4.2).
--
--   §3.1  api_tokens gets the kind `agent`, an `expires_at` column, a scopes CHECK that applies to agent rows only
--         (historical `{clip,read}` values on other kinds stay as they are), and a column-level SELECT grant for the
--         new column. issue_api_token is rebuilt with two optional parameters (the two-parameter signature is
--         dropped, so there is exactly one overload); resolve_api_token also refuses expired tokens and returns
--         scopes + expires_at. Non-agent kinds behave exactly as before.
--   §3.5  agent_call_log / agent_idempotency / agent_rate_bucket: user-owned, composite FK (user_id, token_id) ->
--         api_tokens(user_id, id), RLS with an own-rows SELECT for clients, writes only through the service RPCs
--         below; erase-plan rows 12 / 14 / 16 (before api_tokens at 20). Every RPC takes the user as p_user and
--         is therefore moved behind the P6-a deletion-hold wrapper (account_erase_private.wrap), which is the
--         `account_erase_inner.hold(p_user)` fence the spec asks for.
--   §4.2  six single-transaction idempotent write RPCs (agent_capture, agent_goal_create, agent_goal_update,
--         agent_goal_complete, agent_goal_place, agent_event_move) plus agent_call_observe and agent_rate_take.
--         Shared skeleton: token-owner check (TOKEN_OWNER_MISMATCH, 42501) -> agent_idempotency insert-first (the
--         unique index serialises two sessions on one key: the second blocks until the first commits, then
--         replays or reports IDEMPOTENCY_MISMATCH) -> business write -> store the full response in the SAME
--         transaction. A business refusal (ok:false) removes the row again, so nothing but a committed success is
--         ever visible: there is no pending state to recover from. Rows older than 7 days are replaced on use and
--         removed by agent_gateway_prune().
--
-- Wire shapes: goals and events are returned in the exact shape of rowToWireFormat (canonical-goals.js /
-- canonical-schedule.js), so the gateway projection can be derived from the page services' output.
-- Date-time zones: PostgreSQL's `(date || ' ' || HH:MM)::timestamp AT TIME ZONE tz` is authoritative; the page-side
-- composeISO approximation (UTC-noon offset) only agrees with it away from DST switches (spec r7 P2-4).
--
-- Idempotent: the DDL is guarded; once a wrapper pair exists its function is left alone (a plain CREATE OR REPLACE
-- would overwrite the wrapper with the implementation on a re-run). Rollback: supabase/rollbacks/20261023130000_agent_gateway.sql.
BEGIN;

DO $m$
BEGIN
  IF to_regclass('public.api_tokens') IS NULL OR to_regprocedure('public.revoke_api_token(uuid)') IS NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_SCHEMA_REQUIRED: api_tokens (20261010100000_access_model) is missing';
  END IF;
  IF to_regprocedure('account_erase_private.wrap(regprocedure,text,regclass)') IS NULL OR to_regclass('account_erase_private.plan') IS NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_DELETION_GUARD_REQUIRED: the P6-a deletion hold (20261012100000_account_deletion) is missing';
  END IF;
  IF to_regprocedure('public.life_complete_command_core(integer,uuid,text,uuid,boolean,uuid,timestamptz,uuid,boolean)') IS NULL
     OR to_regprocedure('public.knowledge_capture_legacy(uuid,jsonb,jsonb)') IS NULL AND to_regprocedure('account_erase_inner.knowledge_capture_legacy(uuid,jsonb,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_SCHEMA_REQUIRED: life completion v2 / legacy capture is missing';
  END IF;
END $m$;

-- ── §3.1 api_tokens: kind, expiry, scopes ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.api_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS uq_api_tokens_user_id ON public.api_tokens(user_id, id);
DO $c$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.api_tokens'::regclass AND conname = 'api_tokens_kind_check'
             AND pg_get_constraintdef(oid) NOT LIKE '%''agent''%') THEN
    ALTER TABLE public.api_tokens DROP CONSTRAINT api_tokens_kind_check;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.api_tokens'::regclass AND conname = 'api_tokens_kind_check') THEN
    ALTER TABLE public.api_tokens ADD CONSTRAINT api_tokens_kind_check
      CHECK (kind IS NULL OR kind IN ('clipper', 'ima_connector', 'bot', 'agent'));
  END IF;
  -- Agent rows only: historical scope values on the other kinds ('clip', 'read') are not constrained.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.api_tokens'::regclass AND conname = 'api_tokens_agent_scopes_check') THEN
    ALTER TABLE public.api_tokens ADD CONSTRAINT api_tokens_agent_scopes_check
      CHECK (kind IS DISTINCT FROM 'agent'
             OR (cardinality(scopes) >= 1
                 AND scopes <@ ARRAY['knowledge:read', 'knowledge:capture', 'life:read', 'life:write']::text[]));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.api_tokens'::regclass AND conname = 'api_tokens_agent_expiry_check') THEN
    ALTER TABLE public.api_tokens ADD CONSTRAINT api_tokens_agent_expiry_check
      CHECK (kind IS DISTINCT FROM 'agent' OR expires_at IS NOT NULL);
  END IF;
END $c$;
-- The page reads its own rows through a column list (20261010100000): the new column needs its own grant.
GRANT SELECT (expires_at) ON public.api_tokens TO authenticated;

-- issue_api_token: exactly one overload. The body is the current one (20261012100000: deletion hold, one issuance
-- per user at a time, limit of 10 live tokens per kind, audit row) plus scopes and expiry for `agent`.
DROP FUNCTION IF EXISTS public.issue_api_token(text, text);
CREATE OR REPLACE FUNCTION public.issue_api_token(p_kind text, p_label text, p_scopes text[] DEFAULT '{}', p_expires_in_seconds integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_scopes text[] := '{}';
  v_expires timestamptz := NULL;
  v_random text;
  v_bytes bytea;
  v_token text;
  v_row public.api_tokens;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'ACCESS_AUTH_REQUIRED' USING errcode = '42501'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('clipper', 'ima_connector', 'bot', 'agent') THEN RAISE EXCEPTION 'TOKEN_KIND_INVALID' USING errcode = '22023'; END IF;
  IF v_label IS NOT NULL AND char_length(v_label) > 80 THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  IF p_kind = 'agent' THEN
    -- 1 .. 4 scopes from the allowed set, no NULL elements; the stored array is de-duplicated and ordered.
    IF p_scopes IS NULL OR cardinality(p_scopes) < 1 OR cardinality(p_scopes) > 16
       OR EXISTS (SELECT 1 FROM unnest(p_scopes) s WHERE s IS NULL OR s NOT IN ('knowledge:read', 'knowledge:capture', 'life:read', 'life:write')) THEN
      RAISE EXCEPTION 'TOKEN_SCOPES_INVALID' USING errcode = '22023';
    END IF;
    SELECT array_agg(s ORDER BY s COLLATE "C") INTO v_scopes FROM (SELECT DISTINCT u AS s FROM unnest(p_scopes) u) d;
    -- 1 hour .. 90 days, measured on the database clock (a client clock is never trusted).
    IF p_expires_in_seconds IS NULL OR p_expires_in_seconds < 3600 OR p_expires_in_seconds > 7776000 THEN
      RAISE EXCEPTION 'TOKEN_EXPIRY_INVALID' USING errcode = '22023';
    END IF;
    v_expires := now() + make_interval(secs => p_expires_in_seconds);
  ELSE
    IF p_scopes IS NULL OR cardinality(p_scopes) <> 0 THEN RAISE EXCEPTION 'TOKEN_SCOPES_INVALID' USING errcode = '22023'; END IF;
    IF p_expires_in_seconds IS NOT NULL THEN RAISE EXCEPTION 'TOKEN_EXPIRY_INVALID' USING errcode = '22023'; END IF;
  END IF;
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
  -- Live = unrevoked and unexpired (expires_at is NULL for every kind but agent, so other kinds count as before).
  IF (SELECT count(*) FROM public.api_tokens t WHERE t.user_id = v_uid AND t.kind = p_kind AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > now())) >= 10 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TOKEN_LIMIT');
  END IF;
  EXECUTE format('SELECT %s(32)', v_random) INTO v_bytes;
  v_token := rtrim(translate(encode(v_bytes, 'base64'), '+/', '-_'), '=');
  INSERT INTO public.api_tokens (user_id, name, token_hash, kind, label, scopes, expires_at)
    VALUES (v_uid, coalesce(v_label, p_kind), encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), p_kind, v_label, v_scopes, v_expires)
    RETURNING * INTO v_row;
  IF p_kind = 'agent' THEN
    INSERT INTO public.audit_log (user_id, event, payload)
      VALUES (v_uid, 'token.issued', jsonb_build_object('id', v_row.id, 'kind', v_row.kind, 'label', v_row.label,
                                                        'scopes', to_jsonb(v_row.scopes), 'expires_at', v_row.expires_at));
    RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'token', v_token, 'kind', v_row.kind, 'label', v_row.label,
                              'created_at', v_row.created_at, 'scopes', to_jsonb(v_row.scopes), 'expires_at', v_row.expires_at);
  END IF;
  INSERT INTO public.audit_log (user_id, event, payload)
    VALUES (v_uid, 'token.issued', jsonb_build_object('id', v_row.id, 'kind', v_row.kind, 'label', v_row.label));
  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'token', v_token, 'kind', v_row.kind, 'label', v_row.label, 'created_at', v_row.created_at);
END $$;
-- Supabase default privileges give EXECUTE to anon / authenticated / service_role directly, not through PUBLIC:
-- revoke all four, then grant the one role that may call it (access_model.sql:145).
REVOKE ALL ON FUNCTION public.issue_api_token(text, text, text[], integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_api_token(text, text, text[], integer) TO authenticated;

-- resolve_api_token: the current body (20261012100000: unrevoked, owner not being erased, last_used_at at most
-- once a minute) plus expiry. Expired and revoked are the same NOT_FOUND to the caller.
CREATE OR REPLACE FUNCTION public.resolve_api_token(p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_row public.api_tokens;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  SELECT * INTO v_row FROM public.api_tokens t WHERE t.token_hash = p_hash AND t.revoked_at IS NULL
    AND (t.expires_at IS NULL OR t.expires_at > now())
    AND NOT EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = t.user_id);
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.last_used_at IS NULL OR v_row.last_used_at < now() - interval '1 minute' THEN
    UPDATE public.api_tokens SET last_used_at = now() WHERE id = v_row.id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'user_id', v_row.user_id, 'kind', v_row.kind,
                            'scopes', to_jsonb(v_row.scopes), 'expires_at', v_row.expires_at);
END $$;
REVOKE ALL ON FUNCTION public.resolve_api_token(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_api_token(text) TO service_role;

-- ── §3.5 tables ───────────────────────────────────────────────────────────────────────────────────────────────────────
-- All three: user_id (auth.users, cascade) + token_id bound to the token's owner by a composite FK, RLS on, clients
-- read their own rows, nobody writes except the SECURITY DEFINER RPCs below.
CREATE TABLE IF NOT EXISTS public.agent_call_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_id uuid NOT NULL,
  tool text NOT NULL CHECK (char_length(tool) BETWEEN 1 AND 64),
  ok boolean NOT NULL,
  code text CHECK (code IS NULL OR char_length(code) BETWEEN 1 AND 64),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, token_id) REFERENCES public.api_tokens(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_call_log_token_recent ON public.agent_call_log(user_id, token_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_call_log_created ON public.agent_call_log(created_at);

CREATE TABLE IF NOT EXISTS public.agent_idempotency (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_id uuid NOT NULL,
  tool text NOT NULL CHECK (char_length(tool) BETWEEN 1 AND 64),
  idem_key text NOT NULL CHECK (char_length(idem_key) BETWEEN 1 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  http_status integer NOT NULL,
  response jsonb NOT NULL CHECK (pg_column_size(response) <= 65536),
  client_event_uuid uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (token_id, tool, idem_key),
  FOREIGN KEY (user_id, token_id) REFERENCES public.api_tokens(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_idempotency_created ON public.agent_idempotency(created_at);
CREATE INDEX IF NOT EXISTS idx_agent_idempotency_user ON public.agent_idempotency(user_id);

CREATE TABLE IF NOT EXISTS public.agent_rate_bucket (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_id uuid NOT NULL,                       -- the token that last touched the bucket (display only)
  tool_class text NOT NULL CHECK (tool_class IN ('read', 'write', 'search_day')),
  window_start timestamptz NOT NULL,
  count integer NOT NULL CHECK (count >= 0),
  PRIMARY KEY (user_id, tool_class, window_start),
  FOREIGN KEY (user_id, token_id) REFERENCES public.api_tokens(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_rate_bucket_window ON public.agent_rate_bucket(window_start);

ALTER TABLE public.agent_call_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_rate_bucket ENABLE ROW LEVEL SECURITY;
-- Supabase default privileges grant these roles everything on a new table: take it all back, then give clients the
-- own-rows SELECT. The idempotency table never exposes the stored response, request hash or capture event id.
REVOKE ALL ON public.agent_call_log, public.agent_idempotency, public.agent_rate_bucket FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.agent_call_log TO authenticated;
GRANT SELECT ON public.agent_rate_bucket TO authenticated;
GRANT SELECT (id, user_id, token_id, tool, created_at) ON public.agent_idempotency TO authenticated;
DO $p$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agent_call_log', 'agent_idempotency', 'agent_rate_bucket'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'own ' || t) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()))', 'own ' || t, t);
    END IF;
  END LOOP;
END $p$;

-- ── account deletion (P6-a): erase plan rows before api_tokens (ord 20) ──────────────────────────────────────────────────
-- FK CASCADE is only the backstop; the plan rows are what the erase audit sees. Conflicts on relation or ord are left alone.
INSERT INTO account_erase_private.plan (ord, relation, predicate) VALUES
  (12, 'public.agent_call_log'::regclass, 'user_id = $1'),
  (14, 'public.agent_idempotency'::regclass, 'user_id = $1'),
  (16, 'public.agent_rate_bucket'::regclass, 'user_id = $1')
ON CONFLICT DO NOTHING;

-- ── private helpers (no API role has any access) ──────────────────────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS agent_gateway_private;
REVOKE ALL ON SCHEMA agent_gateway_private FROM PUBLIC, anon, authenticated, service_role;

-- The token must be an agent token of exactly this user (spec §4.2, r4 P2-2). Revocation and expiry are NOT checked here:
-- the gateway resolved the token before the call, and a late audit write for a token that was revoked meanwhile is fine.
CREATE OR REPLACE FUNCTION agent_gateway_private.assert_token_owner(p_uid uuid, p_token uuid)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF p_uid IS NULL OR p_token IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.api_tokens t WHERE t.id = p_token AND t.user_id = p_uid AND t.kind = 'agent') THEN
    RAISE EXCEPTION 'TOKEN_OWNER_MISMATCH' USING errcode = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION agent_gateway_private.assert_token_owner(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION agent_gateway_private.tz_valid(p_tz text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_tz IS NOT NULL AND char_length(p_tz) BETWEEN 1 AND 64
     AND EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = p_tz)
$$;
REVOKE ALL ON FUNCTION agent_gateway_private.tz_valid(text) FROM PUBLIC, anon, authenticated, service_role;

-- ── agent_call_observe / agent_rate_take / agent_gateway_prune ────────────────────────────────────────────────────────
-- Created behind the deletion-hold wrapper (see the header). Written as one DO block per function so a re-run leaves
-- an installed wrapper pair alone.
DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_call_observe(uuid,uuid,text,boolean,text,integer)') IS NOT NULL THEN
    RAISE NOTICE 'agent_call_observe already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.agent_call_observe(uuid,uuid,text,boolean,text,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_UNWRAPPED_FUNCTION_PRESENT agent_call_observe';
  END IF;
  EXECUTE $f$
    CREATE FUNCTION public.agent_call_observe(p_user uuid, p_token uuid, p_tool text, p_ok boolean, p_code text, p_duration_ms integer)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $b$
    BEGIN
      PERFORM agent_gateway_private.assert_token_owner(p_user, p_token);
      IF p_tool IS NULL OR char_length(p_tool) NOT BETWEEN 1 AND 64 OR p_ok IS NULL
         OR (p_code IS NOT NULL AND char_length(p_code) NOT BETWEEN 1 AND 64)
         OR p_duration_ms IS NULL OR p_duration_ms < 0 THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
      END IF;
      -- Content-free by construction: tool name, outcome, error code, duration. No arguments, results, IP or user agent.
      INSERT INTO public.agent_call_log (user_id, token_id, tool, ok, code, duration_ms)
        VALUES (p_user, p_token, p_tool, p_ok, p_code, p_duration_ms);
      RETURN jsonb_build_object('ok', true);
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_call_observe(uuid,uuid,text,boolean,text,integer) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_call_observe(uuid,uuid,text,boolean,text,integer) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_call_observe(uuid,uuid,text,boolean,text,integer)'::regprocedure, 'user', NULL);
END $m$;

DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_rate_take(uuid,uuid,text,timestamptz,integer)') IS NOT NULL THEN
    RAISE NOTICE 'agent_rate_take already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.agent_rate_take(uuid,uuid,text,timestamptz,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_UNWRAPPED_FUNCTION_PRESENT agent_rate_take';
  END IF;
  EXECUTE $f$
    CREATE FUNCTION public.agent_rate_take(p_user uuid, p_token uuid, p_class text, p_window_start timestamptz, p_limit integer)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $b$
    DECLARE
      v_len interval;
      v_cur timestamptz;
      v_count integer;
      v_retry integer;
    BEGIN
      PERFORM agent_gateway_private.assert_token_owner(p_user, p_token);
      IF p_class IS NULL OR p_class NOT IN ('read', 'write', 'search_day') OR p_window_start IS NULL
         OR p_limit IS NULL OR p_limit < 1 OR p_limit > 1000000 THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
      END IF;
      -- Fixed windows: one minute for read / write, one UTC day for search_day. The caller names the window; it must be
      -- aligned and within one window of the database clock (clock skew), never an arbitrary bucket.
      IF p_class = 'search_day' THEN
        v_len := interval '1 day'; v_cur := pg_catalog.date_trunc('day', pg_catalog.clock_timestamp());
        IF pg_catalog.date_trunc('day', p_window_start) <> p_window_start THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      ELSE
        v_len := interval '1 minute'; v_cur := pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp());
        IF pg_catalog.date_trunc('minute', p_window_start) <> p_window_start THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      END IF;
      IF p_window_start < v_cur - v_len OR p_window_start > v_cur + v_len THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      INSERT INTO public.agent_rate_bucket (user_id, token_id, tool_class, window_start, count)
        VALUES (p_user, p_token, p_class, p_window_start, 1)
        ON CONFLICT (user_id, tool_class, window_start)
        DO UPDATE SET count = least(public.agent_rate_bucket.count, 2000000000) + 1, token_id = excluded.token_id
        RETURNING count INTO v_count;
      IF v_count > p_limit THEN
        v_retry := greatest(1, ceil(extract(epoch FROM (p_window_start + v_len - pg_catalog.clock_timestamp())))::integer);
        RETURN jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'retry_after_s', v_retry, 'count', v_count, 'limit', p_limit);
      END IF;
      RETURN jsonb_build_object('ok', true, 'count', v_count, 'limit', p_limit, 'remaining', p_limit - v_count);
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_rate_take(uuid,uuid,text,timestamptz,integer) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_rate_take(uuid,uuid,text,timestamptz,integer) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_rate_take(uuid,uuid,text,timestamptz,integer)'::regprocedure, 'user', NULL);
END $m$;

-- Retention (spec §3.5 / §4.2 / §4.3): call log 30 days, idempotency rows 7 days, rate buckets 2 days. No user argument by
-- design (service_role only, age-based): the cron calls it once; an erase in progress is unaffected (it deletes by user).
CREATE OR REPLACE FUNCTION public.agent_gateway_prune()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE n_log integer; n_idem integer; n_bucket integer;
BEGIN
  DELETE FROM public.agent_call_log WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS n_log = ROW_COUNT;
  DELETE FROM public.agent_idempotency WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS n_idem = ROW_COUNT;
  DELETE FROM public.agent_rate_bucket WHERE window_start < now() - interval '2 days';
  GET DIAGNOSTICS n_bucket = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'call_log', n_log, 'idempotency', n_idem, 'rate_bucket', n_bucket);
END $$;
REVOKE ALL ON FUNCTION public.agent_gateway_prune() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agent_gateway_prune() TO service_role;

-- ── §4.2 shared pieces for the write RPCs ─────────────────────────────────────────────────────────────────────────────
-- Same lists as @osborn-pa/domain (packages/domain/src/values.js); test-agent-gateway-db.mjs compares them.
CREATE OR REPLACE FUNCTION agent_gateway_private.goal_horizons()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['inbox', 'today', 'tomorrow', 'this_week', 'next_week', 'this_month', 'next_month', 'this_year', 'lifetime']::text[]
$$;
-- GOAL_STATUSES without `done`: completion only goes through agent_goal_complete (spec r8).
CREATE OR REPLACE FUNCTION agent_gateway_private.goal_work_statuses()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['todo', 'in_progress', 'blocked', 'deferred', 'cancelled']::text[]
$$;

CREATE OR REPLACE FUNCTION agent_gateway_private.refuse(p_code text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT jsonb_build_object('ok', false, 'code', p_code) $$;
CREATE OR REPLACE FUNCTION agent_gateway_private.invalid(p_message text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', left(p_message, 200))
$$;

-- Strict YYYY-MM-DD (PostgreSQL would also accept 'today', '20261101', ...). NULL when it is not a real calendar date.
CREATE OR REPLACE FUNCTION agent_gateway_private.parse_date(p_text text)
RETURNS date LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF p_text IS NULL OR p_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN NULL; END IF;
  RETURN p_text::date;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END $$;
-- RFC 3339 instants only; NULL otherwise (and for infinity).
CREATE OR REPLACE FUNCTION agent_gateway_private.parse_instant(p_text text)
RETURNS timestamptz LANGUAGE plpgsql STABLE SET search_path = '' SET timezone = 'UTC' AS $$
DECLARE v timestamptz;
BEGIN
  IF p_text IS NULL OR p_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN RETURN NULL; END IF;
  v := p_text::timestamptz;
  RETURN CASE WHEN isfinite(v) THEN v ELSE NULL END;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION agent_gateway_private.valid_hhmm(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT p_text IS NOT NULL AND p_text ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' $$;

-- rowToWireFormat of canonical-goals.js / canonical-schedule.js, key for key.
CREATE OR REPLACE FUNCTION agent_gateway_private.goal_wire(g public.goals)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' SET timezone = 'UTC' AS $$
  SELECT jsonb_build_object(
    'id', g.id, 'text', g.title, 'column', coalesce(nullif(g.column_name, ''), 'today'), 'done', coalesce(g.done, false), 'doneAt', g.done_at,
    'archived', coalesce(g.archived, false), 'archivedAt', g.archived_at, 'status', coalesce(nullif(g.status, ''), 'todo'),
    'note', coalesce(g.notes, ''), 'targetDate', g.target_date, 'dueAt', g.due_at, 'timezone', coalesce(nullif(g.timezone, ''), 'Asia/Shanghai'),
    'rolloverPolicy', coalesce(nullif(g.rollover_policy, ''), 'automatic'), 'priorityScore', g.priority_score,
    'priorityReason', nullif(g.priority_reason, ''), 'pinnedPriority', coalesce(g.pinned_priority, false), 'parentGoalId', g.parent_goal_id,
    'scheduledAt', g.scheduled_at, 'startAt', g.start_at, 'endAt', g.end_at, 'color', NULL,
    'createdAt', g.created_at, 'updatedAt', g.updated_at, 'notionPageId', nullif(g.notion_page_id, ''))
$$;
CREATE OR REPLACE FUNCTION agent_gateway_private.event_wire(e public.calendar_events)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' SET timezone = 'UTC' AS $$
  SELECT jsonb_build_object(
    'id', e.id, 'title', e.title, 'date', e.date,
    'timeStart', CASE WHEN e.start_at IS NULL THEN NULL ELSE to_char(e.start_at AT TIME ZONE coalesce(nullif(e.timezone, ''), 'Asia/Shanghai'), 'HH24:MI') END,
    'timeEnd', CASE WHEN e.end_at IS NULL THEN NULL ELSE to_char(e.end_at AT TIME ZONE coalesce(nullif(e.timezone, ''), 'Asia/Shanghai'), 'HH24:MI') END,
    'category', nullif(e.category, ''), 'done', coalesce(e.done, false), 'notes', nullif(e.notes, ''), 'status', e.status,
    'timezone', coalesce(nullif(e.timezone, ''), 'Asia/Shanghai'), 'notionPageId', nullif(e.notion_page_id, ''),
    'createdAt', e.created_at, 'updatedAt', e.updated_at)
$$;
REVOKE ALL ON FUNCTION agent_gateway_private.goal_horizons(), agent_gateway_private.goal_work_statuses(), agent_gateway_private.refuse(text),
  agent_gateway_private.invalid(text), agent_gateway_private.parse_date(text), agent_gateway_private.parse_instant(text),
  agent_gateway_private.valid_hhmm(text), agent_gateway_private.goal_wire(public.goals), agent_gateway_private.event_wire(public.calendar_events)
  FROM PUBLIC, anon, authenticated, service_role;

-- Idempotency skeleton (spec §4.2). state: 'new' (this transaction owns the row and must conclude it), 'replay' (the first
-- response, identical request) or 'mismatch' (same key, different request). The insert comes first so the unique index
-- serialises two sessions on one key: the second blocks until the first commits (then replays or mismatches) or rolls back
-- (then it performs the write itself). The row is created with placeholder values that never leave the transaction.
CREATE OR REPLACE FUNCTION agent_gateway_private.idem_begin(p_uid uuid, p_token uuid, p_tool text, p_key text, p_hash text, p_with_event boolean)
RETURNS TABLE (o_state text, o_id uuid, o_response jsonb, o_event uuid) LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE v_id uuid; v_event uuid; v_hash text; v_resp jsonb;
BEGIN
  PERFORM agent_gateway_private.assert_token_owner(p_uid, p_token);
  IF p_tool IS NULL OR p_key IS NULL OR char_length(p_key) NOT BETWEEN 1 AND 128 OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  -- A row past the 7-day window is a new request (the prune function deletes them in bulk; this makes the window exact
  -- whether or not it has run). A concurrent session on the same key waits on this row's lock.
  DELETE FROM public.agent_idempotency i WHERE i.token_id = p_token AND i.tool = p_tool AND i.idem_key = p_key
     AND i.user_id = p_uid AND i.created_at < now() - interval '7 days';
  INSERT INTO public.agent_idempotency (user_id, token_id, tool, idem_key, request_hash, http_status, response, client_event_uuid)
    VALUES (p_uid, p_token, p_tool, p_key, p_hash, 0, '{}'::jsonb, CASE WHEN p_with_event THEN gen_random_uuid() END)
    ON CONFLICT (token_id, tool, idem_key) DO NOTHING
    RETURNING public.agent_idempotency.id, public.agent_idempotency.client_event_uuid INTO v_id, v_event;
  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT 'new'::text, v_id, NULL::jsonb, v_event;
    RETURN;
  END IF;
  -- The conflicting row was committed by another transaction. Replay is bound to the user as well as the token.
  SELECT i.request_hash, i.response INTO v_hash, v_resp FROM public.agent_idempotency i
   WHERE i.user_id = p_uid AND i.token_id = p_token AND i.tool = p_tool AND i.idem_key = p_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_RETRY' USING errcode = '40001'; END IF;
  IF v_hash <> p_hash THEN RETURN QUERY SELECT 'mismatch'::text, NULL::uuid, NULL::jsonb, NULL::uuid; RETURN; END IF;
  RETURN QUERY SELECT 'replay'::text, NULL::uuid, v_resp, NULL::uuid;
END $$;
-- A committed success stores its full response in the same transaction; a refusal (ok:false) removes the row again so
-- nothing but a success is ever visible to another session.
CREATE OR REPLACE FUNCTION agent_gateway_private.idem_conclude(p_id uuid, p_response jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
BEGIN
  IF p_response ->> 'ok' = 'true' THEN
    UPDATE public.agent_idempotency SET http_status = 200, response = p_response WHERE id = p_id;
  ELSE
    DELETE FROM public.agent_idempotency WHERE id = p_id;
  END IF;
  RETURN p_response;
END $$;
REVOKE ALL ON FUNCTION agent_gateway_private.idem_begin(uuid, uuid, text, text, text, boolean), agent_gateway_private.idem_conclude(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- ── agent_goal_create ─────────────────────────────────────────────────────────────────────────────────────────────────
DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text)') IS NOT NULL THEN
    RAISE NOTICE 'agent_goal_create already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_UNWRAPPED_FUNCTION_PRESENT agent_goal_create';
  END IF;
  EXECUTE $f$
    CREATE FUNCTION public.agent_goal_create(p_user uuid, p_token uuid, p_key text, p_hash text, p_text text, p_horizon text, p_target_date text,
      p_due_at timestamptz, p_note text, p_parent_goal_id uuid, p_priority_score numeric, p_timezone text)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $b$
    DECLARE
      v_i record; v_text text := btrim(coalesce(p_text, '')); v_horizon text := coalesce(p_horizon, 'inbox'); v_date date; v_g public.goals;
    BEGIN
      PERFORM agent_gateway_private.assert_token_owner(p_user, p_token);
      IF char_length(v_text) NOT BETWEEN 1 AND 500 THEN RETURN agent_gateway_private.invalid('text must be 1 to 500 characters'); END IF;
      IF NOT (v_horizon = ANY (agent_gateway_private.goal_horizons())) THEN RETURN agent_gateway_private.invalid('unknown horizon'); END IF;
      IF p_target_date IS NOT NULL THEN
        v_date := agent_gateway_private.parse_date(p_target_date);
        IF v_date IS NULL THEN RETURN agent_gateway_private.invalid('target_date must be a calendar date YYYY-MM-DD'); END IF;
      END IF;
      IF p_due_at IS NOT NULL AND NOT isfinite(p_due_at) THEN RETURN agent_gateway_private.invalid('due_at must be a finite instant'); END IF;
      IF p_note IS NOT NULL AND char_length(p_note) > 2000 THEN RETURN agent_gateway_private.invalid('note is limited to 2000 characters'); END IF;
      IF p_priority_score IS NOT NULL AND (p_priority_score = 'NaN'::numeric OR abs(p_priority_score) = 'Infinity'::numeric) THEN
        RETURN agent_gateway_private.invalid('priority_score must be a finite number');
      END IF;
      IF p_timezone IS NOT NULL AND NOT agent_gateway_private.tz_valid(p_timezone) THEN RETURN agent_gateway_private.invalid('timezone must be an IANA zone name'); END IF;
      SELECT * INTO v_i FROM agent_gateway_private.idem_begin(p_user, p_token, 'pa.goals.create', p_key, p_hash, false);
      IF v_i.o_state = 'replay' THEN RETURN v_i.o_response; END IF;
      IF v_i.o_state = 'mismatch' THEN RETURN agent_gateway_private.refuse('IDEMPOTENCY_MISMATCH'); END IF;
      IF p_parent_goal_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.goals g WHERE g.id = p_parent_goal_id AND g.user_id = p_user) THEN
        RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('NOT_FOUND'));
      END IF;
      -- createGoal (canonical-goals.js): title / column_name / status todo / source channel / notes + the optional columns.
      INSERT INTO public.goals (user_id, title, column_name, status, source_channel, notes, target_date, due_at, parent_goal_id,
                                priority_score, timezone, rollover_policy)
        VALUES (p_user, v_text, v_horizon, 'todo', 'agent', nullif(p_note, ''), v_date, p_due_at, p_parent_goal_id,
                p_priority_score, coalesce(p_timezone, 'Asia/Shanghai'), 'automatic')
        RETURNING * INTO v_g;
      RETURN agent_gateway_private.idem_conclude(v_i.o_id, jsonb_build_object('ok', true, 'goal', agent_gateway_private.goal_wire(v_g)));
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_goal_create(uuid,uuid,text,text,text,text,text,timestamptz,text,uuid,numeric,text)'::regprocedure, 'user', NULL);
END $m$;

-- ── agent_goal_update ─────────────────────────────────────────────────────────────────────────────────────────────────
-- Patch keys: text, horizon, status (todo|in_progress|blocked|deferred|cancelled), note, target_date, due_at, priority_score,
-- pinned. JSON null clears note / target_date / due_at / priority_score. Anything else is INVALID_INPUT; `done` and
-- status 'done' are explicitly refused (completion is agent_goal_complete). It only ever writes the goal row.
DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb)') IS NOT NULL THEN
    RAISE NOTICE 'agent_goal_update already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_UNWRAPPED_FUNCTION_PRESENT agent_goal_update';
  END IF;
  EXECUTE $f$
    CREATE FUNCTION public.agent_goal_update(p_user uuid, p_token uuid, p_key text, p_hash text, p_goal_id uuid, p_if_unmodified_since timestamptz, p_patch jsonb)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $b$
    DECLARE
      v_i record; v_k text; v_g public.goals; v_new public.goals;
      h_text boolean; h_horizon boolean; h_status boolean; h_note boolean; h_target boolean; h_due boolean; h_prio boolean; h_pinned boolean;
      v_text text; v_horizon text; v_status text; v_note text; v_target date; v_due timestamptz; v_prio numeric; v_pinned boolean;
    BEGIN
      PERFORM agent_gateway_private.assert_token_owner(p_user, p_token);
      IF p_goal_id IS NULL OR p_if_unmodified_since IS NULL OR NOT isfinite(p_if_unmodified_since) THEN
        RETURN agent_gateway_private.invalid('goal_id and if_unmodified_since are required');
      END IF;
      IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_patch = '{}'::jsonb THEN RETURN agent_gateway_private.invalid('patch must be a non-empty object'); END IF;
      FOR v_k IN SELECT jsonb_object_keys(p_patch) LOOP
        IF v_k IN ('done', 'done_at', 'archived', 'archived_at') THEN
          RETURN agent_gateway_private.invalid('completion is changed with pa.goals.complete, not with an update');
        END IF;
        IF v_k NOT IN ('text', 'horizon', 'status', 'note', 'target_date', 'due_at', 'priority_score', 'pinned') THEN
          RETURN agent_gateway_private.invalid('unknown patch key ' || left(v_k, 64));
        END IF;
      END LOOP;
      h_text := p_patch ? 'text'; h_horizon := p_patch ? 'horizon'; h_status := p_patch ? 'status'; h_note := p_patch ? 'note';
      h_target := p_patch ? 'target_date'; h_due := p_patch ? 'due_at'; h_prio := p_patch ? 'priority_score'; h_pinned := p_patch ? 'pinned';
      IF h_text THEN
        IF jsonb_typeof(p_patch -> 'text') <> 'string' THEN RETURN agent_gateway_private.invalid('text must be a string'); END IF;
        v_text := btrim(p_patch ->> 'text');
        IF char_length(v_text) NOT BETWEEN 1 AND 500 THEN RETURN agent_gateway_private.invalid('text must be 1 to 500 characters'); END IF;
      END IF;
      IF h_horizon THEN
        IF jsonb_typeof(p_patch -> 'horizon') <> 'string' OR NOT ((p_patch ->> 'horizon') = ANY (agent_gateway_private.goal_horizons())) THEN
          RETURN agent_gateway_private.invalid('unknown horizon');
        END IF;
        v_horizon := p_patch ->> 'horizon';
      END IF;
      IF h_status THEN
        IF jsonb_typeof(p_patch -> 'status') <> 'string' THEN RETURN agent_gateway_private.invalid('status must be a string'); END IF;
        v_status := p_patch ->> 'status';
        IF v_status = 'done' THEN RETURN agent_gateway_private.invalid('status done is set with pa.goals.complete'); END IF;
        IF NOT (v_status = ANY (agent_gateway_private.goal_work_statuses())) THEN RETURN agent_gateway_private.invalid('unknown status'); END IF;
      END IF;
      IF h_note THEN
        IF jsonb_typeof(p_patch -> 'note') NOT IN ('string', 'null') THEN RETURN agent_gateway_private.invalid('note must be a string or null'); END IF;
        v_note := nullif(p_patch ->> 'note', '');
        IF char_length(v_note) > 2000 THEN RETURN agent_gateway_private.invalid('note is limited to 2000 characters'); END IF;
      END IF;
      IF h_target THEN
        IF jsonb_typeof(p_patch -> 'target_date') NOT IN ('string', 'null') THEN RETURN agent_gateway_private.invalid('target_date must be YYYY-MM-DD or null'); END IF;
        IF jsonb_typeof(p_patch -> 'target_date') = 'string' THEN
          v_target := agent_gateway_private.parse_date(p_patch ->> 'target_date');
          IF v_target IS NULL THEN RETURN agent_gateway_private.invalid('target_date must be a calendar date YYYY-MM-DD'); END IF;
        END IF;
      END IF;
      IF h_due THEN
        IF jsonb_typeof(p_patch -> 'due_at') NOT IN ('string', 'null') THEN RETURN agent_gateway_private.invalid('due_at must be an RFC 3339 instant or null'); END IF;
        IF jsonb_typeof(p_patch -> 'due_at') = 'string' THEN
          v_due := agent_gateway_private.parse_instant(p_patch ->> 'due_at');
          IF v_due IS NULL THEN RETURN agent_gateway_private.invalid('due_at must be an RFC 3339 instant'); END IF;
        END IF;
      END IF;
      IF h_prio THEN
        IF jsonb_typeof(p_patch -> 'priority_score') NOT IN ('number', 'null') THEN RETURN agent_gateway_private.invalid('priority_score must be a number or null'); END IF;
        v_prio := (p_patch ->> 'priority_score')::numeric;
      END IF;
      IF h_pinned THEN
        IF jsonb_typeof(p_patch -> 'pinned') <> 'boolean' THEN RETURN agent_gateway_private.invalid('pinned must be a boolean'); END IF;
        v_pinned := (p_patch ->> 'pinned')::boolean;
      END IF;
      SELECT * INTO v_i FROM agent_gateway_private.idem_begin(p_user, p_token, 'pa.goals.update', p_key, p_hash, false);
      IF v_i.o_state = 'replay' THEN RETURN v_i.o_response; END IF;
      IF v_i.o_state = 'mismatch' THEN RETURN agent_gateway_private.refuse('IDEMPOTENCY_MISMATCH'); END IF;
      -- Another user's goal is NOT_FOUND, never STALE_UPDATE: a version mismatch must not reveal that it exists.
      SELECT * INTO v_g FROM public.goals g WHERE g.id = p_goal_id AND g.user_id = p_user FOR UPDATE;
      IF NOT FOUND THEN RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('NOT_FOUND')); END IF;
      IF v_g.updated_at <> p_if_unmodified_since THEN RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('STALE_UPDATE')); END IF;
      IF h_status AND (v_g.done OR v_g.status = 'done') THEN
        RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.invalid('the goal is done; reopen it with pa.goals.complete before changing its status'));
      END IF;
      -- updateGoal (canonical-goals.js) minus completion: a horizon change makes the rollover manual.
      UPDATE public.goals g SET
        title = CASE WHEN h_text THEN v_text ELSE g.title END,
        column_name = CASE WHEN h_horizon THEN v_horizon ELSE g.column_name END,
        rollover_policy = CASE WHEN h_horizon THEN 'manual' ELSE g.rollover_policy END,
        status = CASE WHEN h_status THEN v_status ELSE g.status END,
        notes = CASE WHEN h_note THEN v_note ELSE g.notes END,
        target_date = CASE WHEN h_target THEN v_target ELSE g.target_date END,
        due_at = CASE WHEN h_due THEN v_due ELSE g.due_at END,
        priority_score = CASE WHEN h_prio THEN v_prio ELSE g.priority_score END,
        pinned_priority = CASE WHEN h_pinned THEN v_pinned ELSE g.pinned_priority END
       WHERE g.id = p_goal_id AND g.user_id = p_user
       RETURNING * INTO v_new;
      RETURN agent_gateway_private.idem_conclude(v_i.o_id, jsonb_build_object('ok', true, 'goal', agent_gateway_private.goal_wire(v_new)));
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_goal_update(uuid,uuid,text,text,uuid,timestamptz,jsonb)'::regprocedure, 'user', NULL);
END $m$;

-- ── agent_goal_complete ───────────────────────────────────────────────────────────────────────────────────────────────
-- Delegates to the existing completion state machine (previous_work_status, reopened_from, done_at, linked events in the same
-- transaction): life_complete_command_core(p_protocol := 2, ..., p_apply_links := true). VERSION_CONFLICT -> STALE_UPDATE.
DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz)') IS NOT NULL THEN
    RAISE NOTICE 'agent_goal_complete already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_UNWRAPPED_FUNCTION_PRESENT agent_goal_complete';
  END IF;
  EXECUTE $f$
    CREATE FUNCTION public.agent_goal_complete(p_user uuid, p_token uuid, p_key text, p_hash text, p_goal_id uuid, p_done boolean, p_if_unmodified_since timestamptz)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $b$
    DECLARE
      v_i record; v_core jsonb; v_g public.goals; v_msg text;
    BEGIN
      PERFORM agent_gateway_private.assert_token_owner(p_user, p_token);
      IF p_goal_id IS NULL OR p_done IS NULL OR p_if_unmodified_since IS NULL OR NOT isfinite(p_if_unmodified_since) THEN
        RETURN agent_gateway_private.invalid('goal_id, done and if_unmodified_since are required');
      END IF;
      SELECT * INTO v_i FROM agent_gateway_private.idem_begin(p_user, p_token, 'pa.goals.complete', p_key, p_hash, false);
      IF v_i.o_state = 'replay' THEN RETURN v_i.o_response; END IF;
      IF v_i.o_state = 'mismatch' THEN RETURN agent_gateway_private.refuse('IDEMPOTENCY_MISMATCH'); END IF;
      IF NOT EXISTS (SELECT 1 FROM public.goals g WHERE g.id = p_goal_id AND g.user_id = p_user) THEN
        RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('NOT_FOUND'));
      END IF;
      BEGIN
        v_core := public.life_complete_command_core(2, p_user, 'goal', p_goal_id, p_done, gen_random_uuid(), p_if_unmodified_since, NULL, true);
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
        IF v_msg = 'VERSION_CONFLICT' THEN RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('STALE_UPDATE')); END IF;
        IF v_msg = 'NOT_FOUND' THEN RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('NOT_FOUND')); END IF;
        RAISE;
      END;
      SELECT * INTO v_g FROM public.goals g WHERE g.id = p_goal_id AND g.user_id = p_user;
      RETURN agent_gateway_private.idem_conclude(v_i.o_id, jsonb_build_object('ok', true, 'goal', agent_gateway_private.goal_wire(v_g),
        'synced_events', jsonb_array_length(coalesce(v_core -> 'events', '[]'::jsonb))));
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_goal_complete(uuid,uuid,text,text,uuid,boolean,timestamptz)'::regprocedure, 'user', NULL);
END $m$;

-- ── agent_goal_place ──────────────────────────────────────────────────────────────────────────────────────────────────
-- linkCanonicalGoalToEvent (canonical-life-links.js) in one transaction. Zone arithmetic is PostgreSQL's:
-- (date || ' ' || HH:MM)::timestamp AT TIME ZONE tz (a local time inside a DST gap reads as the offset before the switch,
-- one that occurs twice as the second occurrence; the page-side composeISO approximation can differ on those days).
DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean)') IS NOT NULL THEN
    RAISE NOTICE 'agent_goal_place already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_UNWRAPPED_FUNCTION_PRESENT agent_goal_place';
  END IF;
  EXECUTE $f$
    CREATE FUNCTION public.agent_goal_place(p_user uuid, p_token uuid, p_key text, p_hash text, p_goal_id uuid, p_date text, p_time_start text,
      p_time_end text, p_timezone text, p_sync_completion boolean)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $b$
    DECLARE
      v_i record; v_date date; v_g public.goals; v_tz text; v_start timestamptz; v_end timestamptz; v_event public.calendar_events; v_link uuid;
      v_sync boolean := coalesce(p_sync_completion, true);
    BEGIN
      PERFORM agent_gateway_private.assert_token_owner(p_user, p_token);
      IF p_goal_id IS NULL THEN RETURN agent_gateway_private.invalid('goal_id is required'); END IF;
      v_date := agent_gateway_private.parse_date(p_date);
      IF v_date IS NULL THEN RETURN agent_gateway_private.invalid('date must be a calendar date YYYY-MM-DD'); END IF;
      IF p_time_start IS NOT NULL AND NOT agent_gateway_private.valid_hhmm(p_time_start) THEN RETURN agent_gateway_private.invalid('time_start must be HH:MM'); END IF;
      IF p_time_end IS NOT NULL AND NOT agent_gateway_private.valid_hhmm(p_time_end) THEN RETURN agent_gateway_private.invalid('time_end must be HH:MM'); END IF;
      IF p_timezone IS NOT NULL AND NOT agent_gateway_private.tz_valid(p_timezone) THEN RETURN agent_gateway_private.invalid('timezone must be an IANA zone name'); END IF;
      SELECT * INTO v_i FROM agent_gateway_private.idem_begin(p_user, p_token, 'pa.schedule.place', p_key, p_hash, false);
      IF v_i.o_state = 'replay' THEN RETURN v_i.o_response; END IF;
      IF v_i.o_state = 'mismatch' THEN RETURN agent_gateway_private.refuse('IDEMPOTENCY_MISMATCH'); END IF;
      SELECT * INTO v_g FROM public.goals g WHERE g.id = p_goal_id AND g.user_id = p_user FOR SHARE;
      IF NOT FOUND THEN RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('NOT_FOUND')); END IF;
      v_tz := coalesce(p_timezone, nullif(v_g.timezone, ''), 'Asia/Shanghai');
      IF NOT agent_gateway_private.tz_valid(v_tz) THEN
        RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.invalid('the goal has no valid timezone; pass one'));
      END IF;
      IF p_time_start IS NOT NULL THEN v_start := (v_date::text || ' ' || p_time_start)::timestamp AT TIME ZONE v_tz; END IF;
      IF p_time_end IS NOT NULL THEN v_end := (v_date::text || ' ' || p_time_end)::timestamp AT TIME ZONE v_tz; END IF;
      IF v_start IS NOT NULL AND v_end IS NOT NULL AND v_end <= v_start THEN
        RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.invalid('time_end must be after time_start on the same date'));
      END IF;
      INSERT INTO public.calendar_events (user_id, title, date, start_at, end_at, category, timezone, source_channel, status)
        VALUES (p_user, v_g.title, v_date, v_start, v_end, 'work', v_tz, 'agent', 'scheduled')
        RETURNING * INTO v_event;
      INSERT INTO public.goal_event_links (user_id, goal_id, event_id, link_type, sync_completion)
        VALUES (p_user, v_g.id, v_event.id, 'scheduled_for', v_sync)
        RETURNING id INTO v_link;
      RETURN agent_gateway_private.idem_conclude(v_i.o_id, jsonb_build_object('ok', true, 'goal_id', v_g.id,
        'event', agent_gateway_private.event_wire(v_event), 'link_id', v_link, 'sync_completion', v_sync));
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_goal_place(uuid,uuid,text,text,uuid,text,text,text,text,boolean)'::regprocedure, 'user', NULL);
END $m$;

-- ── agent_event_move ──────────────────────────────────────────────────────────────────────────────────────────────────
-- Patch keys: date, time_start, time_end (JSON null clears end_at), timezone. Omitted = keep the existing LOCAL wall clock
-- (a date-only move lands on the new date at the same local time; a timezone change keeps the local time and recomputes the
-- instant). Not updateScheduleItem: that one does not recompute timestamps when only the date changes and drops the timezone.
DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb)') IS NOT NULL THEN
    RAISE NOTICE 'agent_event_move already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_UNWRAPPED_FUNCTION_PRESENT agent_event_move';
  END IF;
  EXECUTE $f$
    CREATE FUNCTION public.agent_event_move(p_user uuid, p_token uuid, p_key text, p_hash text, p_event_id uuid, p_if_unmodified_since timestamptz, p_patch jsonb)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $b$
    DECLARE
      v_i record; v_k text; v_e public.calendar_events; v_new public.calendar_events;
      h_date boolean; h_start boolean; h_end boolean; h_tz boolean;
      v_old_tz text; v_new_tz text; v_new_date date; v_old_start text; v_old_end text; v_new_start text; v_new_end text;
      v_start timestamptz; v_end timestamptz;
    BEGIN
      PERFORM agent_gateway_private.assert_token_owner(p_user, p_token);
      IF p_event_id IS NULL OR p_if_unmodified_since IS NULL OR NOT isfinite(p_if_unmodified_since) THEN
        RETURN agent_gateway_private.invalid('event_id and if_unmodified_since are required');
      END IF;
      IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_patch = '{}'::jsonb THEN RETURN agent_gateway_private.invalid('patch must be a non-empty object'); END IF;
      FOR v_k IN SELECT jsonb_object_keys(p_patch) LOOP
        IF v_k NOT IN ('date', 'time_start', 'time_end', 'timezone') THEN RETURN agent_gateway_private.invalid('unknown patch key ' || left(v_k, 64)); END IF;
      END LOOP;
      h_date := p_patch ? 'date'; h_start := p_patch ? 'time_start'; h_end := p_patch ? 'time_end'; h_tz := p_patch ? 'timezone';
      IF h_date THEN
        IF jsonb_typeof(p_patch -> 'date') <> 'string' OR agent_gateway_private.parse_date(p_patch ->> 'date') IS NULL THEN
          RETURN agent_gateway_private.invalid('date must be a calendar date YYYY-MM-DD');
        END IF;
        v_new_date := (p_patch ->> 'date')::date;
      END IF;
      IF h_start THEN
        IF jsonb_typeof(p_patch -> 'time_start') <> 'string' OR NOT agent_gateway_private.valid_hhmm(p_patch ->> 'time_start') THEN
          RETURN agent_gateway_private.invalid('time_start must be HH:MM');
        END IF;
        v_new_start := p_patch ->> 'time_start';
      END IF;
      IF h_end THEN
        IF jsonb_typeof(p_patch -> 'time_end') NOT IN ('string', 'null') OR (jsonb_typeof(p_patch -> 'time_end') = 'string' AND NOT agent_gateway_private.valid_hhmm(p_patch ->> 'time_end')) THEN
          RETURN agent_gateway_private.invalid('time_end must be HH:MM or null');
        END IF;
        v_new_end := p_patch ->> 'time_end';
      END IF;
      IF h_tz THEN
        IF jsonb_typeof(p_patch -> 'timezone') <> 'string' OR NOT agent_gateway_private.tz_valid(p_patch ->> 'timezone') THEN
          RETURN agent_gateway_private.invalid('timezone must be an IANA zone name');
        END IF;
      END IF;
      SELECT * INTO v_i FROM agent_gateway_private.idem_begin(p_user, p_token, 'pa.schedule.move', p_key, p_hash, false);
      IF v_i.o_state = 'replay' THEN RETURN v_i.o_response; END IF;
      IF v_i.o_state = 'mismatch' THEN RETURN agent_gateway_private.refuse('IDEMPOTENCY_MISMATCH'); END IF;
      SELECT * INTO v_e FROM public.calendar_events e WHERE e.id = p_event_id AND e.user_id = p_user FOR UPDATE;
      IF NOT FOUND THEN RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('NOT_FOUND')); END IF;
      IF v_e.updated_at <> p_if_unmodified_since THEN RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.refuse('STALE_UPDATE')); END IF;
      v_old_tz := coalesce(nullif(v_e.timezone, ''), 'Asia/Shanghai');
      IF agent_gateway_private.tz_valid(v_old_tz) THEN
        -- Existing local wall clock, read in the event's own zone.
        v_old_start := CASE WHEN v_e.start_at IS NULL THEN NULL ELSE to_char(v_e.start_at AT TIME ZONE v_old_tz, 'HH24:MI') END;
        v_old_end := CASE WHEN v_e.end_at IS NULL THEN NULL ELSE to_char(v_e.end_at AT TIME ZONE v_old_tz, 'HH24:MI') END;
      ELSIF NOT (h_tz AND h_start AND (h_end OR v_e.end_at IS NULL)) THEN
        -- A stored zone PostgreSQL does not know cannot be read: the caller must restate the zone and the times.
        RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.invalid('the stored timezone of the event is not recognised; pass timezone and time_start (and time_end)'));
      END IF;
      v_new_tz := CASE WHEN h_tz THEN p_patch ->> 'timezone' ELSE v_old_tz END;
      IF NOT h_date THEN
        v_new_date := coalesce(v_e.date, CASE WHEN v_e.start_at IS NOT NULL AND agent_gateway_private.tz_valid(v_old_tz) THEN (v_e.start_at AT TIME ZONE v_old_tz)::date END);
      END IF;
      IF v_new_date IS NULL THEN RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.invalid('the event has no date; pass one')); END IF;
      IF NOT h_start THEN v_new_start := v_old_start; END IF;
      IF NOT h_end THEN v_new_end := v_old_end; END IF;
      IF v_new_start IS NOT NULL THEN v_start := (v_new_date::text || ' ' || v_new_start)::timestamp AT TIME ZONE v_new_tz; END IF;
      IF v_new_end IS NOT NULL THEN v_end := (v_new_date::text || ' ' || v_new_end)::timestamp AT TIME ZONE v_new_tz; END IF;
      IF v_start IS NOT NULL AND v_end IS NOT NULL AND v_end <= v_start THEN
        RETURN agent_gateway_private.idem_conclude(v_i.o_id, agent_gateway_private.invalid('time_end must be after time_start on the same date'));
      END IF;
      UPDATE public.calendar_events e SET date = v_new_date, start_at = v_start, end_at = v_end, timezone = v_new_tz
       WHERE e.id = p_event_id AND e.user_id = p_user
       RETURNING * INTO v_new;
      RETURN agent_gateway_private.idem_conclude(v_i.o_id, jsonb_build_object('ok', true, 'event', agent_gateway_private.event_wire(v_new)));
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_event_move(uuid,uuid,text,text,uuid,timestamptz,jsonb)'::regprocedure, 'user', NULL);
END $m$;

-- ── agent_capture ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- knowledge_capture_legacy inside the idempotency transaction (spec r2 P1-1 / r3 P2-2 / P2-3):
--  * the first response lives in agent_idempotency, committed with the capture, so a retry replays it instead of reaching the
--    canonical layer (which would answer `duplicate` for the same content, or refuse the new captured_at);
--  * client_event_uuid is generated once per idempotency row and stored on it (never derived from the key), the envelope's
--    value is overwritten;
--  * only a bounded projection of the canonical response is kept (URLs up to 8192 characters appear twice).
-- Options: strategy 'auto' (the only one agents get) and the optional title; no external ids.
DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.agent_capture(uuid,uuid,text,text,jsonb,jsonb)') IS NOT NULL THEN
    RAISE NOTICE 'agent_capture already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.agent_capture(uuid,uuid,text,text,jsonb,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'AGENT_GATEWAY_UNWRAPPED_FUNCTION_PRESENT agent_capture';
  END IF;
  EXECUTE $f$
    CREATE FUNCTION public.agent_capture(p_user uuid, p_token uuid, p_key text, p_hash text, p_capture jsonb, p_options jsonb)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC' AS $b$
    DECLARE
      v_i record; v_opts jsonb := coalesce(p_options, '{}'::jsonb); v_k text; v_res jsonb; v_c jsonb;
    BEGIN
      PERFORM agent_gateway_private.assert_token_owner(p_user, p_token);
      IF jsonb_typeof(v_opts) IS DISTINCT FROM 'object' THEN RETURN agent_gateway_private.invalid('options must be an object'); END IF;
      FOR v_k IN SELECT jsonb_object_keys(v_opts) LOOP
        IF v_k NOT IN ('strategy', 'title', 'external') THEN RETURN agent_gateway_private.invalid('unknown option ' || left(v_k, 64)); END IF;
      END LOOP;
      IF coalesce(v_opts ->> 'strategy', 'auto') <> 'auto' THEN RETURN agent_gateway_private.invalid('only strategy auto is available to agents'); END IF;
      IF v_opts -> 'external' IS NOT NULL AND v_opts -> 'external' <> 'null'::jsonb THEN RETURN agent_gateway_private.invalid('external ids are not available to agents'); END IF;
      IF jsonb_typeof(p_capture) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_LEGACY_CAPTURE' USING errcode = '22023'; END IF;
      SELECT * INTO v_i FROM agent_gateway_private.idem_begin(p_user, p_token, 'pa.knowledge.save', p_key, p_hash, true);
      IF v_i.o_state = 'replay' THEN RETURN v_i.o_response; END IF;
      IF v_i.o_state = 'mismatch' THEN RETURN agent_gateway_private.refuse('IDEMPOTENCY_MISMATCH'); END IF;
      v_res := public.knowledge_capture_legacy(p_user, p_capture || jsonb_build_object('client_event_uuid', v_i.o_event),
                                               jsonb_build_object('strategy', 'auto') || v_opts);
      IF v_res ->> 'ok' IS DISTINCT FROM 'true' OR v_res ->> 'status' NOT IN ('queued', 'duplicate', 'duplicate_skipped', 'duplicate_needs_decision')
         OR v_res #>> '{canonical,content_item_id}' IS NULL OR v_res #>> '{canonical,canonical_id}' IS NULL THEN
        RETURN agent_gateway_private.idem_conclude(v_i.o_id, jsonb_build_object('ok', false, 'code', left(coalesce(v_res ->> 'code', 'CAPTURE_UNAVAILABLE'), 64)));
      END IF;
      v_c := v_res -> 'canonical';
      RETURN agent_gateway_private.idem_conclude(v_i.o_id, jsonb_build_object(
        'ok', true,
        'status', v_res ->> 'status',
        'item_id', v_c ->> 'content_item_id',
        'canonical_id', v_c ->> 'canonical_id',
        'canonical_url', left(v_c #>> '{deep_link_candidates,source_url}', 8192),
        'canonical_path', left(v_c ->> 'canonical_path', 1024),
        'title', left(v_res ->> 'title', 1024),
        'saved_at', v_c ->> 'saved_at',
        'deep_links', jsonb_build_object('web_reader', left(v_c #>> '{deep_link_candidates,web_reader}', 256),
                                         'source_url', left(v_c #>> '{deep_link_candidates,source_url}', 8192)),
        'materialization', jsonb_build_object('status', left(v_res #>> '{materialization,status}', 64),
                                              'sync_status', left(v_res #>> '{materialization,sync_status}', 64))));
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.agent_capture(uuid,uuid,text,text,jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.agent_capture(uuid,uuid,text,text,jsonb,jsonb) TO service_role';
  PERFORM account_erase_private.wrap('public.agent_capture(uuid,uuid,text,text,jsonb,jsonb)'::regprocedure, 'user', NULL);
END $m$;

COMMIT;
