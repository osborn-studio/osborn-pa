#!/usr/bin/env python3
"""Native-local synthetic regression for full definer policy and owner RPCs."""
import json
import os
from pathlib import Path
import subprocess
import uuid
from pa_local_postgres import assert_native_local_cluster
from pa_release_policy import permission_guards

ROOT = Path(__file__).resolve().parents[1]
env = {k:v for k,v in os.environ.items() if not k.startswith('PG')}
env.update(PGSSLMODE='disable',PGPASSFILE='/dev/null',PGCONNECT_TIMEOUT='3')
connection = ['-h','127.0.0.1','-p',os.environ.get('PA_TEST_NATIVE_PORT','55439')]
assert_native_local_cluster(connection,env)
db = 'pa_policy_test_' + uuid.uuid4().hex
created_roles = []


def sql(statement, database=db, error=None):
    r = subprocess.run(['psql','-X','-w','-qAt','-v','ON_ERROR_STOP=1',*connection,'-d',database],
                       input=statement,env=env,capture_output=True,text=True,timeout=30)
    if error:
        assert r.returncode and error in r.stderr, 'expected guard failure missing'
    else:
        assert r.returncode == 0, 'synthetic SQL failed: ' + r.stderr
    return r.stdout.strip()


sql('create database ' + db,'postgres')
try:
    roles = set(sql('select rolname from pg_roles').splitlines())
    for role in ['anon','authenticated']:
        if role not in roles:
            sql('create role ' + role + ' nologin');created_roles.append(role)
    sql("""create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table public.workspace_member(workspace_id uuid,user_id uuid,role text);
    create table public.profiles(id uuid primary key,display_name text,locale text,timezone text,updated_at timestamptz,access_tier text);
    create function public.knowledge_validate_collection_event() returns trigger language plpgsql security definer as $$begin return new;end$$;
    insert into public.profiles values
      ('11111111-1111-4111-8111-111111111111','One','en','UTC',now(),'owner'),
      ('22222222-2222-4222-8222-222222222222','Two','en','UTC',now(),'member');
    insert into public.workspace_member values
      ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111','reader'),
      ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','22222222-2222-4222-8222-222222222222','writer');
    """)
    sql("""create table workspace(id uuid);create table content_item(id uuid);create table grain(id uuid);
      create policy "read member workspaces" on workspace using(true);
      create policy "read own memberships" on workspace_member using(true);
      create policy "workspace read content_item" on content_item using(true);
      create policy "workspace write content_item" on content_item for update using(true);
      create policy "workspace read grain" on grain using(true);
      create policy "workspace write grain" on grain for update using(true);""")
    sql((ROOT/'supabase/migrations/20260924150000_application_definer_acl.sql').read_text())
    own = "set role authenticated;set request.jwt.claim.sub='11111111-1111-4111-8111-111111111111';"
    assert sql(own+'select public.my_workspace_ids();') == 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    assert sql(own+'select public.my_writable_workspace_ids();') == ''
    assert sql(own+"select (public.update_own_profile('Changed','zh-CN','UTC')).id;") == '11111111-1111-4111-8111-111111111111'
    assert sql("select display_name='Two' and access_tier='member' from profiles where id='22222222-2222-4222-8222-222222222222'") == 't'
    assert sql("select access_tier='owner' from profiles where id='11111111-1111-4111-8111-111111111111'") == 't'
    sql('set role anon;select public.my_workspace_ids();',error='permission denied')
    sql("set role authenticated;select public.update_own_profile('No identity');",error='authentication required')
    plan=json.loads((ROOT/'docs/deployments/2026-09-24-p0-p1-pending-migrations.json').read_text())
    before,after=permission_guards(plan)
    sql('begin;'+before+after+'rollback;')
    # An existing function re-grant is rejected even though its definition is unchanged.
    sql('begin;'+before+'grant execute on function public.knowledge_validate_collection_event() to authenticated;'+after+'commit;',error='APPLICATION_DEFINER_EXECUTE_EXPOSED')
    sql('begin;'+before+'grant execute on function public.update_own_profile(text,text,text) to anon;'+after+'commit;',error='APPLICATION_DEFINER_EXECUTE_EXPOSED')
    sql('begin;'+before+'create view public.unsafe_view as select id from public.profiles;grant select on public.unsafe_view to authenticated;'+after+'commit;',error='NEW_RELATION_SECURITY_MISSING')
    assert sql("select to_regclass('public.unsafe_view') is null") == 't'
    # Dependency checks include tables and views outside the application schemas.
    sql('create schema external_fixture;create table external_fixture.policy_probe(id uuid);alter table external_fixture.policy_probe enable row level security;')
    sql('begin;'+before+'create policy exposed on external_fixture.policy_probe to public using(id in(select public.my_workspace_ids()));'+after+'commit;',error='RLS_FUNCTION_CALLER_DENIED')
    sql('begin;'+before+'create view external_fixture.view_probe as select public.my_workspace_ids();grant select on external_fixture.view_probe to anon;'+after+'commit;',error='VIEW_FUNCTION_CALLER_DENIED')
    sql('begin;'+before+'create policy exposed on public.workspace to public using(id in(select public.my_workspace_ids()));'+after+'commit;',error='RLS_FUNCTION_CALLER_DENIED')
    print('PASS: owner RPC isolation, denied anonymous/null-identity access, ACL-only regression, unsafe-view rollback')
finally:
    sql('drop database '+db+' with (force)','postgres')
    for role in created_roles:
        sql('drop role '+role,'postgres')
