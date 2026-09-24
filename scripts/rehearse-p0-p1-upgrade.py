#!/usr/bin/env python3
"""Rehearse a reviewed schema snapshot in a disposable LOCAL database only.

This executes trusted SQL as the local test administrator. It is not a sandbox
for arbitrary SQL. The manifest pins both snapshot and migration file hashes.
No production connection, credentials, data backup or deployment is performed.
"""
import argparse
import hashlib
import json
import os
import signal
from pathlib import Path
import subprocess
import uuid
from pa_local_postgres import assert_native_local_cluster

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MANIFEST = ROOT / 'docs/deployments/2026-09-24-p0-p1-pending-migrations.json'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--schema', type=Path, required=True)
    parser.add_argument('--manifest', type=Path, default=DEFAULT_MANIFEST)
    args = parser.parse_args()
    if os.environ.get('PGHOST', '127.0.0.1') != '127.0.0.1' or os.environ.get('PGPORT', '55439') != '55439':
        parser.error('LOCAL_ONLY: requires 127.0.0.1:55439')
    manifest = json.loads(args.manifest.read_text())
    schema = args.schema.read_bytes()
    if hashlib.sha256(schema).hexdigest() != manifest['schema_sha256']:
        parser.error('SNAPSHOT_HASH_MISMATCH')
    migrations = []
    for item in manifest['migrations']:
        path = (ROOT / item['path']).resolve()
        if path.parent != ROOT / 'supabase/migrations' or path.suffix != '.sql':
            parser.error('MIGRATION_PATH_DENIED')
        content = path.read_bytes()
        if hashlib.sha256(content).hexdigest() != item['sha256']:
            parser.error('MIGRATION_HASH_MISMATCH: ' + path.name)
        migrations.append((path.name, content.decode()))
    database = 'pa_upgrade_' + uuid.uuid4().hex
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    env.update(PGCONNECT_TIMEOUT='3', PGPASSFILE='/tmp/' + database + '.none', PGSSLMODE='disable')
    user_args = ['-U', os.environ['PGUSER']] if os.environ.get('PGUSER') else []

    def sql(statement, db=database):
        result = subprocess.run(
            ['psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate',
             '-h', '127.0.0.1', '-p', '55439', *user_args, '-d', db],
            input=statement, env=env, text=True, capture_output=True, timeout=180)
        if result.returncode:
            # Do not echo SQL, paths, values or provider errors into reports.
            raise RuntimeError('LOCAL_SQL_FAILED (check required extensions/roles or migration compatibility)')

    assert_native_local_cluster(['-h', '127.0.0.1', '-p', '55439', *user_args], env)
    created = False
    stage = 'bootstrap'
    try:
        sql('create database ' + database, 'postgres')
        created = True
        sql("""create schema auth;
            create table auth.users(id uuid primary key,email text);
            create function auth.uid() returns uuid language sql as $$select null::uuid$$;
            create extension vector; create extension pgcrypto;
            create extension if not exists "uuid-ossp";""")
        stage = 'schema'
        # initdb already creates public. Leave the exported definitions intact.
        sql(schema.decode().replace('CREATE SCHEMA public;', ''))
        print('PASS: reviewed public schema snapshot (no user data)', flush=True)
        for name, statement in migrations:
            stage = name
            sql(statement)
            print('PASS: ' + name, flush=True)
        print('PASS: all reviewed migrations; not production-data/ACL acceptance', flush=True)
    except Exception as error:
        print('FAIL: ' + stage + ' (' + type(error).__name__ + ')', flush=True)
        raise SystemExit(1) from None
    finally:
        if created:
            sql('drop database ' + database, 'postgres')


if __name__ == '__main__':
    def terminate(signum, _frame):
        raise SystemExit(128 + signum)
    signal.signal(signal.SIGTERM, terminate)
    main()
