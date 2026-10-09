-- Per-user spend accounting, P0-a2 (docs/superpowers/specs/2026-10-09-second-user-design.md §3.5 / I8,
-- plan docs/superpowers/plans/2026-10-09-second-user-p0a.md). Database side only: nothing calls
-- spend_reserve yet (wiring into lib/llm/client.js and embed.js is P0-d).
--   * user_spend_limit   — one row per (user, meter): the limit and its window ('day' = UTC date,
--                          'total' = forever). No row means refuse, never unlimited.
--   * user_spend_ledger  — one row per provider attempt: the upper bound reserved before the call,
--                          the actual amount settled after it, and its state.
--   * spend_reserve      — locks the user's limit row (FOR UPDATE), sums settled + outstanding
--                          reservations in the current window, inserts the new reservation or refuses
--                          with SPEND_LIMIT. The same (request_id, attempt_no) replays its reservation.
--   * spend_settle       — reserved → settled, or → overrun when actual exceeds the bound (booked at
--                          actual). Idempotent for the same actual; a different actual is a conflict.
--   * spend_release      — reserved → released (provider refused before charging). Idempotent.
--   * spend_status       — limit / used / reserved / remaining for the current window.
--   * admin_set_spend_limit — upsert by an admin (profiles.role = 'admin'), audited.
--   * bootstrap          — the owner's limits (llm_text 50 CNY/day, embedding 10 CNY/day,
--                          brain_analysis 300 CNY total as an accounting row; Brain's own budget stays
--                          authoritative). ON CONFLICT DO NOTHING so later admin changes survive.
-- Amounts are micro-CNY (1 CNY = 1_000_000). Idempotent (safe to apply twice); rollback in
-- supabase/rollbacks/20261010110000_user_spend.sql. Business refusals return {ok:false, code};
-- invalid input raises INVALID_INPUT (22023); authorization failures raise ACCESS_* (42501).
-- Error codes: SPEND_LIMIT, SPEND_LIMIT_MISSING, SPEND_REQUEST_CONFLICT, SPEND_SETTLE_CONFLICT,
-- SPEND_RELEASE_CONFLICT, SPEND_USER_NOT_FOUND, NOT_FOUND.
BEGIN;
DO $$
BEGIN
  IF to_regclass('public.audit_log') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'USER_SPEND_SCHEMA_REQUIRED';
  END IF;
END $$;

-- ── Tables ─────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.user_spend_limit (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  meter text NOT NULL CHECK (meter IN ('llm_text', 'embedding', 'brain_analysis')),
  "window" text NOT NULL CHECK ("window" IN ('day', 'total')),
  limit_micro_cny bigint NOT NULL CHECK (limit_micro_cny > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, meter)
);
ALTER TABLE public.user_spend_limit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_spend_limit FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.user_spend_ledger (
  reservation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  meter text NOT NULL CHECK (meter IN ('llm_text', 'embedding', 'brain_analysis')),
  request_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no >= 1),
  reserved_micro_cny bigint NOT NULL CHECK (reserved_micro_cny >= 0),
  settled_micro_cny bigint CHECK (settled_micro_cny IS NULL OR settled_micro_cny >= 0),
  state text NOT NULL CHECK (state IN ('reserved', 'settled', 'released', 'overrun')),
  window_start date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE (request_id, attempt_no),
  CHECK ((state IN ('settled', 'overrun')) = (settled_micro_cny IS NOT NULL)),
  CHECK ((state = 'reserved') = (settled_at IS NULL)),
  CHECK (state <> 'overrun' OR settled_micro_cny > reserved_micro_cny),
  CHECK (state <> 'settled' OR settled_micro_cny <= reserved_micro_cny)
);
CREATE INDEX IF NOT EXISTS idx_user_spend_ledger_window ON public.user_spend_ledger (user_id, meter, window_start, state);
ALTER TABLE public.user_spend_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_spend_ledger FROM PUBLIC, anon, authenticated, service_role;

