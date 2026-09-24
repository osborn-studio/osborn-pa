#!/usr/bin/env python3
"""Restore a PA age archive into a temporary local DB, then rehearse pinned migrations.
Private data stays in that local DB, which is dropped after success or failure.
No cloud writes. Requires local PostgreSQL 17+ and vector/pgcrypto/uuid-ossp.
"""
import argparse
import hashlib
import json
import os
import signal
import re
from pathlib import Path
import subprocess
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pa_local_postgres import assert_native_local_cluster
from pa_migration_bundle import render_bundle

ROOT = Path(__file__).resolve().parents[1]


def private_path_guard(directory, identity):
    sync_roots = [Path.home() / p for p in ['Library/Mobile Documents','Library/CloudStorage','Dropbox','Desktop','Documents']]
    for path in [directory, identity]:
        if path == ROOT or ROOT in path.parents or any(root == path or root in path.parents for root in sync_roots):
            raise RuntimeError('PRIVATE_PATH_REQUIRED')
    if directory.stat().st_mode & 0o077 or identity.stat().st_mode & 0o077:
        raise RuntimeError('PRIVATE_FILE_MODE_REQUIRED')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backup', type=Path, required=True)
    parser.add_argument('--identity', type=Path, required=True)
    parser.add_argument('--migrations', type=Path, required=True)
    parser.add_argument('--postgres-role', type=Path, required=True)
    parser.add_argument('--encrypted-image', type=Path, required=True)
    args = parser.parse_args()
    if os.environ.get('PGHOST', '127.0.0.1') != '127.0.0.1' or os.environ.get('PGPORT', '55440') != '55440':
        parser.error('LOCAL_ONLY')
    backup = args.backup.resolve()
    private_path_guard(backup.parent, args.identity.resolve())
    metadata = json.loads((backup.parent / 'manifest.json').read_text())
    if metadata['project_ref'] != 'pmdexudremfmsanuvnze':
        parser.error('PROJECT_MISMATCH')
    with backup.open('rb') as file:
        if hashlib.file_digest(file, 'sha256').hexdigest() != metadata['sha256']:
            parser.error('BACKUP_HASH_MISMATCH')
    plan = json.loads(args.migrations.read_text())
    migrations = []
    for entry in plan['migrations']:
        path = (ROOT / entry['path']).resolve()
        if path.parent != ROOT / 'supabase/migrations':
            parser.error('MIGRATION_PATH_DENIED')
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != entry['sha256']:
            parser.error('MIGRATION_HASH_MISMATCH')
        migrations.append((path.name, data.decode()))
    database = 'pa_private_restore_' + uuid.uuid4().hex
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    env.update(PGCONNECT_TIMEOUT='3', PGPASSFILE='/tmp/' + database + '.none', PGSSLMODE='disable')
    user = ['-U', os.environ['PGUSER']] if os.environ.get('PGUSER') else []
    env['PGPASSWORD'] = os.environ.get('PA_RESTORE_DB_PASSWORD', '')
    connection = ['-h', '127.0.0.1', '-p', '55440', *user]

    def sql(statement, db=database):
        r = subprocess.run(['psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1',
                            '-v', 'VERBOSITY=sqlstate', *connection, '-d', db],
                           input=statement, env=env, capture_output=True, text=True, timeout=180)
        if r.returncode:
            state = re.search(r'ERROR:\s+([A-Z0-9]{5})\b', r.stderr)
            raise RuntimeError('LOCAL_SQL_FAILED:' + (state[1] if state else 'unknown'))
        return r.stdout.strip()

    def restore(arguments, capture=False):
        with tempfile.TemporaryFile() as errors, tempfile.TemporaryFile() as output:
            decrypt = subprocess.Popen(['age', '-d', '-i', str(args.identity), str(backup)], stdout=subprocess.PIPE, stderr=errors)
            receiver = subprocess.Popen(['pg_restore', *arguments], stdin=subprocess.PIPE,
                                        stdout=output if capture else subprocess.DEVNULL, stderr=errors, env=env)
            failures = []

            def pump():
                consumer_open = True
                try:
                    while chunk := decrypt.stdout.read(65536):
                        if consumer_open:
                            try:
                                receiver.stdin.write(chunk)
                            except BrokenPipeError:
                                # --list can finish before the archive ends. Still
                                # consume age to EOF so authentication is verified.
                                consumer_open = False
                except Exception:
                    failures.append(True)
                finally:
                    try:
                        receiver.stdin.close()
                    except BrokenPipeError:
                        pass
                    decrypt.stdout.close()

            worker = threading.Thread(target=pump, daemon=True)
            worker.start()
            try:
                receiver.wait(timeout=600)
                worker.join(timeout=30)
                if worker.is_alive():
                    raise TimeoutError('DECRYPT_TIMEOUT')
                decrypted = decrypt.wait(timeout=30)
            except BaseException:
                receiver.kill(); decrypt.kill(); receiver.wait(); decrypt.wait(); worker.join(timeout=5)
                raise
            if receiver.returncode or decrypted or failures:
                # Keep diagnostics private, never return row values to the agent/model.
                # Raw pg_restore errors can contain COPY row values. Do not
                # copy them outside the encrypted temporary volume.
                raise RuntimeError('RESTORE_FAILED')
            output.seek(0)
            return output.read() if capture else None

    major = assert_native_local_cluster(connection, env, args.encrypted_image.resolve())
    if major != int(metadata['source']['server_version_num']) // 10000:
        parser.error('POSTGRES_MAJOR_MISMATCH')
    created_roles = []
    created = False
    stage = 'archive_integrity'
    report = {'backup_sha256': metadata['sha256'], 'started_at': datetime.now(timezone.utc).isoformat(),
              'verifier_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
              'helper_sha256': {name: hashlib.sha256((ROOT / 'scripts' / name).read_bytes()).hexdigest() for name in ['pa_local_postgres.py', 'pa_migration_bundle.py', 'run-pa-private-rehearsal.py']},
              'plan_sha256': hashlib.sha256(args.migrations.read_bytes()).hexdigest(), 'verifier_emits_no_row_values': True, 'restored': False, 'migrations': [],
              'limitations': metadata['exclusions'], 'temporary_database_dropped': False}
    try:
        toc = restore(['--list'], capture=True).decode()
        # Preserve preinstalled vector in public; initdb already created this schema.
        toc = '\n'.join(line for line in toc.splitlines() if ' SCHEMA - public ' not in line) + '\n'
        # Role names only, without login, passwords, superuser or membership.
        existing = set(sql('select rolname from pg_roles', 'postgres').splitlines())
        for role in metadata.get('source', {}).get('role_names', []):
            if role not in existing:
                quoted = '"' + role.replace('"', '""') + '"'
                sql('create role ' + quoted + ' nologin', 'postgres')
                created_roles.append(quoted)
        attributes = json.loads(args.postgres_role.read_text())
        if attributes['role'] != 'postgres' or attributes['superuser']:
            raise RuntimeError('MIGRATION_ROLE_NOT_SUPPORTED')
        if '"postgres"' not in created_roles:
            raise RuntimeError('MIGRATION_ROLE_MUST_BE_DISPOSABLE')
        flags = ' '.join(yes if attributes[key] else no for key, yes, no in [
            ('create_role','CREATEROLE','NOCREATEROLE'),('create_db','CREATEDB','NOCREATEDB'),('bypass_rls','BYPASSRLS','NOBYPASSRLS')])
        sql('alter role postgres NOSUPERUSER NOLOGIN ' + flags, 'postgres')
        sql('create database ' + database + ' owner postgres', 'postgres'); created = True
        sql('revoke connect on database ' + database + ' from public')
        sql('create extension vector;create extension pgcrypto;create extension "uuid-ossp";')
        stage = 'restore'
        with tempfile.NamedTemporaryFile(mode='w', prefix='pa-restore-toc-', delete=True) as listing:
            listing.write(toc); listing.flush()
            restore(['--single-transaction', '--exit-on-error',
                     '--use-list', listing.name, *connection, '-d', database])
        stage = 'snapshot_count_verification'
        for table in metadata['source']['row_counts']:
            qualified = '.'.join('"' + table[key].replace('"', '""') + '"' for key in ['schema', 'table'])
            if int(sql('select count(*) from ' + qualified)) != table['rows']:
                raise RuntimeError('RESTORED_COUNT_MISMATCH')
        versions = sql('select version from supabase_migrations.schema_migrations order by version').splitlines()
        if versions != metadata['source']['migration_versions']:
            raise RuntimeError('MIGRATION_HISTORY_MISMATCH')
        pending = sorted(path.name.split('_')[0] for path in (ROOT / 'supabase/migrations').glob('*.sql') if path.name.split('_')[0] not in versions)
        planned = [name.split('_')[0] for name, _ in migrations]
        if pending != planned:
            raise RuntimeError('PENDING_MANIFEST_MISMATCH')
        report['snapshot_counts_match'] = True
        report['migration_history_match'] = True
        report['pending_manifest_match'] = True
        report['restored'] = True
        print('PASS: encrypted application backup restored to isolated local database', flush=True)
        # Conservative Supabase defaults: make insufficient REVOKEs fail here.
        sql('alter default privileges for role postgres grant all on functions to anon,authenticated,service_role;alter default privileges for role postgres grant all on tables to anon,authenticated,service_role;')
        before_functions = json.loads(sql("select coalesce(json_object_agg(p.oid::text,md5(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'')||p.proowner::text)),'{}') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.prokind in ('f','p') and n.nspname not in ('pg_catalog','information_schema')"))
        before_views = set(sql("select oid from pg_class where relkind in ('v','m')").splitlines())
        before_tables = set(sql("select oid from pg_class where relkind in ('r','p')").splitlines())
        stage = 'atomic_migration_bundle'
        sql('set role postgres;\n' + render_bundle(migrations, versions))
        if sql('select version from supabase_migrations.schema_migrations order by version').splitlines() != sorted(versions + planned):
            raise RuntimeError('MIGRATION_LEDGER_MISMATCH')
        report['atomic_ddl_and_history_verified'] = True
        for name, _statement in migrations:
            report['migrations'].append(name)
            print('PASS: ' + name, flush=True)
        stage = 'acl_verification'
        functions = json.loads(sql("select coalesce(json_agg(json_build_object('oid',p.oid::text,'signature',p.oid::regprocedure::text,'hash',md5(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,'')||p.proowner::text),'allowed',not has_function_privilege('anon',p.oid,'EXECUTE') and not has_function_privilege('authenticated',p.oid,'EXECUTE') and not exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE'))),'[]') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.prokind in ('f','p') and p.prosecdef and n.nspname not in ('pg_catalog','information_schema')"))
        exposed = [function['signature'] for function in functions if before_functions.get(function['oid']) != function['hash'] and not function['allowed']]
        if exposed:
            report['exposed_function_signatures'] = exposed
            print('Exposed function signatures (schema metadata only): ' + ', '.join(exposed), flush=True)
            raise RuntimeError('PRIVATE_DEFINER_EXECUTE_EXPOSED')
        tables = json.loads(sql("select coalesce(json_agg(json_build_object('oid',c.oid::text,'rls',c.relrowsecurity)),'[]') from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('r','p') and n.nspname not in ('pg_catalog','information_schema')"))
        if any(table['oid'] not in before_tables and not table['rls'] for table in tables):
            raise RuntimeError('NEW_TABLE_RLS_MISSING')
        views = json.loads(sql("select coalesce(json_agg(json_build_object('oid',c.oid::text,'unsafe',(has_table_privilege('anon',c.oid,'SELECT') or has_table_privilege('authenticated',c.oid,'SELECT')) and not coalesce(c.reloptions @> array['security_invoker=true'],false))),'[]') from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('v','m') and n.nspname not in ('pg_catalog','information_schema')"))
        if any(view['oid'] not in before_views and view['unsafe'] for view in views):
            raise RuntimeError('NEW_VIEW_BYPASSES_RLS')
        report['existing_exposed_definer_count'] = sum(not function['allowed'] for function in functions)
        report['production_release_approved'] = False
        report['acl_scope'] = 'new or changed definition, owner or ACL; not full existing-database security acceptance'
        report['private_rpc_acl_check'] = True
        report['migration_role_superuser'] = False
        report['conservative_default_grants_checked'] = True
        report['upgrade_verified'] = True
    except Exception as error:
        report['failure_stage'] = stage
        code = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        print('FAIL: ' + stage + ' (' + code + '); private diagnostic stays local', flush=True)
    finally:
        cleanup_failed = False
        if created:
            try:
                sql('drop database ' + database + ' with (force)', 'postgres')
                report['temporary_database_dropped'] = True
            except Exception:
                cleanup_failed = True
                print('CLEANUP_FAILED: local private database ' + database + ' still requires removal', flush=True)
        for role in reversed(created_roles):
            try:
                sql('drop role ' + role, 'postgres')
            except Exception:
                cleanup_failed = True
        report['cleanup_complete'] = not cleanup_failed
        report['completed_at'] = datetime.now(timezone.utc).isoformat()
        fd = os.open(backup.parent / 'restore-report.json', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as file:
            json.dump(report, file, indent=2); file.write('\n')
    if not report.get('upgrade_verified') or not report.get('cleanup_complete'):
        raise SystemExit(1)
    print('PASS: restore + upgrade rehearsal; private temporary database removed', flush=True)


if __name__ == '__main__':
    def terminate(signum, _frame):
        raise SystemExit(128 + signum)
    signal.signal(signal.SIGTERM, terminate)
    main()
