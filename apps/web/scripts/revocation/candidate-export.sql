-- Candidate internal export join; invoker permissions only, no public endpoint.
-- The caller must sign this reference together with the exact expected policy and
-- grant in the same candidate payload. This is version identity, not authorization.
create function pa_revocation_candidate.export_reference(
 u uuid,ws uuid,src uuid,g uuid,expected_policy jsonb,expected_grant jsonb
) returns jsonb language sql volatile security invoker set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('protocol_version','pa-grant-reference/v1','feed_id',f.feed_id,
 'owner_scope',jsonb_build_object('user_id',f.user_id,'workspace_id',f.workspace_id),
 'source_id',s.source_id,'grant_id',s.grant_id,'grant_version',s.version,
 'revocation_seq_at_export',f.head::text,'observed_at',to_char(s.observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 from pa_revocation_candidate.snapshot s
 join pa_revocation_candidate.feed f on f.scope_key=s.scope_key
 join public.pa_bridge_grant current_grant on current_grant.user_id=s.user_id and current_grant.grant_id=s.grant_id and current_grant.source_id=s.source_id
 join public.content_item c on c.user_id=s.user_id and c.canonical_id=s.source_id
 where s.user_id=u and s.source_id=src and s.grant_id=g and not s.revoked
 and f.user_id=u and f.workspace_id is not distinct from ws
 and c.workspace_id is not distinct from ws and c.bridge_withdrawn_at is null
 and expected_grant->>'grant_id'=g::text
 and not exists(select 1 from pa_revocation_candidate.snapshot prior where prior.user_id=s.user_id and prior.grant_id=s.grant_id and prior.version=s.version-1 and prior.policy<>s.policy and prior.grant_body=s.grant_body)
 and s.policy=expected_policy and s.grant_body=expected_grant
 and current_grant.policy=s.policy and current_grant.processing_grant=s.grant_body
 and exists(select 1 from public.pa_bridge_scope scope where scope.scope_key=f.scope_key and scope.user_id=u and scope.workspace_id is not distinct from ws and scope.revoked_at is null)
 and s.version=(select max(v.version) from pa_revocation_candidate.snapshot v where v.user_id=u and v.grant_id=g)
$$;
revoke all on function pa_revocation_candidate.export_reference(uuid,uuid,uuid,uuid,jsonb,jsonb) from public;
