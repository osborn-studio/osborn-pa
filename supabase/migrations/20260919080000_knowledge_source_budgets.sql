-- R20: authorization ledger, NOT a provider billing guarantee. No providers enabled.
-- Calendar months and reset instants are UTC, independent of session timezone.
BEGIN;
CREATE TABLE IF NOT EXISTS public.knowledge_source_policy (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('wechat','xiaohongshu','xiaoyuzhou')),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  enabled boolean NOT NULL DEFAULT false,
  ocr_allowed boolean NOT NULL DEFAULT false,
  asr_allowed boolean NOT NULL DEFAULT false,
  provider text CHECK (provider ~ '^[a-z][a-z0-9_-]{0,63}$'),
  monthly_cap_fen integer CHECK (monthly_cap_fen BETWEEN 0 AND 10000),
  frozen boolean NOT NULL DEFAULT false,
  PRIMARY KEY (user_id,source),
  CHECK (NOT enabled OR (provider IS NOT NULL AND monthly_cap_fen IS NOT NULL AND monthly_cap_fen > 0 AND (ocr_allowed OR asr_allowed)))
);
CREATE TABLE IF NOT EXISTS public.knowledge_source_month (
  user_id uuid NOT NULL,
  source text NOT NULL,
  month date NOT NULL CHECK (extract(day FROM month)=1),
  spent_fen bigint NOT NULL DEFAULT 0 CHECK (spent_fen >= 0),
  held_fen bigint NOT NULL DEFAULT 0 CHECK (held_fen >= 0),
  PRIMARY KEY (user_id,source,month),
  FOREIGN KEY (user_id,source) REFERENCES public.knowledge_source_policy ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.knowledge_source_reservation (
  user_id uuid NOT NULL,
  id uuid NOT NULL,
  source text NOT NULL,
  month date NOT NULL,
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_-]{0,63}$'),
  operation text NOT NULL CHECK (operation IN ('ocr','asr')),
  reserved_fen integer NOT NULL CHECK (reserved_fen BETWEEN 1 AND 10000),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','started','settled','released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  actual_fen bigint CHECK (actual_fen BETWEEN 0 AND 1000000000),
  outcome text CHECK (outcome IN ('charged','no_charge','cancelled')),
  evidence text CHECK (evidence ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$'),
  PRIMARY KEY (user_id,id),
  FOREIGN KEY (user_id,source,month) REFERENCES public.knowledge_source_month ON DELETE CASCADE,
  CHECK ((state IN ('reserved','started') AND actual_fen IS NULL AND outcome IS NULL AND evidence IS NULL)
    OR (state IN ('settled','released') AND actual_fen IS NOT NULL AND outcome IS NOT NULL
      AND ((outcome='cancelled' AND state='released' AND started_at IS NULL AND actual_fen=0 AND evidence IS NULL)
        OR (started_at IS NOT NULL AND evidence IS NOT NULL
          AND ((outcome='charged' AND actual_fen>0 AND state='settled') OR (outcome='no_charge' AND actual_fen=0)))))),
  CHECK (state <> 'started' OR started_at IS NOT NULL)
);

ALTER TABLE public.knowledge_source_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_source_month ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_source_reservation ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS source_policy_own_read ON public.knowledge_source_policy;
CREATE POLICY source_policy_own_read ON public.knowledge_source_policy FOR SELECT TO authenticated USING (user_id=(SELECT auth.uid()));
DROP POLICY IF EXISTS source_month_own_read ON public.knowledge_source_month;
CREATE POLICY source_month_own_read ON public.knowledge_source_month FOR SELECT TO authenticated USING (user_id=(SELECT auth.uid()));
-- Evidence is worker-only. Settings expose only policy and monthly aggregates.
REVOKE ALL ON public.knowledge_source_policy, public.knowledge_source_month, public.knowledge_source_reservation FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.knowledge_source_policy, public.knowledge_source_month TO authenticated;
GRANT SELECT ON public.knowledge_source_policy, public.knowledge_source_month, public.knowledge_source_reservation TO service_role;

CREATE OR REPLACE FUNCTION public.knowledge_source_policies_current(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,public AS $$
DECLARE m date := date_trunc('month',now() AT TIME ZONE 'UTC')::date; result jsonb;
BEGIN
  IF p_user IS NULL THEN RAISE EXCEPTION 'INVALID_POLICY' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object('month',m,'reset_at',to_char(m+interval '1 month','YYYY-MM-DD')||'T00:00:00Z',
    'currency','CNY','policies',jsonb_agg(jsonb_build_object(
      'source',s.source,'version',coalesce(p.version,0),'enabled',coalesce(p.enabled,false),
      'ocr_allowed',coalesce(p.ocr_allowed,false),'asr_allowed',coalesce(p.asr_allowed,false),
      'provider',p.provider,'monthly_cap_fen',p.monthly_cap_fen,'frozen',coalesce(p.frozen,false),
      'spent_fen',coalesce(u.spent_fen,0),'held_fen',coalesce(u.held_fen,0)) ORDER BY s.source)) INTO result
  FROM (VALUES ('wechat'),('xiaohongshu'),('xiaoyuzhou')) s(source)
  LEFT JOIN public.knowledge_source_policy p ON p.user_id=p_user AND p.source=s.source
  LEFT JOIN public.knowledge_source_month u ON u.user_id=p_user AND u.source=s.source AND u.month=m;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_source_policy_update(
  p_user uuid,p_source text,p_expected_version integer,p_enabled boolean,p_ocr boolean,p_asr boolean,p_provider text,p_cap integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,public AS $$
DECLARE v integer;
BEGIN
  IF p_user IS NULL OR p_source IS NULL OR p_source NOT IN ('wechat','xiaohongshu','xiaoyuzhou')
    OR p_expected_version IS NULL OR p_expected_version NOT BETWEEN 0 AND 2147483646
    OR p_enabled IS NULL OR p_ocr IS NULL OR p_asr IS NULL
    OR (p_provider IS NOT NULL AND p_provider !~ '^[a-z][a-z0-9_-]{0,63}$')
    OR (p_cap IS NOT NULL AND p_cap NOT BETWEEN 0 AND 10000)
    OR (p_enabled AND (p_provider IS NULL OR p_cap IS NULL OR p_cap=0 OR NOT (p_ocr OR p_asr)))
    THEN RAISE EXCEPTION 'INVALID_POLICY' USING ERRCODE='22023'; END IF;
  -- One lock per account also serializes UUID reuse across different sources.
  -- Stronger than a per-source/month lock; short DB transactions only.
  PERFORM pg_advisory_xact_lock(hashtextextended('source-budget:'||p_user::text,0));
  INSERT INTO public.knowledge_source_policy(user_id,source) VALUES(p_user,p_source) ON CONFLICT DO NOTHING;
  SELECT version INTO v FROM public.knowledge_source_policy WHERE user_id=p_user AND source=p_source;
  IF v<>p_expected_version THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  UPDATE public.knowledge_source_policy SET version=v+1,enabled=p_enabled,ocr_allowed=p_ocr,asr_allowed=p_asr,
    provider=p_provider,monthly_cap_fen=p_cap WHERE user_id=p_user AND source=p_source;
  -- Opt-out and version changes never remove usage, reservations or freeze.
  RETURN public.knowledge_source_policies_current(p_user);
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_source_budget_reserve(
  p_user uuid,p_id uuid,p_source text,p_provider text,p_operation text,p_amount integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,public AS $$
DECLARE p public.knowledge_source_policy; r public.knowledge_source_reservation; u public.knowledge_source_month;
  m date;
BEGIN
  IF p_user IS NULL OR p_id IS NULL OR p_source IS NULL OR p_source NOT IN ('wechat','xiaohongshu','xiaoyuzhou')
    OR p_provider IS NULL OR p_provider !~ '^[a-z][a-z0-9_-]{0,63}$'
    OR p_operation IS NULL OR p_operation NOT IN ('ocr','asr') OR p_amount IS NULL OR p_amount NOT BETWEEN 1 AND 10000
    THEN RAISE EXCEPTION 'INVALID_BUDGET' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('source-budget:'||p_user::text,0));
  SELECT * INTO r FROM public.knowledge_source_reservation WHERE user_id=p_user AND id=p_id;
  IF FOUND THEN
    IF r.source<>p_source OR r.provider<>p_provider OR r.operation<>p_operation OR r.reserved_fen<>p_amount
      THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
    RETURN to_jsonb(r); -- Replay is a receipt, never permission to call.
  END IF;
  SELECT * INTO p FROM public.knowledge_source_policy WHERE user_id=p_user AND source=p_source;
  IF NOT FOUND OR NOT p.enabled OR (p_operation='ocr' AND NOT p.ocr_allowed) OR (p_operation='asr' AND NOT p.asr_allowed)
    THEN RAISE EXCEPTION 'POLICY_DISABLED'; END IF;
  IF p.provider IS DISTINCT FROM p_provider THEN RAISE EXCEPTION 'PROVIDER_MISMATCH'; END IF;
  IF p.frozen THEN RAISE EXCEPTION 'BUDGET_FROZEN'; END IF;
  m := date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date;
  INSERT INTO public.knowledge_source_month(user_id,source,month) VALUES(p_user,p_source,m) ON CONFLICT DO NOTHING;
  SELECT * INTO u FROM public.knowledge_source_month WHERE user_id=p_user AND source=p_source AND month=m;
  IF u.spent_fen+u.held_fen+p_amount>p.monthly_cap_fen THEN RAISE EXCEPTION 'CAP_EXCEEDED'; END IF;
  INSERT INTO public.knowledge_source_reservation(user_id,id,source,month,provider,operation,reserved_fen)
    VALUES(p_user,p_id,p_source,m,p_provider,p_operation,p_amount) RETURNING * INTO r;
  UPDATE public.knowledge_source_month SET held_fen=held_fen+p_amount WHERE user_id=p_user AND source=p_source AND month=m;
  RETURN to_jsonb(r);
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_source_budget_start(p_user uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,public AS $$
DECLARE p public.knowledge_source_policy; r public.knowledge_source_reservation; u public.knowledge_source_month;
BEGIN
  IF p_user IS NULL OR p_id IS NULL THEN RAISE EXCEPTION 'INVALID_BUDGET' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('source-budget:'||p_user::text,0));
  SELECT * INTO r FROM public.knowledge_source_reservation WHERE user_id=p_user AND id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF r.started_at IS NOT NULL THEN RAISE EXCEPTION 'START_ALREADY_RECORDED'; END IF;
  IF r.state<>'reserved' THEN RAISE EXCEPTION 'ALREADY_TERMINAL'; END IF;
  SELECT * INTO p FROM public.knowledge_source_policy WHERE user_id=p_user AND source=r.source;
  IF NOT p.enabled OR (r.operation='ocr' AND NOT p.ocr_allowed) OR (r.operation='asr' AND NOT p.asr_allowed)
    THEN RAISE EXCEPTION 'POLICY_DISABLED'; END IF;
  IF p.provider IS DISTINCT FROM r.provider THEN RAISE EXCEPTION 'PROVIDER_MISMATCH'; END IF;
  IF p.frozen THEN RAISE EXCEPTION 'BUDGET_FROZEN'; END IF;
  IF r.month<>date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date THEN RAISE EXCEPTION 'MONTH_EXPIRED'; END IF;
  SELECT * INTO u FROM public.knowledge_source_month WHERE user_id=p_user AND source=r.source AND month=r.month;
  IF u.spent_fen+u.held_fen>p.monthly_cap_fen THEN RAISE EXCEPTION 'CAP_EXCEEDED'; END IF;
  UPDATE public.knowledge_source_reservation SET state='started',started_at=clock_timestamp()
    WHERE user_id=p_user AND id=p_id RETURNING * INTO r;
  RETURN jsonb_build_object('call_authorized',true,'reservation',to_jsonb(r));
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_source_budget_settle(
  p_user uuid,p_id uuid,p_actual bigint,p_outcome text,p_evidence text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,public AS $$
DECLARE r public.knowledge_source_reservation; total bigint; cap integer;
BEGIN
  IF p_user IS NULL OR p_id IS NULL OR p_actual IS NULL OR p_actual NOT BETWEEN 0 AND 1000000000
    OR p_outcome IS NULL OR p_outcome NOT IN ('charged','no_charge')
    OR (p_outcome='no_charge' AND p_actual<>0) OR (p_outcome='charged' AND p_actual=0)
    OR p_evidence IS NULL OR p_evidence !~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$'
    THEN RAISE EXCEPTION 'INVALID_BUDGET' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('source-budget:'||p_user::text,0));
  SELECT * INTO r FROM public.knowledge_source_reservation WHERE user_id=p_user AND id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF r.state='settled' THEN
    IF r.actual_fen<>p_actual OR r.outcome<>p_outcome OR r.evidence<>p_evidence THEN RAISE EXCEPTION 'SETTLEMENT_CONFLICT'; END IF;
    RETURN to_jsonb(r);
  END IF;
  IF r.state='released' THEN RAISE EXCEPTION 'ALREADY_TERMINAL'; END IF;
  IF r.state<>'started' THEN RAISE EXCEPTION 'NOT_STARTED'; END IF;
  -- Trusted worker attests a final bill or verified terminal no-charge result.
  -- Unknown/timeout is not an outcome and cannot clear the hold.
  UPDATE public.knowledge_source_month SET held_fen=held_fen-r.reserved_fen,spent_fen=spent_fen+p_actual
    WHERE user_id=p_user AND source=r.source AND month=r.month RETURNING spent_fen+held_fen INTO total;
  SELECT monthly_cap_fen INTO cap FROM public.knowledge_source_policy WHERE user_id=p_user AND source=r.source;
  IF p_actual>r.reserved_fen OR total>coalesce(cap,0) THEN
    UPDATE public.knowledge_source_policy SET frozen=true WHERE user_id=p_user AND source=r.source;
  END IF;
  UPDATE public.knowledge_source_reservation SET state='settled',actual_fen=p_actual,outcome=p_outcome,evidence=p_evidence
    WHERE user_id=p_user AND id=p_id RETURNING * INTO r;
  RETURN to_jsonb(r);
END $$;

CREATE OR REPLACE FUNCTION public.knowledge_source_budget_release(p_user uuid,p_id uuid,p_evidence text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,public AS $$
DECLARE r public.knowledge_source_reservation;
BEGIN
  IF p_user IS NULL OR p_id IS NULL OR (p_evidence IS NOT NULL AND p_evidence !~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$')
    THEN RAISE EXCEPTION 'INVALID_BUDGET' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('source-budget:'||p_user::text,0));
  SELECT * INTO r FROM public.knowledge_source_reservation WHERE user_id=p_user AND id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF r.state='released' THEN
    IF r.evidence IS DISTINCT FROM p_evidence THEN RAISE EXCEPTION 'SETTLEMENT_CONFLICT'; END IF;
    RETURN to_jsonb(r);
  END IF;
  IF r.state='settled' THEN RAISE EXCEPTION 'ALREADY_TERMINAL'; END IF;
  IF r.state='started' AND p_evidence IS NULL THEN RAISE EXCEPTION 'TERMINAL_EVIDENCE_REQUIRED'; END IF;
  IF r.state='reserved' AND p_evidence IS NOT NULL THEN RAISE EXCEPTION 'INVALID_BUDGET' USING ERRCODE='22023'; END IF;
  UPDATE public.knowledge_source_month SET held_fen=held_fen-r.reserved_fen WHERE user_id=p_user AND source=r.source AND month=r.month;
  UPDATE public.knowledge_source_reservation SET state='released',actual_fen=0,
    outcome=CASE WHEN started_at IS NULL THEN 'cancelled' ELSE 'no_charge' END,evidence=p_evidence
    WHERE user_id=p_user AND id=p_id RETURNING * INTO r;
  RETURN to_jsonb(r);
END $$;

REVOKE ALL ON FUNCTION public.knowledge_source_policies_current(uuid),
 public.knowledge_source_policy_update(uuid,text,integer,boolean,boolean,boolean,text,integer),
 public.knowledge_source_budget_reserve(uuid,uuid,text,text,text,integer),
 public.knowledge_source_budget_start(uuid,uuid), public.knowledge_source_budget_settle(uuid,uuid,bigint,text,text),
 public.knowledge_source_budget_release(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.knowledge_source_policies_current(uuid),
 public.knowledge_source_policy_update(uuid,text,integer,boolean,boolean,boolean,text,integer),
 public.knowledge_source_budget_reserve(uuid,uuid,text,text,text,integer),
 public.knowledge_source_budget_start(uuid,uuid), public.knowledge_source_budget_settle(uuid,uuid,bigint,text,text),
 public.knowledge_source_budget_release(uuid,uuid,text) TO service_role;
COMMIT;
