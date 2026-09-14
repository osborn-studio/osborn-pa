-- Disable metadata-only reading queues before rolling this guard back.
begin;
alter table public.knowledge_content_revision drop constraint if exists knowledge_revision_body_hash_matches;
commit;
