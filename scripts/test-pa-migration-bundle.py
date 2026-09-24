#!/usr/bin/env python3
"""Synthetic native-local PostgreSQL fault tests; never reads cloud credentials."""
import os
import subprocess
import uuid
import time
import select
from pa_release_reconcile import backend_pid, classify_history
from pa_local_postgres import assert_native_local_cluster
from pa_migration_bundle import render_bundle

connection = ['-h', '127.0.0.1', '-p', os.environ.get('PA_TEST_NATIVE_PORT','55439')]
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
env.update(PGSSLMODE='disable', PGCONNECT_TIMEOUT='3', PGPASSFILE='/dev/null')
assert_native_local_cluster(connection, env)
database = 'pa_bundle_test_' + uuid.uuid4().hex


def sql(statement, db=database, success=True, error=None):
    result = subprocess.run(['psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1',
                             *connection, '-d', db], input=statement, text=True,
                            env=env, capture_output=True, timeout=30)
    assert (result.returncode == 0) == success, 'unexpected SQL outcome'
    if error:
        assert error in result.stderr, 'unexpected SQL failure reason'
    return result.stdout.strip()


sql('create database ' + database, 'postgres')
try:
    sql("create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key, name text, statements text[]);")
    migrations = [('20260924000000_probe.sql', 'begin;\ncreate table public.synthetic_probe(id integer);\ncommit;\n')]
    sql("alter table supabase_migrations.schema_migrations add constraint injected_failure check(version <> '20260924000000')")
    sql(render_bundle(migrations, []), success=False, error='injected_failure')
    assert sql("select to_regclass('public.synthetic_probe') is null and not exists(select 1 from supabase_migrations.schema_migrations)") == 't'
    sql('alter table supabase_migrations.schema_migrations drop constraint injected_failure')
    sql(render_bundle(migrations, []))
    assert sql("select to_regclass('public.synthetic_probe') is not null and exists(select 1 from supabase_migrations.schema_migrations where version='20260924000000')") == 't'
    sql('create sequence public.synthetic_seq')
    second = [('20260924000001_probe.sql', "begin;\nselect nextval('public.synthetic_seq');\ncreate table public.second_probe(id integer);\ncommit;\n")]
    sql(render_bundle(second, []), success=False, error='MIGRATION_HISTORY_CHANGED')
    assert sql('select not is_called from public.synthetic_seq') == 't'
    assert sql("select to_regclass('public.second_probe') is null") == 't'
    sql(render_bundle(second, ['20260924000000']))
    assert sql('select count(*) from supabase_migrations.schema_migrations') == '2'
    sql("alter table supabase_migrations.schema_migrations add constraint second_file_failure check(version <> '20260924000003')")
    pair = [(f'2026092400000{n}_probe.sql', f'begin;\ncreate table public.pair_{n}(id integer);\ncommit;\n') for n in [2, 3]]
    sql(render_bundle(pair, ['20260924000000', '20260924000001']), success=False, error='second_file_failure')
    assert sql("select to_regclass('public.pair_2') is null and to_regclass('public.pair_3') is null") == 't'
    assert sql('select count(*) from supabase_migrations.schema_migrations') == '2'
    # Kill only our synthetic psql during an in-flight statement, once before
    # any DDL and once after DDL acquired a transaction ID. No cloud credentials.
    baseline = ['20260924000000', '20260924000001']
    for n, body in [(4, "select pg_sleep(2);\ncreate table public.interrupted_4(id integer);"),
                    (5, "create table public.interrupted_5(id integer);\nselect pg_sleep(2);")]:
        name = f'2026092400000{n}_probe.sql'
        rendered = render_bundle([(name, 'begin;\n'+body+'\ncommit;\n')], baseline)
        child = subprocess.Popen(['psql','-X','-w','-qAt','-v','ON_ERROR_STOP=1',*connection,'-d',database],
                                 env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
        try:
            child.stdin.write(rendered);child.stdin.close()
            assert select.select([child.stdout],[],[],5)[0], 'missing transaction marker'
            pid = backend_pid(child.stdout.readline());assert pid is not None
            # Ensure the server is in the long statement before interrupting.
            deadline = time.monotonic()+5
            while time.monotonic()<deadline:
                if sql(f"select exists(select 1 from pg_stat_activity where pid={pid} and wait_event='PgSleep')")=='t':break
                time.sleep(.05)
            else: raise AssertionError('synthetic backend did not reach sleep')
            child.kill();child.wait(timeout=5)
            deadline=time.monotonic()+12
            while time.monotonic()<deadline:
                settled=sql(f"select not exists(select 1 from pg_stat_activity where pid={pid} and (backend_xid is not null or backend_xmin is not null))")=='t'
                if settled:break
                time.sleep(.05)
            assert settled, 'synthetic backend did not settle'
            observed=sql('select version from supabase_migrations.schema_migrations order by version').splitlines()
            assert classify_history(observed,baseline,sorted(baseline+[name.split('_')[0]]),settled=settled)=='not_applied'
            assert sql(f"select to_regclass('public.interrupted_{n}') is null")=='t'
        finally:
            if child.poll() is None:child.kill();child.wait(timeout=5)
            child.stdout.close()
    print('PASS: atomic DDL/history, stale-history rejection, and interrupted backends before/after DDL roll back')
finally:
    sql('drop database ' + database + ' with (force)', 'postgres')