-- ── Helpers (not callable by clients) ──────────────────────────────────────────────────────────
-- The accounting window a reservation made now belongs to. 'total' uses a fixed sentinel date so
-- every row of a total meter shares one window.
CREATE OR REPLACE FUNCTION public.spend_window_start(p_window text)
RETURNS date LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE p_window WHEN 'day' THEN (now() AT TIME ZONE 'UTC')::date ELSE DATE '1970-01-01' END
$$;
REVOKE ALL ON FUNCTION public.spend_window_start(text) FROM PUBLIC, anon, authenticated, service_role;

-- Who is acting, and are they an admin? Same contract as the access model's admin RPCs: a signed-in
-- caller is auth.uid() (p_actor may only repeat it); a service caller names the admin it acts for.
CREATE OR REPLACE FUNCTION public.spend_admin_actor(p_actor uuid)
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
REVOKE ALL ON FUNCTION public.spend_admin_actor(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ── spend_reserve ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.spend_reserve(p_user uuid, p_meter text, p_upper_bound_micro_cny bigint, p_request_id uuid, p_attempt_no integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_limit public.user_spend_limit;
  v_existing public.user_spend_ledger;
  v_window date;
  v_used bigint;
  v_outstanding bigint;
  v_remaining bigint;
  v_id uuid;
BEGIN
  IF p_user IS NULL OR p_meter IS NULL OR p_meter NOT IN ('llm_text', 'embedding', 'brain_analysis')
     OR p_upper_bound_micro_cny IS NULL OR p_upper_bound_micro_cny < 0
     OR p_request_id IS NULL OR p_attempt_no IS NULL OR p_attempt_no < 1 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  -- The lock lives on the limit row, not on the ledger, so two first reservations for one user and
  -- meter serialize here even when the ledger is still empty. No row: refuse (I8), never unlimited.
  SELECT * INTO v_limit FROM public.user_spend_limit l WHERE l.user_id = p_user AND l.meter = p_meter FOR UPDATE;
  IF v_limit.user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'SPEND_LIMIT_MISSING'); END IF;
  v_window := public.spend_window_start(v_limit."window");
  -- Idempotent accounting for one provider attempt: replay rather than reserve twice. The same
  -- attempt key for another tenant or meter is a caller bug, refused without touching the ledger.
  SELECT * INTO v_existing FROM public.user_spend_ledger g WHERE g.request_id = p_request_id AND g.attempt_no = p_attempt_no;
  IF v_existing.reservation_id IS NOT NULL AND (v_existing.user_id <> p_user OR v_existing.meter <> p_meter) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SPEND_REQUEST_CONFLICT');
  END IF;
  SELECT coalesce(sum(g.settled_micro_cny) FILTER (WHERE g.state IN ('settled', 'overrun')), 0),
         coalesce(sum(g.reserved_micro_cny) FILTER (WHERE g.state = 'reserved'), 0)
    INTO v_used, v_outstanding
    FROM public.user_spend_ledger g
   WHERE g.user_id = p_user AND g.meter = p_meter AND g.window_start = v_window;
  v_remaining := greatest(v_limit.limit_micro_cny - v_used - v_outstanding, 0);
  IF v_existing.reservation_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'reservation_id', v_existing.reservation_id, 'remaining', v_remaining,
                              'state', v_existing.state, 'replayed', true);
  END IF;
  IF v_used + v_outstanding + p_upper_bound_micro_cny > v_limit.limit_micro_cny THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SPEND_LIMIT', 'remaining', v_remaining);
  END IF;
  INSERT INTO public.user_spend_ledger (user_id, meter, request_id, attempt_no, reserved_micro_cny, state, window_start)
    VALUES (p_user, p_meter, p_request_id, p_attempt_no, p_upper_bound_micro_cny, 'reserved', v_window)
    RETURNING reservation_id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'reservation_id', v_id, 'remaining', v_remaining - p_upper_bound_micro_cny,
                            'state', 'reserved', 'replayed', false);
