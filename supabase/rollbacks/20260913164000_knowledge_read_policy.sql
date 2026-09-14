begin;
-- Preserve audit facts: rollback is only safe before any policy has been saved.
do $$ begin
  if exists(select 1 from public.knowledge_read_policy_event)
    or exists(select 1 from public.knowledge_read_policy) then
    raise exception 'Refusing rollback of nonempty knowledge read policy audit data';
  end if;
end $$;
drop function if exists public.knowledge_read_candidates(uuid,jsonb,integer,timestamptz,uuid);
drop function if exists public.knowledge_read_policy_activate(uuid,uuid,bigint,jsonb);
drop function if exists public.knowledge_read_policy_current(uuid);
drop trigger if exists knowledge_read_policy_immutable on public.knowledge_read_policy;
drop trigger if exists knowledge_read_policy_event_immutable on public.knowledge_read_policy_event;
drop function if exists public.knowledge_read_policy_immutable();
drop function if exists public.knowledge_read_policy_event_immutable();
drop index if exists public.idx_knowledge_read_candidates_order;
drop table if exists public.knowledge_read_policy_event;
-- knowledge_read_policy belongs to the foundation migration; retain it.
commit;
