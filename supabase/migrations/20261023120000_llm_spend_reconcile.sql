-- llm_spend_reconcile(p_user): per-user reconciliation of llm_text / embedding spend reservations
-- (docs/superpowers/specs/2026-10-23-llm-spend-reconcile-design.md). This is the retry PR #162 deferred: the clients
-- settle on the spot when they can (client.js / embed.js); what they leave `reserved` is handled here.
-- The evidence for a reservation g is llm_private.usage where call_id = g.request_id and attempt = g.attempt_no - 1
-- (client.js uses one callId for both; embed.js does since this change). Rules (spec §1):
--   L1 a priced usage row (one distinct cost, all rows this user's and this meter's task) → spend_settle at that cost.
--   L2 every usage row is an auth / bad_request refusal with no cost (the client's own release criterion) → release.
--   L3 no usage row at all and older than 24 h (past any possible request lifetime) → release; a reported waiver.
--   L4 no usage row, younger than 24 h → kept (young).     L5 other usage evidence without a cost → kept (unknown).
--   L6 two different priced costs → kept (ambiguous).       L7 evidence of another user / task → kept (mismatch).
--   L8 rows are locked one at a time FOR UPDATE SKIP LOCKED, only the actionable ones; L11 at most 1000 per call.
--   L9 deletion hold: wrapped by account_erase_private.wrap (P6-a).   L10 counts and amounts only.
-- Also: usage(call_id, attempt) index for the lookup, and llm_usage_retention() no longer deletes usage rows that still
-- back a `reserved` ledger row (otherwise L5 would decay into the L3 waiver after 180 days).
-- Never touches brain_analysis (brain_spend_reconcile owns it). Idempotent: once the wrapper pair exists the DO block is
-- a no-op (a plain CREATE OR REPLACE would overwrite the wrapper with the implementation on a re-run).
BEGIN;
DO $m$
BEGIN
  IF to_regclass('llm_private.usage') IS NULL OR to_regclass('public.user_spend_ledger') IS NULL
     OR to_regprocedure('public.spend_settle(uuid,bigint)') IS NULL OR to_regprocedure('public.spend_release(uuid)') IS NULL
     OR to_regprocedure('public.llm_usage_retention()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'llm_private' AND table_name = 'usage'
                       AND column_name IN ('call_id', 'attempt', 'task', 'user_id', 'cost_micro_cny', 'error_class')
                    HAVING count(*) = 6) THEN
    RAISE EXCEPTION 'LLM_SPEND_RECONCILE_SCHEMA_REQUIRED';
  END IF;
  IF to_regprocedure('account_erase_private.wrap(regprocedure,text,regclass)') IS NULL THEN
    RAISE EXCEPTION 'LLM_SPEND_RECONCILE_DELETION_GUARD_REQUIRED';
  END IF;
END $m$;

CREATE INDEX IF NOT EXISTS usage_call ON llm_private.usage (call_id, attempt);

-- Usage rows that still back an outstanding reservation are evidence, not history.
CREATE OR REPLACE FUNCTION public.llm_usage_retention() RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE u integer; r integer;
BEGIN
  DELETE FROM llm_private.usage x WHERE x.at < clock_timestamp() - interval '180 days'
    AND NOT EXISTS (SELECT 1 FROM public.user_spend_ledger g WHERE g.request_id = x.call_id AND g.attempt_no = x.attempt + 1 AND g.state = 'reserved');
  GET DIAGNOSTICS u = ROW_COUNT;
  DELETE FROM llm_private.test_reservation WHERE at < clock_timestamp() - interval '2 days'; GET DIAGNOSTICS r = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'usage_deleted', u, 'reservations_deleted', r);
END $$;

