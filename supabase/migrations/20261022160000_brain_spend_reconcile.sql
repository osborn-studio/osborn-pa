-- brain_spend_reconcile(p_user): per-user reconciliation of brain_analysis spend reservations
-- (docs/superpowers/specs/2026-10-22-brain-spend-reconcile-design.md). Every settle/release that can be
-- decided inside a worker call already happens there (20261022130000 publish / usage_report / report,
-- 20261022150000 erase receipt). This function handles what those calls leave `reserved`:
--   R1 evidence first   — a usage row for the job's current attempt settles the reservation at its total.
--   R2 never started    — terminal job (held/failed/revoked) with no execution row at all: the worker calls
--                         `start` immediately before every provider execution, so nothing was spent → release.
--   R3 unknown is kept  — terminal job that did start but has no usage for its current attempt: kept, counted,
--                         never released by age and never settled at the bound.
--   R4 published, no usage (protocol 1) — kept until Brain's usage_report (counted as awaiting_evidence).
--   R5 live jobs (pending/claimed) — untouched.
--   R6 only this user's books — a ledger row of another user (or meter) reached through a job is counted as a
--                         mismatch and left alone; reserved rows no job references are counted as orphans.
--   R7 one state change per reservation per run; job rows are locked FOR UPDATE SKIP LOCKED in the same order
--      as brain_machine_access (job, then ledger inside spend_settle/spend_release); rows a worker holds are
--      counted as busy and picked up next time.
--   R8 deletion hold: wrapped by account_erase_private.wrap (P6-a); the erase sweep clears the user's books itself.
--   R9 counts and amounts only — no job, reservation or user id in the result.
-- Idempotent: once the wrapper pair exists the block is a no-op (a plain CREATE OR REPLACE would overwrite the
-- wrapper with the implementation on a re-run).
BEGIN;
DO $m$
BEGIN
  IF to_regclass('brain_machine_private.job') IS NULL OR to_regclass('brain_machine_private.usage') IS NULL
     OR to_regclass('brain_machine_private.execution') IS NULL OR to_regclass('public.user_spend_ledger') IS NULL
     OR to_regprocedure('public.spend_settle(uuid,bigint)') IS NULL OR to_regprocedure('public.spend_release(uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'brain_machine_private' AND table_name = 'job' AND column_name IN ('spend_reservation_id', 'attempt')
                    HAVING count(*) = 2) THEN
    RAISE EXCEPTION 'BRAIN_SPEND_RECONCILE_SCHEMA_REQUIRED';
  END IF;
  IF to_regprocedure('account_erase_private.wrap(regprocedure,text,regclass)') IS NULL THEN
    RAISE EXCEPTION 'BRAIN_SPEND_RECONCILE_DELETION_GUARD_REQUIRED';
  END IF;
  IF to_regprocedure('account_erase_inner.brain_spend_reconcile(uuid)') IS NOT NULL THEN
    RAISE NOTICE 'brain_spend_reconcile already installed behind its deletion-hold wrapper; nothing to do';
    RETURN;
  END IF;
  IF to_regprocedure('public.brain_spend_reconcile(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'BRAIN_SPEND_RECONCILE_UNWRAPPED_FUNCTION_PRESENT';
  END IF;

  EXECUTE $f$
    CREATE FUNCTION public.brain_spend_reconcile(p_user uuid)
    RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $b$
    DECLARE
      c record; g public.user_spend_ledger; v_total bigint; v_res jsonb; v_oldest timestamptz;
      n_candidates integer := 0; n_busy integer := 0; n_settled integer := 0; m_settled bigint := 0;
      n_released integer := 0; m_released bigint := 0; n_unknown integer := 0; n_awaiting integer := 0;
      n_live integer := 0; n_orphan integer := 0; n_mismatch integer := 0; n_failed integer := 0;
    BEGIN
      IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
      -- One snapshot lists the candidates; each is then locked on its own, so `busy` is exactly the rows a
      -- concurrent worker call holds (a job row is never deleted outside the erase sweep, which the hold excludes).
      FOR c IN
        SELECT j.id
          FROM brain_machine_private.job j
          JOIN public.user_spend_ledger l ON l.reservation_id = j.spend_reservation_id
         WHERE j.user_id = p_user AND l.state = 'reserved' AND l.meter = 'brain_analysis'
         ORDER BY j.id
      LOOP
        n_candidates := n_candidates + 1;
        SELECT j.id, j.state, j.attempt, j.spend_reservation_id INTO c
          FROM brain_machine_private.job j WHERE j.id = c.id FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN n_busy := n_busy + 1; CONTINUE; END IF;
        SELECT * INTO g FROM public.user_spend_ledger l WHERE l.reservation_id = c.spend_reservation_id FOR UPDATE;
        IF g.reservation_id IS NULL OR g.state <> 'reserved' THEN CONTINUE; END IF;   -- settled between the two reads
        IF g.user_id <> p_user OR g.meter <> 'brain_analysis' THEN n_mismatch := n_mismatch + 1; CONTINUE; END IF;
        SELECT (u.usage ->> 'total_micro_cny')::bigint INTO v_total
          FROM brain_machine_private.usage u WHERE u.job_id = c.id AND u.attempt = c.attempt;
        IF FOUND THEN
          v_res := public.spend_settle(g.reservation_id, v_total);
          IF v_res ->> 'ok' = 'true' THEN n_settled := n_settled + 1; m_settled := m_settled + v_total; ELSE n_failed := n_failed + 1; END IF;
        ELSIF c.state IN ('pending', 'claimed') THEN
          n_live := n_live + 1;
        ELSIF c.state = 'published' THEN
          n_awaiting := n_awaiting + 1;
        ELSIF NOT EXISTS (SELECT 1 FROM brain_machine_private.execution e WHERE e.job_id = c.id) THEN
          v_res := public.spend_release(g.reservation_id);
          IF v_res ->> 'ok' = 'true' THEN n_released := n_released + 1; m_released := m_released + g.reserved_micro_cny; ELSE n_failed := n_failed + 1; END IF;
        ELSE
          n_unknown := n_unknown + 1;
          v_oldest := least(v_oldest, g.created_at);
        END IF;
      END LOOP;
      SELECT count(*) INTO n_orphan
        FROM public.user_spend_ledger l
       WHERE l.user_id = p_user AND l.meter = 'brain_analysis' AND l.state = 'reserved'
         AND NOT EXISTS (SELECT 1 FROM brain_machine_private.job j WHERE j.spend_reservation_id = l.reservation_id);
      RETURN jsonb_build_object('ok', true,
        'candidates', n_candidates, 'settled', n_settled, 'settled_micro_cny', m_settled,
        'released', n_released, 'released_micro_cny', m_released,
        'unknown', n_unknown,
        'unknown_oldest_hours', CASE WHEN v_oldest IS NULL THEN NULL ELSE floor(extract(epoch FROM clock_timestamp() - v_oldest) / 3600)::integer END,
        'awaiting_evidence', n_awaiting, 'live', n_live, 'busy', n_busy,
        'orphan', n_orphan, 'mismatch', n_mismatch, 'failed', n_failed, 'checked_at', clock_timestamp());
    END $b$
  $f$;
  EXECUTE 'REVOKE ALL ON FUNCTION public.brain_spend_reconcile(uuid) FROM PUBLIC, anon, authenticated';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.brain_spend_reconcile(uuid) TO service_role';
  -- Deletion hold (P6-a): every service function taking a user is moved behind the generic wrapper.
  PERFORM account_erase_private.wrap('public.brain_spend_reconcile(uuid)'::regprocedure, 'user', NULL);
END $m$;

-- Who needs reconciling: every user with an outstanding brain_analysis reservation, whatever their feature
-- grants are today (a revoked brain_machine grant must not strand the books; audit r1 P2-1). No user
-- parameter by design (service_role only); the per-user call above is the one behind the deletion hold.
CREATE OR REPLACE FUNCTION public.brain_spend_reconcile_users()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(array_agg(u ORDER BY u), '{}'::uuid[])
    FROM (SELECT DISTINCT l.user_id AS u FROM public.user_spend_ledger l
           WHERE l.meter = 'brain_analysis' AND l.state = 'reserved') s
$$;
REVOKE ALL ON FUNCTION public.brain_spend_reconcile_users() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brain_spend_reconcile_users() TO service_role;
COMMIT;
