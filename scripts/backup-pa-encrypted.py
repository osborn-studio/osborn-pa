#!/usr/bin/env python3
"""Explicitly authorized PA application backup: remote read -> age, no plaintext file.

Covers public, auth and application *_private schemas. Not Storage object bytes,
cluster role definitions. Ownership and ACLs are retained in the archive. Private output must stay outside the repository.
"""
from pa_production_guard import guarded, production_run, production_popen
import argparse
import hashlib
import json
import os
import signal
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
from datetime import datetime, timezone

PROJECT = 'pmdexudremfmsanuvnze'
ROOT = Path(__file__).resolve().parents[1]


def connection(ca):
    result = production_run(['supabase', 'db', 'dump', '--linked', '--schema', 'public', '--dry-run'],
                            capture_output=True, text=True, timeout=60, cwd=ROOT)
    if result.returncode:
        raise RuntimeError('CONNECTION_PREPARATION_FAILED')
    parameters = {key: shlex.split(value)[0] for key, value in
                  re.findall(r'^export (PG\w+)=(.*)$', result.stdout, re.M)}
    if PROJECT not in parameters.get('PGUSER', '') and PROJECT not in parameters.get('PGHOST', ''):
        raise RuntimeError('PROJECT_MISMATCH')
    if parameters.get('PGPORT', '5432') != '5432':
        raise RuntimeError('SESSION_MODE_CONNECTION_REQUIRED')
    env = {key: value for key, value in os.environ.items() if not key.startswith('PG')}
    env.update(parameters, PGCONNECT_TIMEOUT='10', PGSSLMODE='verify-full', PGSSLROOTCERT=str(ca))
    return env


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--destination', type=Path, required=True)
    parser.add_argument('--ca', type=Path, required=True, help='Trusted Supabase CA certificate for verify-full')
    parser.add_argument('--recipient', required=True, help='Public age recipient; backup never reads a private key')
    args = parser.parse_args()
    destination = args.destination.resolve()
    sync_roots = [Path.home() / 'Library/Mobile Documents', Path.home() / 'Library/CloudStorage', Path.home() / 'Dropbox', Path.home() / 'Desktop', Path.home() / 'Documents']
    if destination == ROOT or ROOT in destination.parents or any(root == destination or root in destination.parents for root in sync_roots):
        parser.error('PRIVATE_PATH_REQUIRED')
    destination.mkdir(mode=0o700, parents=True, exist_ok=True)
    if destination.stat().st_mode & 0o077:
        parser.error('DESTINATION_MUST_BE_PRIVATE')
    output = destination / 'application.dump.age'
    manifest = destination / 'manifest.json'
    if output.exists() or manifest.exists():
        parser.error('DESTINATION_ALREADY_USED')
    recipient = args.recipient
    if not re.fullmatch(r'age1[0-9a-z]{58}', recipient):
        parser.error('INVALID_AGE_RECIPIENT')
    if not args.ca.is_file():
        parser.error('CA_CERTIFICATE_REQUIRED')
    return backup(destination, output, manifest, recipient, args.ca.resolve())


