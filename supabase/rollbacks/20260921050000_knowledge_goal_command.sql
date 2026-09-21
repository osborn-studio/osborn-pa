-- Containment only. Preserve goals, decisions, receipts and original provenance.
-- Do not restore the unsafe actionize create_goal branch.
begin;
update public.knowledge_capture_account set goal_command_enabled=false;
revoke all on function public.knowledge_goal_preflight(uuid,uuid,uuid),
  public.knowledge_goal_confirm(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
commit;
