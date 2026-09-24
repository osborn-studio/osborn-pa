-- SAFE rollback: first turn KNOWLEDGE_SOURCE_SETTINGS off and stop workers.
-- Refuses any nonempty policy/ledger, including disabled configs and settled bills.
-- For nonempty production data retain tables/RPCs and roll back application only;
-- reconcile held/unknown charges and archive/audit under a separate reviewed plan.
-- Never force-drop financial history or release unknown charges to make this pass.
BEGIN;
LOCK TABLE public.knowledge_source_policy,public.knowledge_source_month,public.knowledge_source_reservation IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.knowledge_source_policy) OR EXISTS(SELECT 1 FROM public.knowledge_source_month)
    OR EXISTS(SELECT 1 FROM public.knowledge_source_reservation) THEN RAISE EXCEPTION 'source budgets nonempty: rollback refused'; END IF;
END $$;
DROP FUNCTION public.knowledge_source_budget_release(uuid,uuid,text);
DROP FUNCTION public.knowledge_source_budget_settle(uuid,uuid,bigint,text,text);
DROP FUNCTION public.knowledge_source_budget_start(uuid,uuid);
DROP FUNCTION public.knowledge_source_budget_reserve(uuid,uuid,text,text,text,integer);
DROP FUNCTION public.knowledge_source_policy_update(uuid,text,integer,boolean,boolean,boolean,text,integer);
DROP FUNCTION public.knowledge_source_policies_current(uuid);
DROP TABLE public.knowledge_source_reservation;
DROP TABLE public.knowledge_source_month;
DROP TABLE public.knowledge_source_policy;
COMMIT;