@guarded(PROJECT)
def backup(destination, output, manifest, recipient, ca):
    env = connection(ca)
    # One exported snapshot binds table counts, migration history and the dump.
    # Metadata is private and never printed. Keep the exporting session alive.
    snapshot_error = tempfile.TemporaryFile()
    session = production_popen(['psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'],
                               env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=snapshot_error, text=True)

    def ask(query):
        session.stdin.write(query + ';\n'); session.stdin.flush()
        line = session.stdout.readline()
        if not line:
            raise RuntimeError('SNAPSHOT_QUERY_FAILED')
        return line.strip()

    try:
        snapshot_started_at = datetime.now(timezone.utc).isoformat()
        snapshot = ask("set role postgres;begin isolation level repeatable read read only;set local statement_timeout='30s';set local idle_in_transaction_session_timeout='15min';select pg_export_snapshot()")
        if not re.fullmatch(r'[0-9A-Fa-f-]+', snapshot):
            raise RuntimeError('SNAPSHOT_INVALID')
        schemas = json.loads(ask("select json_agg(nspname order by nspname) from pg_namespace where nspname in ('public','auth','supabase_migrations') or right(nspname,8)='_private'"))
        if not {'public', 'auth', 'supabase_migrations'} <= set(schemas) or not all(re.fullmatch('[a-z_]+', name) for name in schemas):
            raise RuntimeError('SCHEMA_INVENTORY_INVALID')
        listed = ','.join("'" + name + "'" for name in schemas)
        tables = json.loads(ask("select coalesce(json_agg(json_build_object('schema',n.nspname,'table',c.relname) order by n.nspname,c.relname),'[]') from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('r','p') and n.nspname in (" + listed + ")"))
        row_counts = []
        for table in tables:
            qualified = '.'.join('"' + table[key].replace('"', '""') + '"' for key in ['schema', 'table'])
            row_counts.append({**table, 'rows': int(ask('select count(*) from ' + qualified))})
        source_metadata = json.loads(ask("select json_build_object('server_version_num',current_setting('server_version_num'),'migration_versions',(select json_agg(version order by version) from supabase_migrations.schema_migrations),'role_names',(select json_agg(rolname order by rolname) from pg_roles where rolname not like 'pg_%'),'extensions',(select json_agg(json_build_object('name',e.extname,'version',e.extversion,'schema',n.nspname)) from pg_extension e join pg_namespace n on n.oid=e.extnamespace))"))
        source_metadata['snapshot_started_at'] = snapshot_started_at
        source_metadata['row_counts'] = row_counts
        source_metadata['dump_version'] = subprocess.check_output(['pg_dump', '--version'], text=True).strip()
        source_metadata['sslmode'] = env['PGSSLMODE']
        source_metadata['ca_sha256'] = hashlib.sha256(Path(env['PGSSLROOTCERT']).read_bytes()).hexdigest()
        source_metadata['backup_tool_sha256'] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
        source_metadata['git_commit'] = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
        return write_backup(destination, output, manifest, recipient, env, schemas, snapshot, source_metadata)
    finally:
        session.stdin.close()
        try:
            session.wait(timeout=10)
        except subprocess.TimeoutExpired:
            session.kill(); session.wait()
        session.stdout.close(); snapshot_error.close()


def write_backup(destination, output, manifest, recipient, env, schemas, snapshot, source_metadata):
    command = ['pg_dump', '--role=postgres', '--format=custom', '--snapshot=' + snapshot,
               '--lock-wait-timeout=10s', *['--schema=' + name for name in schemas]]
    # Error streams can contain sensitive SQL details. Keep them in private
    # anonymous temporary files and only emit stable failure codes.
    with tempfile.TemporaryFile() as dump_error, tempfile.TemporaryFile() as age_error:
        fd, temporary = tempfile.mkstemp(prefix='.encrypted-', dir=destination)
        try:
            with os.fdopen(fd, 'wb') as encrypted:
                dump = production_popen(command, env=env, stdout=subprocess.PIPE, stderr=dump_error)
                encrypt = production_popen(['age', '-r', recipient], stdin=dump.stdout, stdout=encrypted, stderr=age_error)
                dump.stdout.close()
                try:
                    encryption_code = encrypt.wait(timeout=600)
                    dump_code = dump.wait(timeout=30)
                except BaseException:
                    encrypt.kill(); dump.kill(); encrypt.wait(); dump.wait()
                    raise
                if dump_code or encryption_code:
                    raise RuntimeError('ENCRYPTED_BACKUP_FAILED')
                encrypted.flush(); os.fsync(encrypted.fileno())
            os.link(temporary, output)  # atomic, fails if another writer won
        finally:
            Path(temporary).unlink(missing_ok=True)
    with output.open('rb') as file:
        checksum = hashlib.file_digest(file, 'sha256').hexdigest()
    metadata = {'project_ref': PROJECT, 'created_at': datetime.now(timezone.utc).isoformat(),
                'schemas': schemas, 'format': 'pg_dump custom encrypted with age',
                'bytes': output.stat().st_size, 'sha256': checksum, 'recipient': recipient, 'source': source_metadata,
                'exclusions': ['Storage metadata/object bytes', 'cluster role definitions', 'non-application managed schemas'],
                'restore_receipt_required': True}
    fd = os.open(manifest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as file:
        json.dump(metadata, file, indent=2); file.write('\n')
    print('Encrypted application backup complete; restore verification still required.')


if __name__ == '__main__':
    def terminate(signum, _frame):
        raise SystemExit(128 + signum)
    signal.signal(signal.SIGTERM, terminate)
    try:
        main()
    except Exception as error:
        if isinstance(error, RuntimeError):
            print(str(error))
        print('BACKUP_FAILED: no production changes; do not treat a partial backup as valid.')
        raise SystemExit(1) from None
