#!/usr/bin/env python3
"""Synthetic guard regressions: failures must precede database/management calls."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from pa_migration_bundle import render_bundle

ROOT = Path(__file__).resolve().parents[1]


class BackupGuardTests(unittest.TestCase):
    def run_tool(self, name, arguments, env=None):
        if name == 'verify-pa-encrypted-backup.py':
            arguments = [*arguments, '--postgres-role', '/missing', '--encrypted-image', '/missing']
        return subprocess.run([sys.executable, str(ROOT / 'scripts' / name), *map(str, arguments)],
                              cwd=ROOT, capture_output=True, text=True, timeout=10,
                              env={**os.environ, **(env or {})})

    def test_backup_rejects_repository_destination(self):
        r = self.run_tool('backup-pa-encrypted.py', ['--destination', ROOT / 'private-backup', '--recipient', 'invalid', '--ca', '/missing'])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('PRIVATE_PATH_REQUIRED', r.stderr)
        self.assertFalse((ROOT / 'private-backup').exists())

    def test_backup_rejects_public_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory).chmod(0o755)
            r = self.run_tool('backup-pa-encrypted.py', ['--destination', directory, '--recipient', 'invalid', '--ca', '/missing'])
            self.assertIn('DESTINATION_MUST_BE_PRIVATE', r.stderr)

    def test_backup_never_overwrites_existing_archive(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / 'application.dump.age'; archive.write_bytes(b'synthetic-existing')
            r = self.run_tool('backup-pa-encrypted.py', ['--destination', directory, '--recipient', 'invalid', '--ca', '/missing'])
            self.assertIn('DESTINATION_ALREADY_USED', r.stderr)
            self.assertEqual(archive.read_bytes(), b'synthetic-existing')

    def test_schema_hash_mismatch_fails_before_local_database(self):
        with tempfile.TemporaryDirectory() as directory:
            schema = Path(directory) / 'schema.sql'; schema.write_text('select 1;')
            manifest = Path(directory) / 'manifest.json'; manifest.write_text(json.dumps({'schema_sha256': '0' * 64, 'migrations': []}))
            r = self.run_tool('rehearse-p0-p1-upgrade.py', ['--schema', schema, '--manifest', manifest])
            self.assertIn('SNAPSHOT_HASH_MISMATCH', r.stderr)

    def test_forwarded_remote_host_is_rejected_before_archive_read(self):
        r = self.run_tool('verify-pa-encrypted-backup.py', ['--backup', '/missing', '--identity', '/missing', '--migrations', '/missing'], {'PGHOST': 'remote.invalid'})
        self.assertIn('LOCAL_ONLY', r.stderr)

    def test_corrupt_archive_fails_before_decryption_or_database(self):
        with tempfile.TemporaryDirectory() as directory:
            backup = Path(directory) / 'application.dump.age'; backup.write_bytes(b'synthetic-corrupt')
            (Path(directory) / 'manifest.json').write_text(json.dumps({'project_ref': 'pmdexudremfmsanuvnze', 'sha256': hashlib.sha256(b'original').hexdigest()}))
            identity = Path(directory) / 'identity'; identity.write_text('synthetic'); identity.chmod(0o600)
            r = self.run_tool('verify-pa-encrypted-backup.py', ['--backup', backup, '--identity', identity, '--migrations', '/missing'], {'PGPORT': '55440', 'PGHOST': '127.0.0.1'})
            self.assertIn('BACKUP_HASH_MISMATCH', r.stderr)

    def test_bundle_rejects_role_escape(self):
        with self.assertRaisesRegex(RuntimeError, 'MIGRATION_ROLE_OR_TRANSACTION_ESCAPE'):
            render_bundle([('20260924000000_probe.sql', 'begin;\nreset role;\ncommit;\n')], [])

    def test_bundle_rejects_extra_commit(self):
        with self.assertRaisesRegex(RuntimeError, 'MIGRATION_TRANSACTION_SHAPE_UNSUPPORTED'):
            render_bundle([('20260924000000_probe.sql', 'begin;\ncommit;\nselect 1;\ncommit;\n')], [])

    def test_bundle_rejects_unreviewed_transaction_shape(self):
        with self.assertRaisesRegex(RuntimeError, 'MIGRATION_TRANSACTION_SHAPE_UNSUPPORTED'):
            render_bundle([('20260924000000_probe.sql', 'select 1;')], [])

    def test_bundle_rejects_transaction_escape_variants(self):
        for body in ['commit work;', 'commit transaction;', 'commit and chain;',
                     'end transaction;', 'end work;', 'abort;', "prepare transaction 'probe';",
                     'savepoint probe;', 'release savepoint probe;', 'reset all;',
                     "select set_config('role','postgres',false);"]:
            with self.subTest(body=body), self.assertRaisesRegex(RuntimeError, 'MIGRATION_ROLE_OR_TRANSACTION_ESCAPE'):
                render_bundle([('20260924000000_probe.sql', 'begin;\n' + body + '\ncommit;\n')], [])

    def test_bundle_rejects_reordered_files(self):
        with self.assertRaisesRegex(RuntimeError, 'MIGRATION_ORDER_INVALID'):
            render_bundle([('20260924000002_probe.sql', ''), ('20260924000001_probe.sql', '')], [])


if __name__ == '__main__':
    unittest.main()