-- The one classification both the scan and the in-lock re-check use (p_rid narrows it to one reservation). Internal:
-- not callable by any API role; only the reconcile implementation (same owner) calls it.
CREATE OR REPLACE FUNCTION llm_private.llm_reconcile_scan(p_user uuid, p_rid uuid DEFAULT NULL)
RETURNS TABLE (reservation_id uuid, created_at timestamptz, reserved_micro_cny bigint, action text, cost bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT g.reservation_id, g.created_at, g.reserved_micro_cny,
         CASE WHEN ev.n_bad > 0 THEN 'mismatch'
              WHEN ev.n_priced > 0 AND ev.n_distinct = 1 THEN 'settle'
              WHEN ev.n_priced > 0 THEN 'ambiguous'
              WHEN ev.n > 0 AND ev.n_unbilled = ev.n THEN 'release_unbilled'
              WHEN ev.n > 0 THEN 'unknown'
              WHEN g.created_at < statement_timestamp() - interval '24 hours' THEN 'release_old'
              ELSE 'young' END,
         CASE WHEN ev.n_bad = 0 AND ev.n_priced > 0 AND ev.n_distinct = 1 THEN ev.cost END
    FROM public.user_spend_ledger g
   CROSS JOIN LATERAL (
         SELECT count(*) AS n,
                count(*) FILTER (WHERE u.user_id IS DISTINCT FROM g.user_id OR (u.task = 'embed') <> (g.meter = 'embedding')) AS n_bad,
                count(u.cost_micro_cny) AS n_priced, count(DISTINCT u.cost_micro_cny) AS n_distinct, min(u.cost_micro_cny) AS cost,
                count(*) FILTER (WHERE u.cost_micro_cny IS NULL AND u.error_class IN ('auth', 'bad_request')) AS n_unbilled
           FROM llm_private.usage u WHERE u.call_id = g.request_id AND u.attempt = g.attempt_no - 1) ev
   WHERE g.user_id = p_user AND g.meter IN ('llm_text', 'embedding') AND g.state = 'reserved'
     AND (p_rid IS NULL OR g.reservation_id = p_rid)
$$;
REVOKE ALL ON FUNCTION llm_private.llm_reconcile_scan(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

DO $m$
BEGIN
  IF to_regprocedure('account_erase_inner.llm_spend_reconcile(uuid)') IS NOT NULL THEN
    RAISE NOTICE 'llm_spend_reconcile already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.llm_spend_reconcile(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'LLM_SPEND_RECONCILE_UNWRAPPED_FUNCTION_PRESENT';
  END IF;

  EXECUTE $f$
    CREATE FUNCTION public.llm_spend_reconcile(p_user uuid)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $b$
    DECLARE
      v_budget constant integer := 1000;
      v_ids uuid[]; v_rid uuid; g public.user_spend_ledger; a record; v_res jsonb; v_oldest timestamptz;
      n_candidates integer := 0; n_busy integer := 0; n_settled integer := 0; m_settled bigint := 0;
      n_released integer := 0; m_released bigint := 0; n_waived integer := 0; m_waived bigint := 0;
      n_unknown integer := 0; n_young integer := 0; n_mismatch integer := 0; n_ambiguous integer := 0; n_failed integer := 0;
      v_iterations integer := 0; v_truncated boolean := false;
    BEGIN
      IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      -- One unlocked snapshot classifies every outstanding reservation of the user. Kept rows (mismatch, ambiguous,
      -- unknown, young) are only counted here: they are never locked and never enter the loop below, so any number of
      -- them neither starves the actionable rows nor holds locks. Only actionable rows (settle / release_*) are locked.
      SELECT count(*),
             count(*) FILTER (WHERE s.action = 'mismatch'), count(*) FILTER (WHERE s.action = 'ambiguous'),
             count(*) FILTER (WHERE s.action = 'unknown'), count(*) FILTER (WHERE s.action = 'young'),
             min(s.created_at) FILTER (WHERE s.action = 'unknown'),
             array_agg(s.reservation_id ORDER BY s.created_at, s.reservation_id) FILTER (WHERE s.action IN ('settle', 'release_unbilled', 'release_old'))
        INTO n_candidates, n_mismatch, n_ambiguous, n_unknown, n_young, v_oldest, v_ids
        FROM llm_private.llm_reconcile_scan(p_user) s;
      FOREACH v_rid IN ARRAY coalesce(v_ids, '{}'::uuid[]) LOOP
        IF v_iterations >= v_budget THEN v_truncated := true; EXIT; END IF;
        v_iterations := v_iterations + 1;
        SELECT * INTO g FROM public.user_spend_ledger l WHERE l.reservation_id = v_rid FOR UPDATE SKIP LOCKED;   -- no state filter: not found = held by someone else
        IF NOT FOUND THEN n_busy := n_busy + 1; CONTINUE; END IF;
        IF g.state <> 'reserved' THEN CONTINUE; END IF;   -- settled between the snapshot and the lock
        SELECT x.action, x.cost INTO a FROM llm_private.llm_reconcile_scan(p_user, g.reservation_id) x;   -- re-classified under the lock
        IF NOT FOUND THEN CONTINUE; END IF;
        IF a.action = 'settle' THEN
          v_res := public.spend_settle(g.reservation_id, a.cost);
          IF v_res ->> 'ok' = 'true' THEN n_settled := n_settled + 1; m_settled := m_settled + a.cost; ELSE n_failed := n_failed + 1; END IF;
        ELSIF a.action IN ('release_unbilled', 'release_old') THEN
          v_res := public.spend_release(g.reservation_id);
          IF v_res ->> 'ok' = 'true' THEN
            n_released := n_released + 1; m_released := m_released + g.reserved_micro_cny;
            IF a.action = 'release_old' THEN n_waived := n_waived + 1; m_waived := m_waived + g.reserved_micro_cny; END IF;
          ELSE n_failed := n_failed + 1; END IF;
        ELSIF a.action = 'mismatch' THEN n_mismatch := n_mismatch + 1;
        ELSIF a.action = 'ambiguous' THEN n_ambiguous := n_ambiguous + 1;
        ELSIF a.action = 'unknown' THEN n_unknown := n_unknown + 1; v_oldest := least(v_oldest, g.created_at);
        ELSE n_young := n_young + 1;
        END IF;
      END LOOP;
      RETURN jsonb_build_object('ok', true,
        'candidates', n_candidates, 'settled', n_settled, 'settled_micro_cny', m_settled,
        'released', n_released, 'released_micro_cny', m_released,
        'released_unevidenced', n_waived, 'released_unevidenced_micro_cny', m_waived,
        'unknown', n_unknown,
        'unknown_oldest_hours', CASE WHEN v_oldest IS NULL THEN NULL ELSE floor(extract(epoch FROM clock_timestamp() - v_oldest) / 3600)::integer END,
        'young', n_young, 'busy', n_busy, 'mismatch', n_mismatch, 'ambiguous', n_ambiguous, 'failed', n_failed,
        'truncated', v_truncated, 'checked_at', clock_timestamp());
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.llm_spend_reconcile(uuid) FROM PUBLIC, anon, authenticated';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.llm_spend_reconcile(uuid) TO service_role';
  -- Deletion hold (P6-a): every service function taking a user is moved behind the generic wrapper.
  PERFORM account_erase_private.wrap('public.llm_spend_reconcile(uuid)'::regprocedure, 'user', NULL);
END $m$;

-- Who needs reconciling: every user with an outstanding llm_text / embedding reservation, whatever their feature grants
-- are. No user parameter by design (service_role only); the per-user call above is the one behind the deletion hold.
CREATE OR REPLACE FUNCTION public.llm_spend_reconcile_users()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(array_agg(u ORDER BY u), '{}'::uuid[])
    FROM (SELECT DISTINCT l.user_id AS u FROM public.user_spend_ledger l
           WHERE l.meter IN ('llm_text', 'embedding') AND l.state = 'reserved') s
$$;
REVOKE ALL ON FUNCTION public.llm_spend_reconcile_users() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.llm_spend_reconcile_users() TO service_role;
COMMIT;
