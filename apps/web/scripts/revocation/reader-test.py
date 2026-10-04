"""Real session_user scoped reader tests against the harness-owned socket."""
import subprocess,sys,json
args=[sys.argv[1],'-X','-qAt','-h',sys.argv[2],'-p','55439','-d','postgres','-v','ON_ERROR_STOP=1']
def sql(statement,user=None):
 return subprocess.run(args+(['-U',user] if user else [])+['-c',statement],capture_output=True,text=True,timeout=10)
def ok(statement,user=None):
 r=sql(statement,user)
 if r.returncode: raise RuntimeError('SQL unexpectedly failed: '+r.stderr[-300:])
 return r.stdout.strip()
def denied(statement,user,code):
 r=sql(statement,user)
 if r.returncode==0 or code not in r.stderr: raise RuntimeError('expected rejection '+code)
# Only this disposable harness hardens shared PUBLIC defaults. Never apply this
# indiscriminately to an existing Supabase database: inventory its callers first.
ok("revoke execute on all functions in schema public,auth from public; alter default privileges revoke execute on functions from public; revoke temporary on database postgres from public")
ok("create or replace function auth.uid() returns uuid language sql as $$ select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$; revoke execute on function auth.uid() from public")
u='11111111-1111-4111-8111-111111111111'
ok("create role synthetic_feed_reader login; create role synthetic_unbound_reader login; grant usage on schema pa_revocation_candidate to synthetic_feed_reader,synthetic_unbound_reader; grant execute on function pa_revocation_candidate.read_page(bigint,integer) to synthetic_feed_reader,synthetic_unbound_reader")
ok(f"insert into pa_revocation_candidate.reader_identity select oid,rolname,'{u}',null from pg_roles where rolname='synthetic_feed_reader'")
# Enumerate effective access, including PUBLIC and inherited privileges.
exposure=ok("""select 'routine:'||p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
and has_function_privilege('synthetic_feed_reader',p.oid,'EXECUTE')
and p.oid<>'pa_revocation_candidate.read_page(bigint,integer)'::regprocedure
union all select 'relation:'||c.oid::regclass::text from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
and c.relkind in ('r','p','v','m','f') and has_table_privilege('synthetic_feed_reader',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
union all select 'sequence:'||c.oid::regclass::text from pg_class c join pg_namespace n on n.oid=c.relnamespace
where c.relkind='S' and n.nspname not in ('pg_catalog','information_schema')
and case when c.relkind='S' then has_sequence_privilege('synthetic_feed_reader',c.oid,'SELECT,UPDATE,USAGE') else false end
union all select 'schema:'||nspname from pg_namespace where has_schema_privilege('synthetic_feed_reader',oid,'CREATE')""")
if exposure: raise RuntimeError('unexpected reader privileges: '+exposure)
if ok("select has_database_privilege('synthetic_feed_reader','postgres','CREATE,TEMP')")!='f':raise RuntimeError('unexpected database privilege')
if ok("select rolsuper or rolcanlogin or rolinherit or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication from pg_roles where rolname='pa_revocation_reader_owner'")!='f':raise RuntimeError('unsafe definer attributes')
if ok("select pg_get_userbyid(proowner) from pg_proc where oid='pa_revocation_candidate.read_page(bigint,integer)'::regprocedure")!='pa_revocation_reader_owner':raise RuntimeError('wrong definer')
denied("set request.jwt.claims='{\"sub\":\"11111111-1111-4111-8111-111111111111\"}'; select public.pa_reader_context('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222')",'synthetic_feed_reader','permission denied')
p=json.loads(ok('select pa_revocation_candidate.read_page(0)','synthetic_feed_reader'))
if p['owner_scope']!={'user_id':u,'workspace_id':None} or p['latest_seq']!='2':raise RuntimeError('wrong scope or page')
denied('select * from pa_revocation_candidate.snapshot','synthetic_feed_reader','permission denied')
denied('select * from pa_revocation_candidate.reader_identity','synthetic_feed_reader','permission denied')
denied(f"select pa_revocation_candidate.page('{u}',null,0)",'synthetic_feed_reader','permission denied')
denied('select pa_revocation_candidate.read_page(0)','synthetic_unbound_reader','revocation_scope_denied')
denied('begin isolation level repeatable read; select pa_revocation_candidate.read_page(0)','synthetic_feed_reader','unsupported_revocation_isolation')
denied('select pa_revocation_candidate.read_page(-1)','synthetic_feed_reader','invalid_revocation_cursor')
# The trust root is a definer with a fixed path and no role-membership backdoor.
if ok("select prosecdef and proconfig @> array['search_path=pg_catalog, pg_temp'] from pg_proc where oid='pa_revocation_candidate.read_page(bigint,integer)'::regprocedure")!='t':raise RuntimeError('unsafe wrapper configuration')
if ok("select count(*) from pg_auth_members where roleid='pa_revocation_reader_owner'::regrole or member in ('pa_revocation_reader_owner'::regrole,'synthetic_feed_reader'::regrole)")!='0':raise RuntimeError('unexpected role membership')
for role in ['anon','authenticated','service_role']:
 denied(f'set role {role}; select pa_revocation_candidate.read_page(0)',None,'permission denied')
 denied(f'set role {role}; select * from pa_revocation_candidate.reader_identity',None,'permission denied')
# A second real login binds a non-null workspace from a separate synthetic fixture.
expected=json.loads(ok("select json_build_object('user_id',user_id,'workspace_id',workspace_id) from pa_revocation_candidate.feed where workspace_id is not null"))
ok("create role synthetic_workspace_reader login; grant usage on schema pa_revocation_candidate to synthetic_workspace_reader; grant execute on function pa_revocation_candidate.read_page(bigint,integer) to synthetic_workspace_reader; insert into pa_revocation_candidate.reader_identity select r.oid,r.rolname,f.user_id,f.workspace_id from pg_roles r cross join pa_revocation_candidate.feed f where r.rolname='synthetic_workspace_reader' and f.workspace_id is not null")
workspace_page=json.loads(ok('select pa_revocation_candidate.read_page(0)','synthetic_workspace_reader'))
if workspace_page['owner_scope']!=expected or workspace_page['latest_seq']!='1':raise RuntimeError('wrong workspace feed')
if {e['revocation_id'] for e in workspace_page['events']} & {e['revocation_id'] for e in p['events']}:raise RuntimeError('cross-scope events')
# SET ROLE does not change the authenticated identity used by the definer wrapper.
ok('grant synthetic_feed_reader to synthetic_unbound_reader')
denied('set role synthetic_feed_reader; select pa_revocation_candidate.read_page(0)','synthetic_unbound_reader','revocation_scope_denied')
ok('revoke synthetic_feed_reader from synthetic_unbound_reader')
# Recreating the same role name must not inherit an old OID-bound registration.
ok('drop owned by synthetic_feed_reader; drop role synthetic_feed_reader; create role synthetic_feed_reader login; grant usage on schema pa_revocation_candidate to synthetic_feed_reader; grant execute on function pa_revocation_candidate.read_page(bigint,integer) to synthetic_feed_reader')
denied('select pa_revocation_candidate.read_page(0)','synthetic_feed_reader','revocation_scope_denied')
print('PASS: scoped authenticated reader, denied tables/helper, SET ROLE and recreated-role isolation.')
