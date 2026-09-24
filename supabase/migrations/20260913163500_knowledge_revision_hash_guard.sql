-- Metadata-only queues trust the frozen revision hash. Enforce that trust at
-- insertion too, rather than relying exclusively on the scoring worker.
begin;
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='public.knowledge_content_revision'::regclass and conname='knowledge_revision_body_hash_matches') then
    alter table public.knowledge_content_revision add constraint knowledge_revision_body_hash_matches
      check(body_hash=encode(sha256(convert_to(body_text,'UTF8')),'hex')) not valid;
  end if;
end $$;
-- Fail closed on unexpected older rows; never rewrite original content/hashes.
alter table public.knowledge_content_revision validate constraint knowledge_revision_body_hash_matches;
commit;
