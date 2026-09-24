#!/usr/bin/env python3
"""Offline synthetic evidence-boundary tests: no cloud connection or real backup."""
import copy
from datetime import datetime, timedelta, timezone
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('release',ROOT/'scripts/release-pa-pinned-upgrade.py')
release=importlib.util.module_from_spec(spec);spec.loader.exec_module(release)


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.directory=Path(self.tmp.name)
        self.archive=self.directory/'application.dump.age';self.archive.write_bytes(b'synthetic stand-in, not private data')
        self.ca=self.directory/'ca';self.ca.write_text('synthetic CA')
        self.plan=ROOT/'docs/deployments/2026-09-24-p0-p1-pending-migrations.json'
        p=json.loads(self.plan.read_text())
        planned={x['path'] for x in p['migrations']}
        versions=sorted(f.name.split('_')[0] for f in (ROOT/'supabase/migrations').glob('*.sql') if str(f.relative_to(ROOT)) not in planned)
        self.meta={'project_ref':release.PROJECT,'sha256':release.digest(self.archive),
                   'created_at':datetime.now(timezone.utc).isoformat(),'source':{'migration_versions':versions,
                   'snapshot_started_at':datetime.now(timezone.utc).isoformat(),'sslmode':'verify-full','ca_sha256':release.digest(self.ca),
                   'backup_tool_sha256':release.digest(ROOT/'scripts/backup-pa-encrypted.py')}}
        self.meta['created_at']=datetime.now(timezone.utc).isoformat()
        self.receipt={key:True for key in ['restored','snapshot_counts_match','migration_history_match',
                     'pending_manifest_match','atomic_ddl_and_history_verified','full_application_definer_policy_verified','anonymous_and_authenticated_read_smoke',
                     'upgrade_verified','cleanup_complete','temporary_database_dropped']}
        before,after=release.permission_guards(p)
        bundle=release.render_bundle([(Path(x['path']).name,(ROOT/x['path']).read_text()) for x in p['migrations']],versions,before_sql=before,after_sql=after,migration_role='postgres')
        self.receipt.update(completed_at=datetime.now(timezone.utc).isoformat(),backup_created_at=self.meta['created_at'],bundle_sha256=release.hashlib.sha256(bundle.encode()).hexdigest(),backup_sha256=self.meta['sha256'],plan_sha256=release.digest(self.plan),
          verifier_sha256=release.digest(ROOT/'scripts/verify-pa-encrypted-backup.py'),
          release_executor_sha256=release.digest(ROOT/'scripts/release-pa-pinned-upgrade.py'),
          helper_sha256={n:release.digest(ROOT/'scripts'/n) for n in release.HELPERS},
          migrations=[Path(x['path']).name for x in p['migrations']])

    def check(self):
        (self.directory/'manifest.json').write_text(json.dumps(self.meta))
        self.receipt['manifest_sha256']=release.digest(self.directory/'manifest.json')
        (self.directory/'restore-report.json').write_text(json.dumps(self.receipt))
        return release.load_candidate(self.archive,self.plan,self.ca,execute=True)

    def test_consistent_local_evidence(self):
        self.check()

    def test_incomplete_restore_is_rejected(self):
        for key in ['cleanup_complete','full_application_definer_policy_verified','atomic_ddl_and_history_verified']:
            with self.subTest(key=key):
                self.receipt[key]=False
                with self.assertRaisesRegex(RuntimeError,'RESTORE_EVIDENCE_INCOMPLETE'):self.check()
                self.receipt[key]=True

    def test_stale_or_future_backup_is_rejected(self):
        for delta in [timedelta(hours=-2),timedelta(hours=1)]:
            self.meta['source']['snapshot_started_at']=(datetime.now(timezone.utc)+delta).isoformat()
            with self.assertRaisesRegex(RuntimeError,'FRESH_VERIFIED_BACKUP_REQUIRED|RESTORE_TIMESTAMPS_INVALID'):self.check()

    def test_changed_executor_is_rejected(self):
        self.receipt['release_executor_sha256']='0'*64
        with self.assertRaisesRegex(RuntimeError,'RESTORE_TOOL_OR_PLAN_CHANGED'):self.check()

    def test_changed_archive_is_rejected(self):
        self.archive.write_bytes(b'changed synthetic content')
        with self.assertRaisesRegex(RuntimeError,'BACKUP_HASH_MISMATCH'):self.check()

    def test_unverified_tls_is_rejected(self):
        self.meta['source']['sslmode']='require'
        with self.assertRaisesRegex(RuntimeError,'BACKUP_TOOL_OR_TLS_MISMATCH'):self.check()


if __name__=='__main__':unittest.main()
