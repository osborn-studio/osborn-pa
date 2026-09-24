begin;
do $$ begin
  if exists(select 1 from public.knowledge_reader_event) then raise exception 'refusing structural rollback of nonempty reader events'; end if;
end $$;
drop function public.knowledge_reader_command(uuid,uuid,uuid,text,jsonb,bigint);
drop table public.knowledge_reader_event;
commit;
