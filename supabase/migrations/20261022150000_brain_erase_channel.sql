-- Second-user Phase 3, P3-d: Brain erase channel + PA deletion state machine
-- (docs/superpowers/specs/2026-10-21-second-user-phase3-brain-design.md §5, §3.4, §4 "删除归属").
--   * brain_enrollment            — who was ever a tenant of a Brain worker, written by a trigger on
--                                   service_principal.tenant_scope (brain_worker kind) on enter / leave.
--                                   Independent of user_deletion: an enrolled user is not "being deleted".
--   * user_deletion.brain_state   — unknown | never_enrolled | erase_required | erase_pending | erased,
--                                   one way: trigger brain_state_no_downgrade refuses any change away from
--                                   erased. brain_tombstone_seq records the ledger chain entry.
--   * brain_erase_op              — one persistent erase operation per user (op_id, principal, challenge).
--   * account_erase_step          — brain_cleared / pa_erased branches rewritten (§5); every other branch is
--                                   unchanged from 20261012100000. account_erase_* are not hold-wrapped
--                                   (deletion machinery), so the public function is replaced in place.
--   * brain_erase_pending / brain_erase_receipt — the erase channel RPCs (service_role). They are part of the
--                                   deletion flow, so NOT wrapped by the deletion hold (service_exception).
--                                   brain_erase_receipt finalizes spend for the user's Brain reservations in
--                                   the receipt transaction and writes one redacted brain.erase_spend event.
--   * brain_machine_private.usage — append-only per-attempt usage (defensive: 20261022130000 creates the same
--                                   objects; every statement here is IF NOT EXISTS), registered in the deletion
--                                   plan before job, with a brain_row_owner branch and the narrow erasure DELETE
--                                   branch of brain_machine_private.immutable() (already generic).
--   * job.error_code              — 'tenant_erasing' appended to the existing check list (read from the catalog,
--                                   so a list extended by 20261022130000 is preserved).
-- Idempotent (safe to apply twice); rollback: supabase/rollbacks/20261022150000_brain_erase_channel.sql.
BEGIN;

DO $pre$
BEGIN
  IF to_regclass('public.user_deletion') IS NULL OR to_regprocedure('account_erase_inner.hold(uuid)') IS NULL
     OR to_regclass('brain_machine_private.job') IS NULL OR to_regclass('public.user_spend_ledger') IS NULL
     OR to_regprocedure('public.spend_settle(uuid,bigint)') IS NULL OR to_regclass('public.service_principal') IS NULL THEN
    RAISE EXCEPTION 'P3D_PREREQUISITES_MISSING: apply P6-a (20261012100000) and the user-spend migrations first';
  END IF;
END $pre$;

-- ── defensive schema shared with 20261022130000 (exact DDL, IF NOT EXISTS) ───────────────────────
ALTER TABLE brain_machine_private.job ADD COLUMN IF NOT EXISTS spend_reservation_id uuid;
ALTER TABLE brain_machine_private.job ADD COLUMN IF NOT EXISTS attempt integer NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS brain_machine_private.usage (
  job_id uuid NOT NULL REFERENCES brain_machine_private.job(id),
  attempt integer NOT NULL,
  usage jsonb NOT NULL,
  usage_digest text NOT NULL CHECK (usage_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, attempt)
);
ALTER TABLE brain_machine_private.usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brain_machine_private.usage FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS immutable_usage ON brain_machine_private.usage;
CREATE TRIGGER immutable_usage BEFORE UPDATE OR DELETE ON brain_machine_private.usage
  FOR EACH ROW EXECUTE FUNCTION brain_machine_private.immutable();
DROP TRIGGER IF EXISTS immutable_usage_truncate ON brain_machine_private.usage;
CREATE TRIGGER immutable_usage_truncate BEFORE TRUNCATE ON brain_machine_private.usage
  FOR EACH STATEMENT EXECUTE FUNCTION brain_machine_private.immutable();

-- job.error_code: append 'tenant_erasing' to the current IN list (whatever 20261022130000 made of it).
DO $ec$
DECLARE c record; v_vals text[];
BEGIN
  FOR c IN SELECT k.conname, pg_get_constraintdef(k.oid) AS def FROM pg_constraint k
            WHERE k.conrelid = 'brain_machine_private.job'::regclass AND k.contype = 'c'
              AND pg_get_constraintdef(k.oid) ~ '^CHECK \(\(?error_code = ANY \(ARRAY\['
  LOOP
    IF c.def LIKE '%''tenant_erasing''%' THEN CONTINUE; END IF;
    v_vals := ARRAY(SELECT m[1] FROM regexp_matches(c.def, '''([^'']+)''', 'g') m);
    EXECUTE format('ALTER TABLE brain_machine_private.job DROP CONSTRAINT %I', c.conname);
    EXECUTE format('ALTER TABLE brain_machine_private.job ADD CONSTRAINT %I CHECK (error_code IN (%s))', c.conname,
                   (SELECT string_agg(quote_literal(x), ', ') FROM unnest(v_vals || 'tenant_erasing'::text) x));
  END LOOP;
END $ec$;

