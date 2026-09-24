-- Structural rollback only for an empty installation. After real captures,
-- disable feature flags and roll application versions back while keeping data.
begin;
do $$ begin
  if exists(select 1 from public.knowledge_content_revision) or exists(select 1 from public.knowledge_capture_receipt)
    or exists(select 1 from public.knowledge_value_feedback) or exists(select 1 from public.knowledge_reader_state)
    or exists(select 1 from public.knowledge_job) or exists(select 1 from public.knowledge_identity_alias)
    or exists(select 1 from public.knowledge_read_policy) or exists(select 1 from public.knowledge_capture_account)
  then raise exception 'refusing structural rollback of nonempty knowledge foundation'; end if;
end $$;
alter table public.content_item drop constraint if exists content_item_current_revision_fk;
drop table public.knowledge_job,public.knowledge_read_policy,public.knowledge_rule_score,public.knowledge_value_feedback,
  public.knowledge_reader_state,public.knowledge_collection_event,public.knowledge_capture_receipt,
  public.knowledge_content_revision,public.knowledge_identity_alias,public.knowledge_capture_account;
drop function public.knowledge_revision_immutable();
alter table public.content_item drop column identity_version,drop column identity_state,drop column current_revision_id,drop column row_version,drop column removed_at;
drop index public.uq_content_item_user_id;
commit;
