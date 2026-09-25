#!/usr/bin/env python3
"""Check or apply the PA hash-pinned upgrade backed by a verified private restore.
Default is read-only. --execute uses the same atomic SQL renderer/policy as rehearsal.
No credentials, row values, raw SQL errors or private backup metadata are printed.
"""
from pa_production_guard import guarded, production_run, production_popen
import argparse
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid
import select
import signal
import tempfile
from pa_migration_bundle import render_bundle, literal
from pa_release_policy import permission_guards
from pa_release_reconcile import backend_pid, classify_history

ROOT = Path(__file__).resolve().parents[1]
PROJECT = 'pmdexudremfmsanuvnze'
HELPERS = ['pa_production_guard.py', 'pa_local_postgres.py', 'pa_migration_bundle.py', 'run-pa-private-rehearsal.py', 'pa_release_policy.py', 'pa_release_reconcile.py']


def digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


def load_candidate(backup, plan_path, ca, *, execute=False):
    meta = json.loads((backup.parent / 'manifest.json').read_text())
    receipt = json.loads((backup.parent / 'restore-report.json').read_text())
    plan = json.loads(plan_path.read_bytes().decode('utf-8'))
    if meta.get('project_ref') != PROJECT or plan.get('project_ref') != PROJECT:
        raise RuntimeError('PROJECT_MISMATCH')
    if meta['sha256'] != digest(backup) or receipt.get('backup_sha256') != meta['sha256']:
        raise RuntimeError('BACKUP_HASH_MISMATCH')
    required = ['restored','snapshot_counts_match','migration_history_match','pending_manifest_match',
                'atomic_ddl_and_history_verified','full_application_definer_policy_verified','anonymous_and_authenticated_read_smoke',
                'upgrade_verified','cleanup_complete','temporary_database_dropped']
    if not all(receipt.get(key) is True for key in required):
        raise RuntimeError('RESTORE_EVIDENCE_INCOMPLETE')
    if (receipt.get('plan_sha256') != digest(plan_path) or
        receipt.get('verifier_sha256') != digest(ROOT / 'scripts/verify-pa-encrypted-backup.py') or
        receipt.get('release_executor_sha256') != digest(Path(__file__)) or
        any(receipt.get('helper_sha256', {}).get(name) != digest(ROOT / 'scripts' / name) for name in HELPERS)):
        raise RuntimeError('RESTORE_TOOL_OR_PLAN_CHANGED')
    if (meta['source'].get('sslmode') != 'verify-full' or
        meta['source'].get('ca_sha256') != digest(ca) or
        meta['source'].get('backup_tool_sha256') != digest(ROOT / 'scripts/backup-pa-encrypted.py')):
        raise RuntimeError('BACKUP_TOOL_OR_TLS_MISMATCH')
    if receipt.get('manifest_sha256') != digest(backup.parent / 'manifest.json') or receipt.get('backup_created_at') != meta['created_at']:
        raise RuntimeError('BACKUP_MANIFEST_CHANGED')
    # Bound the recovery gap. This is not an RPO=0 promise for live user writes.
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(meta['source']['snapshot_started_at'])).total_seconds()
    completed = datetime.fromisoformat(receipt['completed_at'])
    created = datetime.fromisoformat(meta['created_at'])
    if not datetime.fromisoformat(meta['source']['snapshot_started_at']) <= created <= completed <= datetime.now(timezone.utc):
        raise RuntimeError('RESTORE_TIMESTAMPS_INVALID')
    if execute and not 0 <= age <= 3600:
        raise RuntimeError('FRESH_VERIFIED_BACKUP_REQUIRED')
    versions = meta['source']['migration_versions']
    migrations = []
    for entry in plan['migrations']:
        path = (ROOT / entry['path']).resolve()
        if path.parent != ROOT / 'supabase/migrations' or path.suffix != '.sql' or digest(path) != entry['sha256']:
            raise RuntimeError('MIGRATION_HASH_OR_PATH_MISMATCH')
        migrations.append((path.name, path.read_bytes().decode('utf-8')))
    pending = sorted(path.name for path in (ROOT / 'supabase/migrations').glob('*.sql') if path.name.split('_')[0] not in versions)
    if pending != [name for name, _ in migrations] or receipt.get('migrations') != pending:
        raise RuntimeError('PENDING_MANIFEST_MISMATCH')
    before, after = permission_guards(plan)
    bundle = render_bundle(migrations, versions, before_sql=before, after_sql=after, migration_role='postgres')
    if receipt.get('bundle_sha256') != hashlib.sha256(bundle.encode()).hexdigest():
        raise RuntimeError('REHEARSED_BUNDLE_CHANGED')
    return meta, versions, migrations, bundle


