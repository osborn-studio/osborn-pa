begin;
-- Structural rollback would discard scoring provenance or invalidate live work.
-- Stop workers first; no destructive data cleanup is performed by this file.
lock table public.knowledge_job,public.knowledge_rule_score in access exclusive mode;
do $$ begin
  if exists(select 1 from public.knowledge_rule_score where result_snapshot is not null)
    or exists(select 1 from public.knowledge_job where kind='score' and
      (state='leased' or score_completed_token is not null or score_result_id is not null))
  then raise exception 'refusing structural rollback of nonempty score worker state'; end if;
end $$;
drop function public.knowledge_score_job_complete(uuid,uuid,jsonb);
drop function public.knowledge_score_job_fail(uuid,uuid,text);
drop function public.knowledge_score_job_renew(uuid,uuid,integer);
drop function public.knowledge_score_job_input(uuid,uuid);
drop function public.knowledge_score_job_lock(uuid,uuid,boolean);
drop function public.knowledge_score_jobs_claim(integer,integer);
drop index public.idx_knowledge_score_job_due;
alter table public.knowledge_job drop column score_result_id,drop column score_completed_until,drop column score_completed_token;
alter table public.knowledge_rule_score drop column result_snapshot;
commit;