END $$;
REVOKE ALL ON FUNCTION public.spend_reserve(uuid, text, bigint, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spend_reserve(uuid, text, bigint, uuid, integer) TO service_role;

-- ── spend_settle ───────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.spend_settle(p_reservation uuid, p_actual_micro_cny bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_row public.user_spend_ledger;
BEGIN
  IF p_reservation IS NULL OR p_actual_micro_cny IS NULL OR p_actual_micro_cny < 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  SELECT * INTO v_row FROM public.user_spend_ledger g WHERE g.reservation_id = p_reservation FOR UPDATE;
  IF v_row.reservation_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.state = 'reserved' THEN
    UPDATE public.user_spend_ledger
       SET state = CASE WHEN p_actual_micro_cny > reserved_micro_cny THEN 'overrun' ELSE 'settled' END,
           settled_micro_cny = p_actual_micro_cny, settled_at = now()
     WHERE reservation_id = p_reservation
     RETURNING * INTO v_row;
    RETURN jsonb_build_object('ok', true, 'reservation_id', v_row.reservation_id, 'state', v_row.state,
                              'reserved_micro_cny', v_row.reserved_micro_cny, 'settled_micro_cny', v_row.settled_micro_cny, 'replayed', false);
  END IF;
  IF v_row.state IN ('settled', 'overrun') AND v_row.settled_micro_cny = p_actual_micro_cny THEN
    RETURN jsonb_build_object('ok', true, 'reservation_id', v_row.reservation_id, 'state', v_row.state,
                              'reserved_micro_cny', v_row.reserved_micro_cny, 'settled_micro_cny', v_row.settled_micro_cny, 'replayed', true);
  END IF;
  -- Settled at another amount, or already released: the books do not move.
  RETURN jsonb_build_object('ok', false, 'code', 'SPEND_SETTLE_CONFLICT', 'state', v_row.state, 'settled_micro_cny', v_row.settled_micro_cny);
END $$;
REVOKE ALL ON FUNCTION public.spend_settle(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spend_settle(uuid, bigint) TO service_role;

-- ── spend_release ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.spend_release(p_reservation uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_row public.user_spend_ledger;
BEGIN
  IF p_reservation IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  SELECT * INTO v_row FROM public.user_spend_ledger g WHERE g.reservation_id = p_reservation FOR UPDATE;
  IF v_row.reservation_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  IF v_row.state = 'reserved' THEN
    UPDATE public.user_spend_ledger SET state = 'released', settled_at = now() WHERE reservation_id = p_reservation;
    RETURN jsonb_build_object('ok', true, 'reservation_id', v_row.reservation_id, 'state', 'released', 'replayed', false);
  END IF;
  IF v_row.state = 'released' THEN
    RETURN jsonb_build_object('ok', true, 'reservation_id', v_row.reservation_id, 'state', 'released', 'replayed', true);
  END IF;
  RETURN jsonb_build_object('ok', false, 'code', 'SPEND_RELEASE_CONFLICT', 'state', v_row.state);
END $$;
REVOKE ALL ON FUNCTION public.spend_release(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spend_release(uuid) TO service_role;

-- ── spend_status ───────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.spend_status(p_user uuid, p_meter text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_limit public.user_spend_limit;
  v_window date;
  v_used bigint;
  v_outstanding bigint;
BEGIN
  IF p_user IS NULL OR p_meter IS NULL OR p_meter NOT IN ('llm_text', 'embedding', 'brain_analysis') THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  SELECT * INTO v_limit FROM public.user_spend_limit l WHERE l.user_id = p_user AND l.meter = p_meter;
  IF v_limit.user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'SPEND_LIMIT_MISSING'); END IF;
  v_window := public.spend_window_start(v_limit."window");
  SELECT coalesce(sum(g.settled_micro_cny) FILTER (WHERE g.state IN ('settled', 'overrun')), 0),
         coalesce(sum(g.reserved_micro_cny) FILTER (WHERE g.state = 'reserved'), 0)
    INTO v_used, v_outstanding
    FROM public.user_spend_ledger g
   WHERE g.user_id = p_user AND g.meter = p_meter AND g.window_start = v_window;
  RETURN jsonb_build_object('ok', true, 'meter', p_meter, 'window', v_limit."window", 'window_start', v_window,
                            'limit', v_limit.limit_micro_cny, 'used', v_used, 'reserved', v_outstanding,
                            'remaining', greatest(v_limit.limit_micro_cny - v_used - v_outstanding, 0));
END $$;
REVOKE ALL ON FUNCTION public.spend_status(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spend_status(uuid, text) TO service_role;

-- ── admin_set_spend_limit (authenticated may call; spend_admin_actor decides) ───────────────────
-- Changing a meter's window keeps the ledger as it is: rows reserved under the old window keep
-- their window_start, so a 'day' → 'total' switch starts counting from the switch.
CREATE OR REPLACE FUNCTION public.admin_set_spend_limit(p_user uuid, p_meter text, p_window text, p_limit_micro_cny bigint, p_actor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $$
DECLARE
  v_actor uuid := public.spend_admin_actor(p_actor);
  v_previous bigint;
BEGIN
  IF p_user IS NULL OR p_meter IS NULL OR p_meter NOT IN ('llm_text', 'embedding', 'brain_analysis')
     OR p_window IS NULL OR p_window NOT IN ('day', 'total')
     OR p_limit_micro_cny IS NULL OR p_limit_micro_cny <= 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user) THEN RETURN jsonb_build_object('ok', false, 'code', 'SPEND_USER_NOT_FOUND'); END IF;
  SELECT l.limit_micro_cny INTO v_previous FROM public.user_spend_limit l WHERE l.user_id = p_user AND l.meter = p_meter FOR UPDATE;
  INSERT INTO public.user_spend_limit AS l (user_id, meter, "window", limit_micro_cny, updated_at)
    VALUES (p_user, p_meter, p_window, p_limit_micro_cny, now())
    ON CONFLICT (user_id, meter) DO UPDATE
      SET "window" = EXCLUDED."window", limit_micro_cny = EXCLUDED.limit_micro_cny, updated_at = now();
  INSERT INTO public.audit_log (user_id, event, payload)
    VALUES (v_actor, 'spend.limit_set', jsonb_build_object('user_id', p_user, 'meter', p_meter, 'window', p_window,
                                                            'limit_micro_cny', p_limit_micro_cny, 'previous_limit_micro_cny', v_previous));
  RETURN jsonb_build_object('ok', true, 'user_id', p_user, 'meter', p_meter, 'window', p_window,
                            'limit_micro_cny', p_limit_micro_cny, 'previous_limit_micro_cny', v_previous);
END $$;
REVOKE ALL ON FUNCTION public.admin_set_spend_limit(uuid, text, text, bigint, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_spend_limit(uuid, text, text, bigint, uuid) TO authenticated, service_role;

-- ── Bootstrap: the owner's limits (spec §3.5 "A 的限额引导") ─────────────────────────────────
-- Same owner constant as 20260703190800 and the access model. On a database without that user
-- (fresh local instance) the bootstrap is skipped with a NOTICE. Usage before this migration is not
-- backfilled. Later admin changes win: ON CONFLICT DO NOTHING.
DO $$
DECLARE
  v_owner constant uuid := '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_owner) THEN
    RAISE NOTICE 'user_spend: owner user % not present; skipping limit bootstrap', v_owner;
    RETURN;
  END IF;
  INSERT INTO public.user_spend_limit (user_id, meter, "window", limit_micro_cny) VALUES
    (v_owner, 'llm_text', 'day', 50000000),
    (v_owner, 'embedding', 'day', 10000000),
    (v_owner, 'brain_analysis', 'total', 300000000)
  ON CONFLICT (user_id, meter) DO NOTHING;
END $$;
COMMIT;
