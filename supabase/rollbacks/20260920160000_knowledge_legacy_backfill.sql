begin;
set local lock_timeout='5s';
lock table public.knowledge_legacy_import in access exclusive mode;
do $$ begin
  if exists(select 1 from public.knowledge_legacy_import) then
    raise exception 'refusing nonempty legacy import rollback; preserve imported history';
  end if;
end $$;
drop function public.knowledge_legacy_import_apply(uuid,uuid,text,text,bigint);
drop function public.knowledge_legacy_import_plan(uuid,uuid,integer);
drop table public.knowledge_legacy_import;
commit;
