#!/usr/bin/env python3
"""Native-local synthetic regression for full definer policy and owner RPCs."""
import json
from concurrent.futures import ThreadPoolExecutor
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
    roles=set(sql('select rolname from pg_roles').splitlines())
    for role in ['anon','authenticated','service_role']:
        if role not in roles:
            sql('create role '+role+' nologin');created_roles.append(role)
    sql("create schema auth;create table auth.users(id uuid primary key);create table public.saved_urls(id uuid primary key,user_id uuid references auth.users(id));")
    user,other,saved,event=[str(uuid.uuid4()) for _ in range(4)]
    sql(f"insert into auth.users values('{user}'),('{other}');insert into saved_urls values('{saved}','{user}');")
    sql((ROOT/'supabase/migrations/20260925150000_article_personal_notes.sql').read_text())
    def call(command=None,actor=user,error=None):
        payload='null' if command is None else "'"+json.dumps(command).replace("'","''")+"'::jsonb"
        result=sql(f"set role service_role;select public.article_personal_access('{actor}','{saved}',{payload});",error=error)
        return json.loads(result) if not error else None
    assert call()['revision']==0
    command={'event_id':event,'expected_revision':0,'keywords':['synthetic'],'note':'synthetic note','judgment':'verify'}
    assert call(command)['revision']==1
    assert call(command)['revision']==1
    assert call()['note']=='synthetic note'
    call(command,actor=other,error='NOT_FOUND')
    call({**command,'note':'different'},error='IDEMPOTENCY_CONFLICT')
    call({**command,'event_id':str(uuid.uuid4())},error='VERSION_CONFLICT')
    for change in [{'keywords':['x','x']},{'keywords':[' ']},{'note':None},{'judgment':None},{'expected_revision':-1}]:
        call({**command,**change},error='INVALID_COMMAND')
    for role in ['anon','authenticated']:
        sql(f"set role {role};select public.article_personal_access('{user}','{saved}');",error='permission denied')
    sql('set role service_role;select * from article_personal_private.note;',error='permission denied')
    assert sql("select relrowsecurity from pg_class where oid='article_personal_private.note'::regclass")=='t'
    cleared={**command,'event_id':str(uuid.uuid4()),'expected_revision':1,'note':'','keywords':[],'judgment':'unrated'}
    assert call(cleared)['revision']==2
    assert 'synthetic note' not in sql('select row_to_json(n) from article_personal_private.note n')
    call(command,error='VERSION_CONFLICT')
    # Real simultaneous commands must serialize on the source and reject one CAS.
    def compete(_):
        c={**cleared,'event_id':str(uuid.uuid4()),'expected_revision':2,'note':'concurrent synthetic'}
        payload=json.dumps(c).replace("'","''")
        return subprocess.run(['psql','-X','-w','-qAt','-v','ON_ERROR_STOP=1',*connection,'-d',db],input=f"set role service_role;select public.article_personal_access('{user}','{saved}','{payload}'::jsonb);",env=env,capture_output=True,text=True,timeout=10)
    with ThreadPoolExecutor(max_workers=2) as pool: outcomes=list(pool.map(compete,range(2)))
    assert sorted(r.returncode==0 for r in outcomes)==[False,True]
    assert any('VERSION_CONFLICT' in r.stderr for r in outcomes)
    # GET must not retain a source row lock that blocks dependent FK inserts.
    sql('create table dependent(saved_id uuid references saved_urls(id));')
    holder=subprocess.Popen(['psql','-X','-w','-qAt',*connection,'-d',db],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,env=env)
    holder.stdin.write(f"begin;select public.article_personal_access('{user}','{saved}');select pg_sleep(2);rollback;\n");holder.stdin.flush()
    holder.stdout.readline()
    sql(f"set lock_timeout='200ms';select 1 from saved_urls where id='{saved}' for update nowait;")
    sql(f"set lock_timeout='200ms';insert into dependent values('{saved}');")
    holder.stdin.close();holder.wait(timeout=5);holder.stdout.close();holder.stderr.close()
    sql('drop table dependent;')
    sql(f"update saved_urls set user_id='{other}' where id='{saved}'")
    assert sql('select count(*) from article_personal_private.note')=='0'
    call(error='NOT_FOUND')
    sql(f"update saved_urls set user_id='{user}' where id='{saved}'")
    call(command)
    sql(f"delete from saved_urls where id='{saved}'")
    assert sql('select count(*) from article_personal_private.note')=='0'
    call(error='NOT_FOUND')
    print('PASS: private notes ownership, ACL/RLS, persistence, replay, CAS, clearing and source deletion')
finally:
    sql('drop database '+db+' with (force)','postgres')
    for role in created_roles:sql('drop role '+role,'postgres')
