begin;
create schema if not exists pa_materializer_private;
revoke all on schema pa_materializer_private from public,anon,authenticated,service_role;
create table if not exists pa_materializer_private.device_grant (
 token_hash text primary key check(token_hash ~ '^[0-9a-f]{64}$'),
 user_id uuid not null references auth.users(id) on delete cascade,
 device_id uuid not null,
 capture_epoch bigint not null check(capture_epoch>=0),
 not_before timestamptz not null,
 expires_at timestamptz not null,
 revoked_at timestamptz,
 check(expires_at>not_before and expires_at<=not_before+interval '24 hours')
);
alter table pa_materializer_private.device_grant enable row level security;
revoke all on pa_materializer_private.device_grant from public,anon,authenticated,service_role;

-- Only a database operator can enroll a grant. The service role can consume,
-- never mint/extend/unrevoke it. Holding SHARE serializes against revocation.
create or replace function public.knowledge_materialization_device_access(p_token_hash text,p_operation text,p_params jsonb)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare g pa_materializer_private.device_grant; keys text[]; expected text[];
begin
 select * into g from pa_materializer_private.device_grant where token_hash=p_token_hash for share;
 if not found or g.revoked_at is not null or g.not_before>clock_timestamp() or g.expires_at<=clock_timestamp() then
  raise exception 'MATERIALIZATION_GRANT_INACTIVE' using errcode='42501';
 end if;
 if jsonb_typeof(p_params) is distinct from 'object' then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
 select array_agg(k order by k) into keys from jsonb_object_keys(p_params) k;
 case p_operation
 when 'list' then expected:=array['p_after','p_epoch','p_limit','p_user'];
 when 'snapshot' then expected:=array['p_epoch','p_item','p_user'];
 when 'ack' then expected:=array['p_device','p_document_hash','p_epoch','p_item','p_snapshot_token','p_user'];
 else raise exception 'MATERIALIZATION_INPUT_INVALID'; end case;
 if keys is distinct from expected then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
 if (p_params->>'p_user')::uuid is distinct from g.user_id or (p_params->>'p_epoch')::bigint is distinct from g.capture_epoch
   or (p_operation='ack' and (p_params->>'p_device')::uuid is distinct from g.device_id) then
  raise exception 'MATERIALIZATION_SCOPE_MISMATCH' using errcode='42501';
 end if;
 case p_operation
 when 'list' then
  if jsonb_typeof(p_params->'p_limit') is distinct from 'number' or (p_params->>'p_limit')::integer not between 1 and 25 then raise exception 'MATERIALIZATION_INPUT_INVALID'; end if;
  return public.knowledge_materialization_list(g.user_id,g.capture_epoch,(p_params->>'p_after')::uuid,(p_params->>'p_limit')::integer);
 when 'snapshot' then
  return public.knowledge_materialization_snapshot(g.user_id,g.capture_epoch,(p_params->>'p_item')::uuid);
 when 'ack' then
  return public.knowledge_materialization_ack(g.user_id,g.capture_epoch,g.device_id,(p_params->>'p_item')::uuid,p_params->>'p_snapshot_token',p_params->>'p_document_hash');
 end case;
end $$;
revoke all on function public.knowledge_materialization_device_access(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.knowledge_materialization_device_access(text,text,jsonb) to service_role;
commit;
