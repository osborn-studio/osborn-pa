-- Structural rollback only. Never delete captures or compatibility rows.
begin;
-- Fence active captures before locking their dependent tables.
lock table public.knowledge_capture_account,public.content_item,public.knowledge_capture_receipt,public.articles_queue,
  public.knowledge_content_revision,public.knowledge_job in access exclusive mode;
do $$ begin
  if exists(select 1 from public.knowledge_capture_receipt)
    or exists(select 1 from public.articles_queue where canonical_item_id is not null or canonical_revision_id is not null
      or canonical_row_version is not null or available_after is not null)
    or exists(select 1 from public.content_item where canonical_path is not null)
    -- A retained complete item can have candidates/jobs without a new queue.
    -- Clearing receipts/projection metadata does not make those safe to forget.
    or exists(select 1 from public.knowledge_content_revision where extractor_version='capture-unverified-v1')
    or exists(select 1 from public.knowledge_job where payload ? 'receipt_id' and payload ? 'capture_epoch')
  then raise exception 'refusing structural rollback of nonempty capture foundation'; end if;
end $$;
drop function public.knowledge_capture(uuid,jsonb,text);
alter table public.articles_queue drop constraint capture_queue_metadata_check,drop constraint capture_queue_revision_fk,drop constraint capture_queue_item_fk;
drop index public.uq_capture_queue_item_version;
alter table public.articles_queue drop column canonical_item_id,drop column canonical_revision_id,drop column canonical_row_version,drop column available_after;
alter table public.content_item drop column canonical_path;
commit;
