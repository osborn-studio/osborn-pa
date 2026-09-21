-- Stop commands without destroying status, baseline fingerprints or replay evidence.
begin;
revoke all on function public.knowledge_legacy_reader_status(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
revoke all on public.knowledge_legacy_reader_receipt from public,anon,authenticated,service_role;
commit;
