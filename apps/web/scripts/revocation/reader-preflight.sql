-- Read-only current privilege inventory. Run with psql -X -qAt -v reader_role=NAME -f ...
-- Reports catalog metadata only; does not grant, revoke, connect, or activate anything.
\set ON_ERROR_STOP on
begin read only;
set local search_path=pg_catalog;
set local statement_timeout='5s';
with targets as (
 select oid,rolname,rolsuper,rolcanlogin,rolinherit,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication,
 rolname=:'reader_role' as is_reader
 from pg_roles where rolname in (:'reader_role','pa_revocation_reader_owner')
), violations as (
 select 'missing_or_ambiguous_roles'::text as code where (select count(*) from targets)<>2
 union all select 'unsafe_role_attributes' from targets where rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication
 or (is_reader and not rolcanlogin) or (not is_reader and (rolcanlogin or rolinherit))
 union all select 'role_membership' from pg_auth_members where member in (select oid from targets) or roleid in (select oid from targets)
 union all select 'database_create_or_temp' from targets t where has_database_privilege(t.oid,current_database(),'CREATE,TEMP')
 union all select 'schema_create' from targets t cross join pg_namespace n where has_schema_privilege(t.oid,n.oid,'CREATE')
 union all select 'unexpected_routine_execute' from targets t cross join pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
 and has_function_privilege(t.oid,p.oid,'EXECUTE')
 and p.oid<>to_regprocedure('pa_revocation_candidate.read_page(bigint,integer)')
 and (t.is_reader or p.oid<>to_regprocedure('pa_revocation_candidate.page(uuid,uuid,bigint,integer)'))
 union all select 'unexpected_relation_access' from targets t cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
 and c.relkind in ('r','p','v','m','f') and (
 has_any_column_privilege(t.oid,c.oid,'INSERT,UPDATE,REFERENCES') or has_table_privilege(t.oid,c.oid,'DELETE,TRUNCATE,TRIGGER') or
 (has_any_column_privilege(t.oid,c.oid,'SELECT') and (t.is_reader or c.oid not in (
 to_regclass('pa_revocation_candidate.reader_identity'),to_regclass('pa_revocation_candidate.feed'),to_regclass('pa_revocation_candidate.event')))))
 union all select 'unexpected_sequence_access' from targets t cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname not in ('pg_catalog','information_schema') and case when c.relkind='S' then has_sequence_privilege(t.oid,c.oid,'SELECT,UPDATE,USAGE') else false end
 union all select 'wrapper_metadata_mismatch' where not exists (
 select 1 from pg_proc p join pg_roles r on r.oid=p.proowner where p.oid=to_regprocedure('pa_revocation_candidate.read_page(bigint,integer)')
 and r.rolname='pa_revocation_reader_owner' and p.prosecdef and p.proconfig = array['search_path=pg_catalog, pg_temp'])
 union all select 'unsafe_page_definer' from pg_proc where oid=to_regprocedure('pa_revocation_candidate.page(uuid,uuid,bigint,integer)') and prosecdef
 union all select 'explicit_system_acl' from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(p.proacl) a
 where n.nspname in ('pg_catalog','information_schema') and (a.grantee in (select oid from targets) or p.proowner in (select oid from targets))
 union all select 'explicit_system_acl' from pg_class c join pg_namespace n on n.oid=c.relnamespace cross join lateral aclexplode(c.relacl) a
 where n.nspname in ('pg_catalog','information_schema') and (a.grantee in (select oid from targets) or c.relowner in (select oid from targets))
 union all select 'explicit_system_acl' from pg_attribute c join pg_class r on r.oid=c.attrelid join pg_namespace n on n.oid=r.relnamespace cross join lateral aclexplode(c.attacl) a
 where n.nspname in ('pg_catalog','information_schema') and a.grantee in (select oid from targets)
 union all select 'system_object_ownership' from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('pg_catalog','information_schema') and c.relowner in (select oid from targets)
 union all select 'system_object_ownership' from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('pg_catalog','information_schema') and p.proowner in (select oid from targets)
 union all select 'large_object_access' from pg_largeobject_metadata l where l.lomowner in (select oid from targets) or exists(select 1 from aclexplode(l.lomacl) a where a.grantee=0 or a.grantee in (select oid from targets))
 union all select 'large_object_compatibility' where current_setting('lo_compat_privileges')='on'
 union all select 'missing_reader_registration' where not exists (
 select 1 from pa_revocation_candidate.reader_identity m join targets t on t.oid=m.login_role_oid and t.rolname=m.login_role_name where t.is_reader)
 union all select 'missing_required_access' from targets t where
 not has_schema_privilege(t.oid,'pa_revocation_candidate','USAGE') or
 not has_function_privilege(t.oid,'pa_revocation_candidate.read_page(bigint,integer)','EXECUTE') or
 (not t.is_reader and (not has_function_privilege(t.oid,'pa_revocation_candidate.page(uuid,uuid,bigint,integer)','EXECUTE')
 or not has_table_privilege(t.oid,'pa_revocation_candidate.feed','SELECT')
 or not has_table_privilege(t.oid,'pa_revocation_candidate.event','SELECT')
 or not has_table_privilege(t.oid,'pa_revocation_candidate.reader_identity','SELECT')))
)
select jsonb_build_object('current_inventory_ok',not exists(select 1 from violations),
 'production_ready',false,'function_logic_verified',false,'system_public_acl_verified',false,'database_scope','current_database_only','violations',coalesce((select jsonb_agg(distinct code order by code) from violations),'[]'::jsonb));
rollback;