@guarded(PROJECT)
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backup', type=Path, required=True)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--ca', type=Path, required=True)
    parser.add_argument('--attestation', type=Path, required=True)
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args()
    backup, plan_path, ca = [p.resolve() for p in (args.backup, args.manifest, args.ca)]
    denied = [Path.home()/p for p in ['Library/Mobile Documents','Library/CloudStorage','Dropbox','Desktop','Documents']]
    if (backup.parent == ROOT or ROOT in backup.parents or any(p==backup.parent or p in backup.parents for p in denied)
        or backup.parent.stat().st_mode & 0o077 or backup.parent.stat().st_uid != os.getuid()
        or any(p.stat().st_mode & 0o077 for p in [backup,backup.parent/'manifest.json',backup.parent/'restore-report.json'])):
        raise RuntimeError('PRIVATE_BACKUP_DIRECTORY_REQUIRED')
    meta, versions, migrations, bundle = load_candidate(backup, plan_path, ca, execute=args.execute)
    attestation = args.attestation.resolve()
    if ROOT / 'docs/deployments' not in attestation.parents:
        raise RuntimeError('ATTESTATION_PATH_INVALID')
    committed = subprocess.check_output(['git','show','HEAD:' + str(attestation.relative_to(ROOT))],cwd=ROOT,stderr=subprocess.DEVNULL)
    if committed != attestation.read_bytes():
        raise RuntimeError('ATTESTATION_NOT_COMMITTED')
    proof = json.loads(committed)
    for key, path in [('backup_sha256',backup),('manifest_sha256',backup.parent/'manifest.json'),('restore_report_sha256',backup.parent/'restore-report.json')]:
        if proof.get(key) != digest(path):
            raise RuntimeError('ATTESTATION_MISMATCH')
    if args.execute and subprocess.check_output(['git','status','--porcelain'],cwd=ROOT,text=True).strip():
        raise RuntimeError('CLEAN_CHECKOUT_REQUIRED')
    spec = importlib.util.spec_from_file_location('pa_backup', ROOT / 'scripts/backup-pa-encrypted.py')
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    env = module.connection(ca)
    run_name = 'pa-release-' + uuid.uuid4().hex
    env['PGAPPNAME'] = run_name

    def query(statement, timeout=30, *, mutating=False):
        return production_run(['psql','-X','-w','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate'],
                              input=statement if mutating else "begin read only;set local role postgres;set local statement_timeout='10s';\n" + statement + '\ncommit;', env=env,
                              capture_output=True, text=True, timeout=timeout)

    def history():
        result = query('select version from supabase_migrations.schema_migrations order by version;')
        if result.returncode:
            raise RuntimeError('REMOTE_HISTORY_UNAVAILABLE')
        return result.stdout.strip().splitlines()

    role = query("select json_build_object('role',current_user,'superuser',rolsuper,'create_role',rolcreaterole,'create_db',rolcreatedb,'bypass_rls',rolbypassrls,'database_create',has_database_privilege(current_user,current_database(),'CREATE'),'server_version_num',current_setting('server_version_num'),'session_superuser',(select rolsuper from pg_roles where rolname=session_user)) from pg_roles where rolname=current_user;")
    if role.returncode:
        raise RuntimeError('MIGRATION_ROLE_NOT_VERIFIED')
    attributes = json.loads(role.stdout)
    server_version = int(attributes.pop('server_version_num'))
    if server_version//10000 != int(meta['source']['server_version_num'])//10000:
        raise RuntimeError('REMOTE_POSTGRES_MAJOR_CHANGED')
    if attributes.pop('session_superuser') or attributes['superuser'] or attributes['role']!='postgres':
        raise RuntimeError('MIGRATION_ROLE_NOT_VERIFIED')
    if attributes != json.loads((backup.parent/'restore-report.json').read_text()).get('migration_role_attributes'):
        raise RuntimeError('REHEARSED_ROLE_ATTRIBUTES_CHANGED')

    # Prove that a marker explicitly SET in SQL is visible from a second
    # connection. A startup PGAPPNAME alone is not reliable through a pooler.
    probe_name = run_name + '-probe'
    probe = production_popen(['psql','-X','-w','-qAt','-v','ON_ERROR_STOP=1'],env=env,
                             stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
    try:
        probe.stdin.write("set statement_timeout='8s';set application_name="+literal(probe_name)+";select 'PA_RELEASE_PID:'||pg_backend_pid();select pg_sleep(5) from pg_catalog.pg_class limit 1;\n")
        probe.stdin.flush()
        if not select.select([probe.stdout],[],[],10)[0]:
            raise RuntimeError('BACKEND_VISIBILITY_NOT_VERIFIED')
        pid = backend_pid(probe.stdout.readline())
        if pid is None:
            raise RuntimeError('BACKEND_VISIBILITY_NOT_VERIFIED')
        visible = query("select exists(select 1 from pg_stat_activity where pid="+str(pid)+" and application_name="+literal(probe_name)+" and (backend_xid is not null or backend_xmin is not null));")
        if visible.returncode or visible.stdout.strip() != 't':
            raise RuntimeError('BACKEND_VISIBILITY_NOT_VERIFIED')
    finally:
        probe.kill();probe.wait(timeout=10)
        probe.stdin.close();probe.stdout.close()

    current = history()
    target = sorted(versions + [name.split('_')[0] for name, _ in migrations])
    already_applied = current == target
    if current != versions and not already_applied:
        raise RuntimeError('REMOTE_HISTORY_CHANGED')

    def postcheck():
        # Compare contents as well as versions; never accept unrelated DDL under
        # the same migration numbers. This runner stores one full SQL element.
        conditions = []
        for name, statement in migrations:
            version, suffix = name[:-4].split('_',1)
            tag = '$verify_' + hashlib.sha256(statement.encode()).hexdigest() + '$'
            conditions.append("exists(select 1 from supabase_migrations.schema_migrations where version=" + literal(version) +
                              " and name=" + literal(suffix) + " and statements=array[" + tag + statement + tag + "]::text[])")
        match = query('select ' + ' and '.join(conditions) + ';')
        if match.returncode or match.stdout.strip() != 't':
            return False
        _, guard = permission_guards(json.loads(plan_path.read_bytes().decode('utf-8')),existing_only=True)
        return query(guard).returncode == 0

    def backend_settled(pid):
        if pid is None:
            return False
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            try:
                check = query("select not exists(select 1 from pg_stat_activity where pid=" + str(pid) +
                              " and (backend_xid is not null or backend_xmin is not null));",timeout=10)
                if check.returncode == 0 and check.stdout.strip() == 't':
                    return True
            except subprocess.TimeoutExpired:
                pass
            time.sleep(1)
        return False

    prior = sorted(backup.parent.glob('release-*.json'))
    if not already_applied:
        for path in prior:
            try:
                old_outcome = json.loads(path.read_text()).get('outcome','started')
            except Exception:
                raise RuntimeError('UNRESOLVED_PRIOR_RELEASE') from None
            if old_outcome in ['started','history_diverged','committed_postcheck_failed'] or old_outcome.startswith('unknown'):
                raise RuntimeError('UNRESOLVED_PRIOR_RELEASE')
    if not args.execute and not already_applied:
        print('CHECK_PASS: backup/tool/plan evidence and remote history match; no production DDL executed')
        return
    receipt_path = backup.parent / ('release-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ') + '.json')
    receipt = {'project_ref':PROJECT, 'started_at':datetime.now(timezone.utc).isoformat(),
               'backup_sha256':meta['sha256'], 'plan_sha256':digest(plan_path),
               'executor_sha256':digest(Path(__file__)), 'bundle_sha256':hashlib.sha256(bundle.encode()).hexdigest(),
               'manifest_sha256':digest(backup.parent/'manifest.json'),
               'restore_report_sha256':digest(backup.parent/'restore-report.json'),
               'application_name':run_name, 'server_version_num':server_version,
               'reconciliation':already_applied,
               'prior_receipts':[path.name for path in prior],
               'git_commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
               'outcome':'started'}
    fd = os.open(receipt_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd,'w') as file:
        json.dump(receipt,file); file.flush(); os.fsync(file.fileno())
    try:
        instrumented = "set application_name=" + literal(run_name) + ";\n" + bundle
        result = None if already_applied else query(instrumented, timeout=180,mutating=True)
        receipt['backend_pid'] = backend_pid(result.stdout) if result else None
        receipt['psql_success'] = already_applied or result.returncode == 0
        state = re.search(r'ERROR:\s+([A-Z0-9]{5})\b', result.stderr) if result else None
        if state: receipt['sqlstate'] = state[1]
    except subprocess.TimeoutExpired as error:
        receipt['backend_pid'] = backend_pid(error.stdout)
        receipt['psql_success'] = False
        receipt['transport_timeout'] = True
    finally:
        try:
            settled = receipt.get('psql_success',False) or backend_settled(receipt.get('backend_pid'))
            receipt['backend_settled'] = settled
            if not settled:
                raise RuntimeError('BACKEND_STATE_UNKNOWN')
            observed = history()
            receipt['outcome'] = classify_history(observed,versions,target,settled=settled)
            if receipt['outcome']=='committed' and not postcheck():
                receipt['outcome']='committed_postcheck_failed'
        except Exception:
            receipt['outcome'] = 'unknown_requires_reconciliation'
        receipt['completed_at'] = datetime.now(timezone.utc).isoformat()
        fd, temporary = tempfile.mkstemp(prefix='.release-receipt-',dir=backup.parent)
        try:
            with os.fdopen(fd,'w') as file:
                json.dump(receipt,file,indent=2); file.flush(); os.fsync(file.fileno())
            os.replace(temporary,receipt_path)
        finally:
            Path(temporary).unlink(missing_ok=True)
    if receipt['outcome'] != 'committed':
        raise RuntimeError('RELEASE_' + receipt['outcome'].upper())
    print(('MIGRATIONS_RECONCILED' if already_applied else 'MIGRATIONS_COMMITTED') + ': exact history verified; application feature flags and deployment unchanged')


if __name__ == '__main__':
    def terminate(signum, _frame):
        raise SystemExit(128 + signum)
    signal.signal(signal.SIGTERM, terminate)
    try:
        main()
    except Exception as error:
        print(str(error) if isinstance(error, RuntimeError) else 'RELEASE_CHECK_FAILED:' + type(error).__name__)
        sys.exit(1)