-- brain_row_owner: usage resolves its owner through the job (same as result / execution). Patched only when
-- the current body lacks the branch, so a later-or-earlier identical branch is not duplicated or lost.
DO $bro$
BEGIN
  IF (SELECT strpos(p.prosrc, '''usage''') FROM pg_proc p WHERE p.oid = 'account_erase_private.brain_row_owner(text,jsonb)'::regprocedure) = 0 THEN
    CREATE OR REPLACE FUNCTION account_erase_private.brain_row_owner(p_table text, p_row jsonb)
    RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $f$
    BEGIN
      CASE p_table
      WHEN 'job', 'claim', 'authorization_request', 'feedback', 'jev_grant' THEN RETURN (p_row ->> 'user_id')::uuid;
      WHEN 'result', 'execution', 'usage' THEN
        RETURN (SELECT j.user_id FROM brain_machine_private.job j WHERE j.id = (p_row ->> 'job_id')::uuid);
      WHEN 'feedback_receipt' THEN
        RETURN (SELECT f.user_id FROM brain_machine_private.feedback f WHERE f.event_id = (p_row ->> 'event_id')::uuid);
      WHEN 'jev_revocation' THEN
        RETURN (SELECT g.user_id FROM brain_machine_private.jev_grant g WHERE g.id = (p_row ->> 'grant_id')::uuid);
      ELSE RETURN NULL;
      END CASE;
    END $f$;
    REVOKE ALL ON FUNCTION account_erase_private.brain_row_owner(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
  END IF;
END $bro$;

-- ── user_deletion: brain_state values + the ledger chain position ────────────────────────────────
DO $chk$
DECLARE c record;
BEGIN
  FOR c IN SELECT k.conname FROM pg_constraint k
            WHERE k.conrelid = 'public.user_deletion'::regclass AND k.contype = 'c' AND pg_get_constraintdef(k.oid) LIKE '%brain_state%'
              AND pg_get_constraintdef(k.oid) LIKE '%erase_required%' AND pg_get_constraintdef(k.oid) NOT LIKE '%erase_pending%'
  LOOP
    EXECUTE format('ALTER TABLE public.user_deletion DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $chk$;
ALTER TABLE public.user_deletion ADD COLUMN IF NOT EXISTS brain_tombstone_seq bigint CHECK (brain_tombstone_seq IS NULL OR brain_tombstone_seq >= 1);
DO $add$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = 'public.user_deletion'::regclass AND k.conname = 'user_deletion_brain_state_values') THEN
    ALTER TABLE public.user_deletion ADD CONSTRAINT user_deletion_brain_state_values
      CHECK (brain_state IN ('unknown', 'never_enrolled', 'erase_required', 'erase_pending', 'erased'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = 'public.user_deletion'::regclass AND k.conname = 'user_deletion_brain_erased_seq') THEN
    ALTER TABLE public.user_deletion ADD CONSTRAINT user_deletion_brain_erased_seq
      CHECK ((brain_state = 'erased') = (brain_tombstone_seq IS NOT NULL));
  END IF;
END $add$;

-- erased is final: no code path (including a superuser UPDATE through the API roles' functions) may leave it.
CREATE OR REPLACE FUNCTION account_erase_private.brain_state_no_downgrade()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.brain_state = 'erased' AND (NEW.brain_state IS DISTINCT FROM 'erased' OR NEW.brain_tombstone_seq IS DISTINCT FROM OLD.brain_tombstone_seq) THEN
    RAISE EXCEPTION 'BRAIN_STATE_NO_DOWNGRADE' USING errcode = '55000';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS brain_state_no_downgrade ON public.user_deletion;
CREATE TRIGGER brain_state_no_downgrade BEFORE UPDATE ON public.user_deletion
  FOR EACH ROW EXECUTE FUNCTION account_erase_private.brain_state_no_downgrade();

-- ── brain_enrollment: written when a user enters / leaves a brain_worker principal's tenant_scope ──
CREATE TABLE IF NOT EXISTS public.brain_enrollment (
  user_id uuid PRIMARY KEY,                       -- no FK: the record outlives auth.users (like user_deletion)
  principal_id uuid NOT NULL,
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  unenrolled_at timestamptz,
  -- Worker principals that held this tenant when another principal enrolled it. While one of them is still not
  -- revoked the erase cannot tell which worker holds the data (BRAIN_ERASE_AMBIGUOUS): rotate by revoking first.
  displaced_principals uuid[] NOT NULL DEFAULT '{}'
);
ALTER TABLE public.brain_enrollment ADD COLUMN IF NOT EXISTS displaced_principals uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE public.brain_enrollment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brain_enrollment FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION account_erase_private.scope_users(p_scope jsonb)
RETURNS uuid[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(array_agg(DISTINCT (e #>> '{}')::uuid), '{}'::uuid[])
    FROM pg_catalog.jsonb_array_elements(CASE WHEN pg_catalog.jsonb_typeof(p_scope -> 'users') = 'array' THEN p_scope -> 'users' ELSE '[]'::jsonb END) e
   WHERE pg_catalog.jsonb_typeof(e) = 'string'
     AND (e #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
$$;

CREATE OR REPLACE FUNCTION account_erase_private.brain_enrollment_track()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_users uuid[];
BEGIN
  IF NEW.kind <> 'brain_worker' THEN RETURN NEW; END IF;
  v_users := account_erase_private.scope_users(NEW.tenant_scope);
  UPDATE public.brain_enrollment e SET unenrolled_at = pg_catalog.now()
   WHERE e.principal_id = NEW.id AND e.unenrolled_at IS NULL AND NOT (e.user_id = ANY (v_users));
  -- a principal that voluntarily stops listing the user is no longer a displaced holder
  UPDATE public.brain_enrollment e SET displaced_principals = pg_catalog.array_remove(e.displaced_principals, NEW.id)
   WHERE NEW.id = ANY (e.displaced_principals) AND NOT (e.user_id = ANY (v_users))
     AND NOT EXISTS (SELECT 1 FROM public.user_deletion d WHERE d.user_id = e.user_id);   -- begin shrinks every scope: that is not a release
  INSERT INTO public.brain_enrollment AS en (user_id, principal_id)
    SELECT u, NEW.id FROM pg_catalog.unnest(v_users) u
     WHERE NOT EXISTS (SELECT 1 FROM public.brain_enrollment e WHERE e.user_id = u AND e.principal_id = NEW.id AND e.unenrolled_at IS NULL)
  ON CONFLICT (user_id) DO UPDATE SET principal_id = EXCLUDED.principal_id, enrolled_at = pg_catalog.now(), unenrolled_at = NULL,
    displaced_principals = (SELECT coalesce(pg_catalog.array_agg(DISTINCT d), '{}'::uuid[])
        FROM pg_catalog.unnest(en.displaced_principals || CASE WHEN en.unenrolled_at IS NULL AND en.principal_id <> EXCLUDED.principal_id THEN ARRAY[en.principal_id] ELSE '{}'::uuid[] END) d
       WHERE d <> EXCLUDED.principal_id);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS brain_enrollment_track ON public.service_principal;
CREATE TRIGGER brain_enrollment_track AFTER INSERT OR UPDATE OF tenant_scope ON public.service_principal
  FOR EACH ROW EXECUTE FUNCTION account_erase_private.brain_enrollment_track();
-- Principals registered before this migration.
INSERT INTO public.brain_enrollment (user_id, principal_id, enrolled_at, unenrolled_at)
  SELECT u, s.id, s.created_at, s.revoked_at
    FROM public.service_principal s CROSS JOIN LATERAL pg_catalog.unnest(account_erase_private.scope_users(s.tenant_scope)) u
   WHERE s.kind = 'brain_worker'
ON CONFLICT (user_id) DO NOTHING;

-- ── brain_erase_op ───────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.brain_erase_op (
  op_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE,                   -- no FK: kept after the account is gone
  principal_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  challenge text NOT NULL CHECK (challenge ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'erase_pending' CHECK (state IN ('erase_pending', 'erased')),
  receipt_seq bigint UNIQUE CHECK (receipt_seq IS NULL OR receipt_seq >= 1),
  receipt_tuple jsonb,
  erased_at timestamptz,
  CHECK ((state = 'erased') = (receipt_seq IS NOT NULL AND receipt_tuple IS NOT NULL AND erased_at IS NOT NULL))
);
ALTER TABLE public.brain_erase_op ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brain_erase_op FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION account_erase_private.brain_erase_op_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state = 'erased'
     OR NEW.op_id <> OLD.op_id OR NEW.user_id <> OLD.user_id OR NEW.principal_id <> OLD.principal_id OR NEW.challenge <> OLD.challenge THEN
    RAISE EXCEPTION 'BRAIN_ERASE_OP_IMMUTABLE' USING errcode = '55000';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS brain_erase_op_guard ON public.brain_erase_op;
CREATE TRIGGER brain_erase_op_guard BEFORE UPDATE OR DELETE ON public.brain_erase_op
  FOR EACH ROW EXECUTE FUNCTION account_erase_private.brain_erase_op_guard();

-- Deletion registration: both tables are kept forever, like user_deletion (no content).
INSERT INTO account_erase_private.exclusion (relation, reason) VALUES
  ('public.brain_enrollment'::regclass, 'enrollment history that must outlive the account (decides whether a Brain erase is required); ids only'),
  ('public.brain_erase_op'::regclass, 'the persistent Brain erase operation and its receipt tuple; kept forever like user_deletion; ids and hashes only')
ON CONFLICT (relation) DO UPDATE SET reason = excluded.reason;
-- usage is deleted before job (it references it); owner via the job. 175 sits between result (170) and job (180).
INSERT INTO account_erase_private.plan (ord, relation, predicate) VALUES
  (175, 'brain_machine_private.usage'::regclass, 'job_id IN (SELECT j.id FROM brain_machine_private.job j WHERE j.user_id = $1)')
ON CONFLICT (relation) DO UPDATE SET ord = excluded.ord, predicate = excluded.predicate;

-- ── canonical JSON + usage digest (sha256 of canonical_json(usage), spec §4) ─────────────────────
CREATE OR REPLACE FUNCTION account_erase_private.canonical_json(p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE pg_catalog.jsonb_typeof(p)
    WHEN 'object' THEN '{' || coalesce((SELECT pg_catalog.string_agg(pg_catalog.to_jsonb(k.key)::text || ':' || account_erase_private.canonical_json(k.value), ',' ORDER BY k.key COLLATE "C")
                                           FROM pg_catalog.jsonb_each(p) k), '') || '}'
    WHEN 'array' THEN '[' || coalesce((SELECT pg_catalog.string_agg(account_erase_private.canonical_json(e.value), ',' ORDER BY e.ord)
                                         FROM pg_catalog.jsonb_array_elements(p) WITH ORDINALITY e(value, ord)), '') || ']'
    ELSE p::text END
$$;
CREATE OR REPLACE FUNCTION account_erase_private.usage_digest(p_usage jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(account_erase_private.canonical_json(p_usage), 'UTF8')), 'hex')
$$;
-- usage = { calls: [{ input_tokens, output_tokens, cost_micro_cny }], total_micro_cny, basis_version }:
-- non-negative integers, total = sum of the call costs.
CREATE OR REPLACE FUNCTION account_erase_private.usage_valid(p_usage jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE c jsonb; v_sum numeric := 0;
BEGIN
  IF pg_catalog.jsonb_typeof(p_usage) IS DISTINCT FROM 'object'
     OR pg_catalog.jsonb_typeof(p_usage -> 'calls') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_typeof(p_usage -> 'total_micro_cny') IS DISTINCT FROM 'number'
     OR (p_usage ->> 'total_micro_cny')::numeric <> pg_catalog.trunc((p_usage ->> 'total_micro_cny')::numeric)
     OR (p_usage ->> 'total_micro_cny')::numeric < 0 OR (p_usage ->> 'total_micro_cny')::numeric > 9000000000000000
     OR p_usage -> 'basis_version' IS NULL OR pg_catalog.jsonb_typeof(p_usage -> 'basis_version') NOT IN ('string', 'number') THEN
    RETURN false;
  END IF;
  FOR c IN SELECT e FROM pg_catalog.jsonb_array_elements(p_usage -> 'calls') e LOOP
    IF pg_catalog.jsonb_typeof(c) <> 'object'
       OR pg_catalog.jsonb_typeof(c -> 'cost_micro_cny') IS DISTINCT FROM 'number'
       OR (c ->> 'cost_micro_cny')::numeric <> pg_catalog.trunc((c ->> 'cost_micro_cny')::numeric)
       OR (c ->> 'cost_micro_cny')::numeric < 0 OR (c ->> 'cost_micro_cny')::numeric > 9000000000000000 THEN
      RETURN false;
    END IF;
    v_sum := v_sum + (c ->> 'cost_micro_cny')::numeric;
  END LOOP;
  RETURN v_sum = (p_usage ->> 'total_micro_cny')::numeric;
END $$;
REVOKE ALL ON FUNCTION account_erase_private.scope_users(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.brain_enrollment_track() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.brain_state_no_downgrade() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.brain_erase_op_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.canonical_json(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.usage_digest(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION account_erase_private.usage_valid(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ── account_erase_step: brain_cleared / pa_erased rewritten; the other branches are verbatim ─────
CREATE OR REPLACE FUNCTION public.account_erase_step(p_user uuid, p_step text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '10s' AS $$
DECLARE
  v_row public.user_deletion;
  v_order text[] := ARRAY['fenced','drained','brain_cleared','pa_erased','auth_erased','ledger_tombstoned','completed'];
  v_cur integer; v_target integer;
  v_floor interval;
  v_deleted jsonb; v_late jsonb; v_left jsonb; v_ext text[]; v_redacted integer;
  v_enrollment public.brain_enrollment; v_op uuid;
BEGIN
  IF p_user IS NULL OR p_step IS NULL OR NOT (p_step = ANY (v_order)) THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-erase:' || p_user::text, 0));
  SELECT * INTO v_row FROM public.user_deletion d WHERE d.user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND'); END IF;
  v_cur := array_position(v_order, v_row.step); v_target := array_position(v_order, p_step);
  IF v_target <= v_cur THEN RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true, 'already', true); END IF;
  IF v_target <> v_cur + 1 THEN
    RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'STEP_OUT_OF_ORDER');
  END IF;

  IF p_step = 'drained' THEN
    SELECT drain_floor INTO v_floor FROM account_erase_private.settings WHERE id;
    IF now() < v_row.requested_at + v_floor
       OR EXISTS (SELECT 1 FROM public.knowledge_grain_job WHERE user_id = p_user AND state = 'leased' AND lease_until > now())
       OR EXISTS (SELECT 1 FROM public.knowledge_job WHERE user_id = p_user AND state = 'leased' AND lease_until > now()) THEN
      RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'DRAIN_WAIT',
        'retry_after', greatest(1, ceil(extract(epoch FROM (v_row.requested_at + v_floor - now())))::integer));
    END IF;

  ELSIF p_step = 'brain_cleared' THEN
    IF v_row.brain_state = 'erased' THEN
      NULL;   -- the Brain receipt was verified and persisted: stored evidence can no longer reset the state
    ELSIF v_row.brain_state = 'erase_pending' THEN
      RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'BRAIN_ERASE_PENDING');
    ELSE
      SELECT * INTO v_enrollment FROM public.brain_enrollment e WHERE e.user_id = p_user;
      IF FOUND
         OR EXISTS (SELECT 1 FROM brain_machine_private.job WHERE user_id = p_user)
         OR EXISTS (SELECT 1 FROM brain_reading_private.account WHERE user_id = p_user)
         OR EXISTS (SELECT 1 FROM public.pa_bridge_grant WHERE user_id = p_user)
         OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(v_row.detail -> 'grants_at_begin', '[]'::jsonb)) f WHERE f LIKE 'brain\_%')
         OR EXISTS (SELECT 1 FROM public.audit_log a WHERE a.event = 'access.feature_granted'
                      AND a.payload ->> 'user_id' = p_user::text AND a.payload ->> 'feature' LIKE 'brain\_%') THEN
        IF v_enrollment.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.service_principal s
              WHERE s.id = ANY (v_enrollment.displaced_principals) AND s.revoked_at IS NULL) THEN
          -- Two live workers claimed this tenant: one receipt cannot prove both erased. Revoke the displaced one first.
          RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'BRAIN_ERASE_AMBIGUOUS');
        END IF;
        IF v_enrollment.user_id IS NOT NULL THEN
          -- A Brain worker held this tenant: open the persistent erase operation the worker will answer.
          INSERT INTO public.brain_erase_op (user_id, principal_id, challenge)
            VALUES (p_user, v_enrollment.principal_id, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
            ON CONFLICT (user_id) DO NOTHING;
          SELECT o.op_id INTO v_op FROM public.brain_erase_op o WHERE o.user_id = p_user;
          UPDATE public.user_deletion SET brain_state = 'erase_pending' WHERE user_id = p_user RETURNING * INTO v_row;
          RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'BRAIN_ERASE_PENDING', 'brain_erase_op', v_op);
        END IF;
        -- Evidence of Brain use but no enrollment (no worker principal to answer): stays required.
        UPDATE public.user_deletion SET brain_state = 'erase_required' WHERE user_id = p_user RETURNING * INTO v_row;
        RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'BRAIN_ERASE_REQUIRED');
      END IF;
      UPDATE public.user_deletion SET brain_state = 'never_enrolled' WHERE user_id = p_user;
    END IF;

  ELSIF p_step = 'pa_erased' THEN
    IF v_row.brain_state NOT IN ('never_enrolled', 'erased') THEN
      RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'BRAIN_ERASE_REQUIRED');
    END IF;
    PERFORM pg_catalog.set_config('pa.erasure_user', p_user::text, true);
    -- The user's channel ids are read here, before the sweep deletes them, only to redact admin audit rows.
    SELECT coalesce(array_agg(DISTINCT c.external_id), '{}') INTO v_ext FROM public.channel_identities c WHERE c.user_id = p_user;
    v_deleted := account_erase_private.sweep(p_user);
    v_redacted := account_erase_private.redact_audit(p_user, v_ext);
    v_left := account_erase_private.remaining(p_user);
    IF v_left <> '{}'::jsonb THEN RAISE EXCEPTION 'ACCOUNT_ERASE_INCOMPLETE %', v_left; END IF;
    UPDATE public.user_deletion SET detail = detail || jsonb_build_object('pa_erased', v_deleted, 'audit_redacted', v_redacted,
           'external_id_count', cardinality(v_ext)) WHERE user_id = p_user;

  ELSIF p_step = 'auth_erased' THEN
    PERFORM pg_catalog.set_config('pa.erasure_user', p_user::text, true);
    v_late := account_erase_private.sweep(p_user);           -- rows written after pa_erased (NO ACTION children)
    DELETE FROM public.profiles WHERE id = p_user;
    DELETE FROM auth.users WHERE id = p_user;
    UPDATE public.user_deletion SET detail = detail || jsonb_build_object('late_rows_before_auth', v_late) WHERE user_id = p_user;

  ELSIF p_step = 'ledger_tombstoned' THEN
    RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', false, 'code', 'LEDGER_RECORD_REQUIRED');

  ELSIF p_step = 'completed' THEN
    PERFORM pg_catalog.set_config('pa.erasure_user', p_user::text, true);
    v_late := account_erase_private.sweep(p_user);
    PERFORM account_erase_private.redact_audit(p_user, '{}');
    UPDATE public.service_principal s
       SET tenant_scope = jsonb_set(s.tenant_scope, '{users}',
             coalesce((SELECT jsonb_agg(e) FROM jsonb_array_elements(s.tenant_scope -> 'users') e WHERE e #>> '{}' <> p_user::text), '[]'::jsonb))
     WHERE s.tenant_scope -> 'users' ? p_user::text;
    v_left := account_erase_private.remaining(p_user);
    IF v_left <> '{}'::jsonb OR EXISTS (SELECT 1 FROM auth.users WHERE id = p_user) THEN
      RAISE EXCEPTION 'ACCOUNT_ERASE_INCOMPLETE %', v_left;
    END IF;
    UPDATE public.user_deletion SET completed_at = now(), step = 'completed',
           detail = detail || jsonb_build_object('late_rows_before_completion', v_late) WHERE user_id = p_user;
  END IF;

  UPDATE public.user_deletion SET step = p_step WHERE user_id = p_user RETURNING * INTO v_row;
  RETURN public.account_erase_status_row(v_row) || jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.account_erase_step(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_erase_step(uuid, text) TO service_role;

-- ── erase channel RPCs ───────────────────────────────────────────────────────────────────────────
-- Pending operations of one worker principal (revoked principals included: the caller already authenticated
-- the bearer by token hash; this only lists what that principal must answer).
CREATE OR REPLACE FUNCTION public.brain_erase_pending(p_principal_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_principal_id IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023'; END IF;
  RETURN jsonb_build_object('ok', true, 'ops', coalesce((
    SELECT jsonb_agg(jsonb_build_object('op_id', o.op_id, 'user_id', o.user_id, 'challenge', o.challenge) ORDER BY o.created_at, o.op_id)
      FROM public.brain_erase_op o JOIN public.user_deletion d ON d.user_id = o.user_id
     WHERE o.principal_id = p_principal_id AND o.state = 'erase_pending' AND d.brain_state = 'erase_pending'), '[]'::jsonb));
END $$;

-- The receipt. The hash-chain tuple (subject, op_id, log_head_hash, receipt at seq) is verified by the caller
-- against the ledger BEFORE this call (ledger.js verifyTombstone); this function enforces the database side:
-- principal / op / user binding, op state, exact-tuple replay, aborted-job spend finalization, final state.
CREATE OR REPLACE FUNCTION public.brain_erase_receipt(p_principal_id uuid, p_op_id uuid, p_user_id uuid, p_seq bigint,
                                                      p_log_head_hash text, p_receipt text, p_aborted_jobs jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET lock_timeout = '10s' AS $$
DECLARE
  v_op public.brain_erase_op; v_row public.user_deletion;
  v_items jsonb; v_tuple jsonb; e jsonb; r record;
  v_job brain_machine_private.job; v_claim_ok boolean; v_claim jsonb; v_led public.user_spend_ledger;
  v_usage jsonb; v_digest text; v_have text; v_res jsonb; v_basis jsonb;
  v_sc integer := 0; v_sm bigint := 0; v_rc integer := 0; v_rm bigint := 0; v_msg text; v_attempts integer;
BEGIN
  IF p_principal_id IS NULL OR p_op_id IS NULL OR p_user_id IS NULL OR p_seq IS NULL OR p_seq < 1
     OR p_log_head_hash IS NULL OR p_log_head_hash !~ '^[0-9a-f]{64}$'
     OR p_receipt IS NULL OR p_receipt = '' OR char_length(p_receipt) > 200
     OR p_aborted_jobs IS NULL OR jsonb_typeof(p_aborted_jobs) <> 'array' OR jsonb_array_length(p_aborted_jobs) > 1000 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_aborted_jobs) x LOOP
    IF jsonb_typeof(e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(e) k WHERE k NOT IN ('job_id', 'attempt', 'usage'))
       OR jsonb_typeof(e -> 'job_id') IS DISTINCT FROM 'string'
       OR (e ->> 'job_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR jsonb_typeof(e -> 'attempt') IS DISTINCT FROM 'number' OR (e ->> 'attempt') !~ '^[1-9][0-9]{0,8}$'
       OR (e ? 'usage' AND jsonb_typeof(e -> 'usage') NOT IN ('object', 'null')) THEN
      RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
    END IF;
  END LOOP;
  -- Normalised, order-independent form (also the replay comparison form); a JSON null usage is "no usage".
  SELECT coalesce(jsonb_agg(n ORDER BY n ->> 'job_id', (n ->> 'attempt')::integer), '[]'::jsonb) INTO v_items FROM (
    SELECT jsonb_build_object('job_id', lower(x ->> 'job_id'), 'attempt', (x ->> 'attempt')::integer)
           || CASE WHEN jsonb_typeof(x -> 'usage') = 'object' THEN jsonb_build_object('usage', x -> 'usage') ELSE '{}'::jsonb END AS n
      FROM jsonb_array_elements(p_aborted_jobs) x) s;
  IF (SELECT count(DISTINCT (n ->> 'job_id', n ->> 'attempt')) FROM jsonb_array_elements(v_items) n) <> jsonb_array_length(v_items) THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING errcode = '22023';
  END IF;
  v_tuple := jsonb_build_object('seq', p_seq, 'log_head_hash', p_log_head_hash, 'receipt', p_receipt, 'aborted_jobs', v_items);

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('account-erase:' || p_user_id::text, 0));
  SELECT * INTO v_op FROM public.brain_erase_op o WHERE o.op_id = p_op_id FOR UPDATE;
  -- One answer for "no such op", "other principal's op" and "other user's op": no oracle across tenants.
  IF NOT FOUND OR v_op.principal_id <> p_principal_id OR v_op.user_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ERASE_OP_NOT_FOUND');
  END IF;
  IF v_op.state = 'erased' THEN
    IF v_op.receipt_tuple = v_tuple THEN RETURN jsonb_build_object('ok', true, 'replayed', true); END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'ERASE_TUPLE_MISMATCH');
  END IF;
  SELECT * INTO v_row FROM public.user_deletion d WHERE d.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_row.brain_state <> 'erase_pending' THEN RETURN jsonb_build_object('ok', false, 'code', 'ERASE_STATE_INVALID'); END IF;
  IF EXISTS (SELECT 1 FROM public.brain_erase_op o WHERE o.receipt_seq = p_seq) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'RECEIPT_SEQ_REUSED');
  END IF;

  BEGIN   -- everything below rolls back together on a refusal
    -- 1. aborted_jobs, job locks in job-id order (the items are sorted)
    FOR e IN SELECT x FROM jsonb_array_elements(v_items) x LOOP
      SELECT * INTO v_job FROM brain_machine_private.job j WHERE j.id = (e ->> 'job_id')::uuid FOR UPDATE;
      IF NOT FOUND OR v_job.user_id <> p_user_id THEN RAISE EXCEPTION 'ERASE_REJECT:ABORTED_JOB_MISMATCH' USING errcode = 'P0001'; END IF;
      -- Claim history: (job_id, attempt) must exist. Before 20261022130000 claim has no attempt column
      -- (one claim per job, attempt 1); the row is read as jsonb so both shapes work.
      SELECT bool_or(CASE WHEN to_jsonb(c) ? 'attempt' THEN (to_jsonb(c) ->> 'attempt')::integer ELSE 1 END = (e ->> 'attempt')::integer),
             (array_agg(to_jsonb(c)) FILTER (WHERE CASE WHEN to_jsonb(c) ? 'attempt' THEN (to_jsonb(c) ->> 'attempt')::integer ELSE 1 END = (e ->> 'attempt')::integer))[1]
        INTO v_claim_ok, v_claim FROM brain_machine_private.claim c WHERE c.job_id = v_job.id;
      IF v_claim_ok IS NOT TRUE THEN RAISE EXCEPTION 'ERASE_REJECT:ABORTED_JOB_MISMATCH' USING errcode = 'P0001'; END IF;
      v_usage := e -> 'usage';
      IF v_usage IS NOT NULL THEN
        IF NOT account_erase_private.usage_valid(v_usage) THEN RAISE EXCEPTION 'ERASE_REJECT:USAGE_INVALID' USING errcode = 'P0001'; END IF;
        -- basis_version is checked against the bound this attempt ran under: the claim row for a replaced
        -- attempt, the job otherwise (columns that do not exist yet are simply not compared).
        v_basis := CASE WHEN (e ->> 'attempt')::integer < v_job.attempt AND v_claim ? 'bound_version' THEN v_claim -> 'bound_version'
                        WHEN to_jsonb(v_job) ? 'bound_version' THEN to_jsonb(v_job) -> 'bound_version' ELSE NULL END;
        IF v_basis IS NOT NULL AND jsonb_typeof(v_basis) <> 'null' AND (v_usage -> 'basis_version') IS DISTINCT FROM v_basis THEN
          RAISE EXCEPTION 'ERASE_REJECT:USAGE_INVALID' USING errcode = 'P0001';
        END IF;
        v_digest := account_erase_private.usage_digest(v_usage);
      END IF;

      IF (e ->> 'attempt')::integer < v_job.attempt THEN
        -- replaced attempt: its usage only; the current attempt and the job are untouched
        IF v_usage IS NOT NULL THEN
          SELECT u.usage_digest INTO v_have FROM brain_machine_private.usage u WHERE u.job_id = v_job.id AND u.attempt = (e ->> 'attempt')::integer;
          IF NOT FOUND THEN
            INSERT INTO brain_machine_private.usage (job_id, attempt, usage, usage_digest) VALUES (v_job.id, (e ->> 'attempt')::integer, v_usage, v_digest);
          ELSIF v_have <> v_digest THEN RAISE EXCEPTION 'ERASE_REJECT:USAGE_CONFLICT' USING errcode = 'P0001'; END IF;
        END IF;
        CONTINUE;
      END IF;

      IF v_job.state = 'published' THEN
        -- publish committed but Brain never saw the response: the terminal state stands
        IF v_usage IS NOT NULL THEN
          SELECT u.usage_digest INTO v_have FROM brain_machine_private.usage u WHERE u.job_id = v_job.id AND u.attempt = v_job.attempt;
          IF NOT FOUND OR v_have <> v_digest THEN RAISE EXCEPTION 'ERASE_REJECT:USAGE_CONFLICT' USING errcode = 'P0001'; END IF;
        END IF;
        CONTINUE;
      END IF;
      IF v_job.state IN ('pending', 'claimed') THEN
        UPDATE brain_machine_private.job SET state = 'failed', error_code = 'tenant_erasing' WHERE id = v_job.id;
      END IF;   -- failed / held / revoked keep their state
      -- supplied usage is recorded (or compared with the stored row) whatever state its reservation is in
      IF v_usage IS NOT NULL THEN
        SELECT u.usage_digest INTO v_have FROM brain_machine_private.usage u WHERE u.job_id = v_job.id AND u.attempt = v_job.attempt;
        IF NOT FOUND THEN
          INSERT INTO brain_machine_private.usage (job_id, attempt, usage, usage_digest) VALUES (v_job.id, v_job.attempt, v_usage, v_digest);
        ELSIF v_have <> v_digest THEN RAISE EXCEPTION 'ERASE_REJECT:USAGE_CONFLICT' USING errcode = 'P0001'; END IF;
      END IF;
      IF v_job.spend_reservation_id IS NOT NULL THEN
        SELECT * INTO v_led FROM public.user_spend_ledger g WHERE g.reservation_id = v_job.spend_reservation_id FOR UPDATE;
        IF FOUND AND (v_led.user_id <> p_user_id OR v_led.meter <> 'brain_analysis') THEN
          RAISE EXCEPTION 'ERASE_REJECT:ABORTED_JOB_MISMATCH' USING errcode = 'P0001';
        END IF;
        IF FOUND AND v_led.state = 'reserved' THEN
          IF v_usage IS NOT NULL THEN
            v_res := public.spend_settle(v_led.reservation_id, (v_usage ->> 'total_micro_cny')::bigint);
            IF v_res ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'ERASE_REJECT:SETTLE_FAILED' USING errcode = 'P0001'; END IF;
            v_sc := v_sc + 1; v_sm := v_sm + (v_usage ->> 'total_micro_cny')::bigint;
          ELSE
            v_res := public.spend_release(v_led.reservation_id);
            IF v_res ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'ERASE_REJECT:SETTLE_FAILED' USING errcode = 'P0001'; END IF;
            v_rc := v_rc + 1; v_rm := v_rm + v_led.reserved_micro_cny;
          END IF;
        END IF;   -- an already settled / released reservation keeps its books
      END IF;
    END LOOP;

    -- 2. fallback scan: every reservation of this user's Brain analysis still open (unclaimed jobs, replaced
    --    attempts, anything the list did not mention) is released; none may survive this transaction.
    FOR r IN SELECT g.reservation_id, g.reserved_micro_cny FROM public.user_spend_ledger g
              WHERE g.user_id = p_user_id AND g.meter = 'brain_analysis' AND g.state = 'reserved' ORDER BY g.reservation_id FOR UPDATE
    LOOP
      v_res := public.spend_release(r.reservation_id);
      IF v_res ->> 'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'ERASE_REJECT:SETTLE_FAILED' USING errcode = 'P0001'; END IF;
      v_rc := v_rc + 1; v_rm := v_rm + r.reserved_micro_cny;
    END LOOP;
    IF EXISTS (SELECT 1 FROM public.user_spend_ledger g WHERE g.user_id = p_user_id AND g.meter = 'brain_analysis' AND g.state = 'reserved') THEN
      RAISE EXCEPTION 'BRAIN_ERASE_RESERVED_REMAINS';
    END IF;

    -- 3. redacted aggregate audit event (no job ids, no user id), then the final state
    INSERT INTO public.audit_log (user_id, event, payload)
      VALUES (v_row.requested_by, 'brain.erase_spend', jsonb_build_object('settled_count', v_sc, 'settled_micro_cny', v_sm,
                                                                         'released_count', v_rc, 'released_reserved_micro_cny', v_rm));
    UPDATE public.brain_erase_op SET state = 'erased', receipt_seq = p_seq, receipt_tuple = v_tuple, erased_at = now() WHERE op_id = p_op_id;
    UPDATE public.user_deletion SET brain_state = 'erased', brain_tombstone_seq = p_seq,
           detail = detail || jsonb_build_object('brain_erase', jsonb_build_object('aborted_jobs', jsonb_array_length(v_items),
             'settled_count', v_sc, 'released_count', v_rc)) WHERE user_id = p_user_id;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    IF v_msg LIKE 'ERASE_REJECT:%' THEN RETURN jsonb_build_object('ok', false, 'code', substr(v_msg, 14)); END IF;
    RAISE;
  END;
  RETURN jsonb_build_object('ok', true, 'replayed', false);
END $$;

REVOKE ALL ON FUNCTION public.brain_erase_pending(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brain_erase_receipt(uuid, uuid, uuid, bigint, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brain_erase_pending(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brain_erase_receipt(uuid, uuid, uuid, bigint, text, text, jsonb) TO service_role;

-- Part of the deletion flow itself (like account_erase_*): never hold-wrapped.
INSERT INTO account_erase_private.service_exception (fn, reason)
SELECT f::regprocedure, 'the Brain erase channel (P3-d): answers an erase the deletion flow itself started; must work while the user is fenced'
  FROM (VALUES ('public.brain_erase_pending(uuid)'), ('public.brain_erase_receipt(uuid,uuid,uuid,bigint,text,text,jsonb)')) v(f)
ON CONFLICT (fn) DO UPDATE SET reason = excluded.reason;

-- The direct-write fence (20261012100000) covers authenticated-writable tables only; the new tables grant
-- nothing to any API role, so there is nothing to add. Post-checks:
DO $post$
BEGIN
  IF pg_catalog.has_function_privilege('anon', 'public.brain_erase_receipt(uuid,uuid,uuid,bigint,text,text,jsonb)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.brain_erase_receipt(uuid,uuid,uuid,bigint,text,text,jsonb)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.brain_erase_pending(uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.brain_erase_pending(uuid)', 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', 'public.brain_erase_receipt(uuid,uuid,uuid,bigint,text,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'P3D_POST: erase channel RPC grants are wrong';
  END IF;
  IF (SELECT count(*) FROM account_erase_private.plan) < 100 THEN RAISE EXCEPTION 'P3D_POST: plan too small'; END IF;
END $post$;

COMMIT;
