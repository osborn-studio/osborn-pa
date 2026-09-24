#!/usr/bin/env python3
"""macOS: ephemeral AES-256 image contains the entire restore cluster and its WAL.
Image key exists only in this process. No changes to existing Postgres clusters.
"""
import argparse
import os
from pathlib import Path
import plistlib
import secrets
import signal
import subprocess
import tempfile
import sys

ROOT = Path(__file__).resolve().parents[1]
PG = Path('/opt/homebrew/opt/postgresql@17/bin')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backup', type=Path, required=True)
    parser.add_argument('--identity', type=Path, required=True)
    parser.add_argument('--migrations', type=Path, required=True)
    parser.add_argument('--postgres-role', type=Path, required=True)
    args = parser.parse_args()
    folder = Path(tempfile.mkdtemp(prefix='pa-private-volume-'))
    image = folder / 'restore.sparseimage'
    mount = folder / 'mount'; mount.mkdir()
    key = secrets.token_urlsafe(48) + '\n'
    password = secrets.token_urlsafe(48)
    attached = started = False
    outcome = 1

    def run(command, **options):
        result = subprocess.run(command, capture_output=True, timeout=120, **options)
        if result.returncode:
            raise RuntimeError('ENCRYPTED_REHEARSAL_SETUP_FAILED')
        return result

    try:
        run(['hdiutil', 'create', '-size', '2g', '-type', 'SPARSE', '-fs', 'APFS', '-volname',
             'PA-Private-Rehearsal', '-encryption', 'AES-256', '-stdinpass', str(image)], input=key.encode())
        proof = plistlib.loads(run(['hdiutil', 'isencrypted', '-plist', str(image)]).stdout)
        if proof.get('encrypted') is not True:
            raise RuntimeError('ENCRYPTED_IMAGE_NOT_VERIFIED')
        attached = True  # cleanup even if attach times out after mounting
        run(['hdiutil', 'attach', '-nobrowse', '-mountpoint', str(mount), '-stdinpass', str(image)], input=key.encode())
        attached = True
        (mount / 'tmp').mkdir(mode=0o700)
        password_file = mount / 'init-password'; password_file.write_text(password); password_file.chmod(0o600)
        data = mount / 'pgdata'
        run([str(PG / 'initdb'), '-D', str(data), '--auth-local=peer', '--auth-host=scram-sha-256', '--pwfile', str(password_file)])
        password_file.unlink()
        with (data / 'postgresql.conf').open('a') as file:
            file.write("\nlisten_addresses='127.0.0.1'\nport=55440\narchive_mode=off\nlogging_collector=off\nlog_statement='none'\nlog_min_error_statement='panic'\nlog_error_verbosity='terse'\n")
        started = True  # cleanup even if pg_ctl times out after starting
        run([str(PG / 'pg_ctl'), '-D', str(data), '-l', str(mount / 'postgres.log'), '-w', 'start'])
        started = True
        env = {**os.environ, 'PATH': str(PG) + os.pathsep + os.environ['PATH'], 'PGHOST': '127.0.0.1', 'PGPORT': '55440', 'PA_RESTORE_DB_PASSWORD': password, 'TMPDIR': str(mount / 'tmp')}
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/verify-pa-encrypted-backup.py'),
                                 '--backup', str(args.backup), '--identity', str(args.identity),
                                 '--migrations', str(args.migrations), '--postgres-role', str(args.postgres_role),
                                 '--encrypted-image', str(image)], env=env)
        outcome = result.returncode
    finally:
        for signum in [signal.SIGTERM, signal.SIGINT, signal.SIGHUP]:
            signal.signal(signum, signal.SIG_IGN)
        started = started or (mount / 'pgdata' / 'postmaster.pid').exists()
        attached = attached or os.path.ismount(mount)
        # Cleanup attempts are independent: a stop failure must not skip detach.
        stopped = not started
        if started:
            try:
                run([str(PG / 'pg_ctl'), '-D', str(mount / 'pgdata'), '-m', 'immediate', '-w', 'stop'])
                stopped = True
            except Exception:
                outcome = 1
        detached = not attached
        if attached:
            for force in [[], ['-force']]:
                try:
                    run(['hdiutil', 'detach', *force, str(mount)])
                    detached = True
                    break
                except Exception:
                    pass
        if detached:
            try:
                image.unlink(missing_ok=True)
                mount.rmdir(); folder.rmdir()
            except Exception:
                print('ENCRYPTED_REHEARSAL_FILES_CLEANUP_INCOMPLETE', flush=True)
                outcome = 1
        if not stopped or not detached:
            print('ENCRYPTED_REHEARSAL_CLEANUP_INCOMPLETE: inspect local cluster/mount before proceeding', flush=True)
            outcome = 1
    if outcome:
        raise SystemExit(outcome)
    print('PASS: encrypted temporary cluster stopped and image removed; no existing cluster changed')


if __name__ == '__main__':
    def terminate(signum, _frame):
        raise SystemExit(128 + signum)
    signal.signal(signal.SIGTERM, terminate)
    main()
