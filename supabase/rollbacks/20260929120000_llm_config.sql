BEGIN;
DROP FUNCTION IF EXISTS public.llm_config_current(), public.llm_config_save(uuid,bigint,jsonb,text,jsonb), public.llm_config_history(integer),
  public.llm_usage_record(jsonb), public.llm_usage_summary(integer), public.llm_test_reserve(uuid), public.llm_usage_retention();
DROP SCHEMA IF EXISTS llm_private CASCADE;
COMMIT;
