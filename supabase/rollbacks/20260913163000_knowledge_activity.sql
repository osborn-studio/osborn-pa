begin;
drop trigger knowledge_validate_collection_event on public.knowledge_collection_event;
drop function public.knowledge_validate_collection_event();
drop function public.knowledge_activity(uuid,date,date);
drop function public.knowledge_collected_on(uuid,date,integer,uuid);
commit;
