-- Structural rollback only. Stop extraction workers first. Never deletes
-- published revisions, score jobs, receipts or capture rows: once any trusted
-- extraction output exists this file refuses, and the data must be retained.
begin;
set local lock_timeout = '5s';
lock table public.knowledge_job,public.knowledge_content_revision in access exclusive mode;
do $$ begin
  if exists(select 1 from public.knowledge_content_revision where extractor_version like 'public-web-extractor-v%')
    or exists(select 1 from public.knowledge_job where kind='extract' and (state='leased'
      or extract_completed_token is not null or extract_completed_until is not null
      or extract_published_revision_id is not null or extract_result is not null))
    or exists(select 1 from public.knowledge_job where kind='score' and payload ? 'extract_job_id')
  then raise exception 'refusing structural rollback of nonempty extraction worker state'; end if;
end $$;
drop function public.knowledge_extract_job_complete(uuid,uuid,jsonb);
drop function public.knowledge_extract_job_fail(uuid,uuid,text);
drop function public.knowledge_extract_job_renew(uuid,uuid,integer);
drop function public.knowledge_extract_job_input(uuid,uuid);
drop function public.knowledge_extract_job_lock(uuid,uuid,boolean,boolean);
drop function public.knowledge_extract_jobs_claim(integer,integer);
drop index public.idx_knowledge_extract_job_due;
alter table public.knowledge_job drop column extract_result,drop column extract_published_revision_id,
  drop column extract_completed_until,drop column extract_completed_token,drop column extract_input_row_version,drop column extract_deadline;
commit;
