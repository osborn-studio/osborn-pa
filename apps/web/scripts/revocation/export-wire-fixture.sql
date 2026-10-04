-- Disposable harness fixture only: generated synthetic identities, never user data.
\set ON_ERROR_STOP on
set timezone='UTC';
select gen_random_uuid() as u,gen_random_uuid() as src,gen_random_uuid() as g,gen_random_uuid() as policy_id \gset
select jsonb_build_object('policy_id',:'policy_id','version','1.0','owner_scope',jsonb_build_object('user_id',:'u','workspace_id',null),'classification','public','external_processing','deny','allowed_processors','[]'::jsonb,'redistribution','allowed','basis_ref','fixture:pa-alpha-wire','approved_by',:'u','approved_at',to_char((clock_timestamp()-interval '1 second') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'valid_until',to_char((clock_timestamp()+interval '1 day') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) as rights \gset
select jsonb_build_object('grant_id',:'g','scope',jsonb_build_object('user_id',:'u','workspace_id',null),'input_selector',jsonb_build_object('source_ids',jsonb_build_array(:'src'),'domains','[]'::jsonb),'purpose','alpha_research_import','recipient_system','alpha-local','valid_until',to_char((clock_timestamp()+interval '1 day') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'basis_ref','fixture:pa-alpha-wire','confirmed_by',:'u','confirmed_at',to_char((clock_timestamp()-interval '1 second') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) as grant_body \gset
begin;
insert into auth.users values(:'u');
insert into public.content_item(id,user_id,canonical_id) values(gen_random_uuid(),:'u',:'src');
insert into public.pa_bridge_scope(scope_key,user_id) values(:'u'||':personal',:'u');
insert into public.pa_bridge_grant values(:'u',:'g',:'src',:'rights'::jsonb,:'grant_body'::jsonb);
commit;
select pa_revocation_candidate.export_reference(:'u',null,:'src',:'g',:'rights'::jsonb,:'grant_body'::jsonb) as reference \gset
select pa_revocation_candidate.page(:'u',null,0) as before_page \gset
update public.content_item set bridge_withdrawn_at=clock_timestamp() where user_id=:'u' and canonical_id=:'src';
select jsonb_build_object('feed_id',f.feed_id,'source_id',s.source_id,'grant_id',s.grant_id,'grant_version',s.version,'owner_scope',jsonb_build_object('user_id',f.user_id,'workspace_id',f.workspace_id)) as authority from pa_revocation_candidate.snapshot s join pa_revocation_candidate.feed f on f.scope_key=s.scope_key where s.user_id=:'u' and s.source_id=:'src' order by s.version desc limit 1 \gset
select jsonb_build_object('authority',:'authority'::jsonb,'reference',:'reference'::jsonb,'rights',:'rights'::jsonb,'grant',:'grant_body'::jsonb,'before_page',:'before_page'::jsonb,'after_page',pa_revocation_candidate.page(:'u',null,0));
